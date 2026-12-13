"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChangeLog } from "@/components/change-log";
import { classColor } from "@/components/class-glyph";
import { ConsolePanel, type TabBadge } from "@/components/console-panel";
import { CountStrip } from "@/components/count-strip";
import { AttentionMark } from "@/components/marks";
import { MomentDiff } from "@/components/moment-diff";
import { MoveLog } from "@/components/move-log";
import { PhotoObjects } from "@/components/photo-objects";
import { PhotoScrubber } from "@/components/photo-scrubber";
import { PlacementHeatmap } from "@/components/placement-heatmap";
import { SnapshotStage, type StageMode } from "@/components/snapshot-stage";
import { TimelapsePlayer } from "@/components/timelapse-player";
import { useConsoleAddress } from "@/components/use-console-address";
import type { ChangeConfidenceEntry } from "@/lib/change-confidence";
import {
  keyBelongsToTarget,
  PANEL_TABS,
  revealScrollTop,
  type KeyTarget,
  type PanelTab,
} from "@/lib/console-panel";
import { changeLog, startingCounts } from "@/lib/change-log";
import { countStrip, photoSlipNotes } from "@/lib/count-strip";
import { photoValueText, plural } from "@/lib/format";
import { moveIndexes, type SessionMoves } from "@/lib/moves";
import { clampCompare, selectionHref, type CompareChoice } from "@/lib/params";
import {
  problemSchema,
  snapshotSchema,
  type CountChange,
  type PhotoRef,
  type SessionDetectedCounts,
  type Snapshot,
} from "@/lib/schemas";
import {
  buildLanes,
  changeIndexes,
  changesAt,
  nextChange,
  previousChange,
} from "@/lib/timeline";
import { NO_ZOOM, ZOOM_STEP, zoomAt, type ZoomView } from "@/lib/zoom";

/*
 * The interactive part of the page. Moving through photos fetches one photo's
 * snapshot through this app's relay and updates the address bar in place, so
 * reloading or sharing the link shows the same photo, without re-rendering
 * the whole page for every step. The address bar changes only once a photo has
 * loaded, so it always names the photo on screen.
 *
 * Keys (ignored while typing in a field): ← → photos, Shift + ← → changes,
 * M and Shift + M the next and previous photo something moved into, B boxes,
 * + and − zoom, 0 resets the zoom.
 *
 * The layout is one screen from lg: the photo and its transport (slider,
 * steps, time-lapse) on the left, and on the right one panel with a tab for
 * each way into the session (Ask, In photo, Changes, Moves, Compare,
 * Detector, Where) that scrolls by itself. On narrower screens the same pieces stack:
 * photo, transport, then the tabs.
 */

/** Inputs that take typing; a checkbox or radio leaves letters to the console. */
const TYPING_INPUT =
  'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"])';

/** How the focused element uses keys: see `keyBelongsToTarget`. */
function keyTarget(target: EventTarget | null): KeyTarget {
  if (!(target instanceof HTMLElement)) return "other";
  if (
    target.isContentEditable ||
    target.closest(`textarea, select, dialog[open], ${TYPING_INPUT}`) !== null
  )
    return "text";
  if (
    target.closest('[role="slider"], [role="tab"], input[type="range"]') !==
    null
  )
    return "navigation";
  return "other";
}

/** How long a "nowhere to go" note stays under the slider. */
const KEY_NOTE_MS = 4000;

/** Why Shift + ← → found no change to go to. */
function noChangeNote(forward: boolean, anyChanges: boolean): string {
  if (!anyChanges) return "No count changed in this session.";
  return forward
    ? "No later change. Home goes to the first photo."
    : "No earlier change.";
}

/** Why M or Shift + M found no move to go to; unrecorded is not "none". */
function noMoveNote(
  forward: boolean,
  recorded: boolean,
  anyMoves: boolean,
  className: string | null,
): string {
  if (!recorded) return "Moves were not recorded for this session.";
  const kind = className === null ? "move" : `${className} move`;
  if (!anyMoves) return `No ${kind} was recorded in this session.`;
  return forward
    ? `No later ${kind}. Home goes to the first photo.`
    : `No earlier ${kind}.`;
}

export function CounterWorkbench({
  sessionId,
  photos,
  changes,
  detected,
  initialSnapshot,
  confidence = null,
  focusClass = null,
  initialTab = null,
  initialMoveClass = null,
  initialCompare = null,
  initialStage = null,
  replacedSession = null,
  aside = null,
  moves = null,
}: {
  sessionId: string;
  photos: PhotoRef[];
  changes: CountChange[];
  /** The detector's per-photo counts; null when the service could not give them. */
  detected: SessionDetectedCounts["photos"] | null;
  initialSnapshot: Snapshot;
  /** Estimates of how likely each change is real; null when unavailable. */
  confidence?: ChangeConfidenceEntry[] | null;
  /** A class an assistant answer pointed at, to pick out in the photo it opened. */
  focusClass?: string | null;
  /** The side-panel tab the URL asked for; null opens Ask. */
  initialTab?: PanelTab | null;
  /** The class the URL chose for Moves and Where; null chooses none. */
  initialMoveClass?: string | null;
  /** The Compare tab's photos the URL chose; null for its defaults. */
  initialCompare?: CompareChoice | null;
  /** The photo stage's view the address named (`stage=3d`); null for the photo. */
  initialStage?: StageMode | null;
  /** The session the address named but the page could not show, if any. */
  replacedSession?: string | null;
  /**
   * The question panel, owned by the page so the conversation outlives a
   * change of photo or session. It is the side panel's Ask tab.
   */
  aside?: React.ReactNode;
  /** Where objects moved; null when the service could not give them. */
  moves?: SessionMoves | null;
}) {
  const lanes = useMemo(() => buildLanes(photos, changes), [photos, changes]);
  const changeIdx = useMemo(() => changeIndexes(lanes), [lanes]);
  const log = useMemo(() => changeLog(lanes, photos), [lanes, photos]);
  const recordedMoves = moves?.status === "recorded" ? moves.moves : null;
  // The class chosen in Moves (its filter) or Where (its map), shared so the
  // two tabs follow the same thing. Kept with its session so another session
  // starts unfiltered; null shows every class in Moves and the commonest in
  // Where.
  const [moveFilter, setMoveFilter] = useState<{
    sessionId: string;
    className: string;
  } | null>(() =>
    initialMoveClass === null
      ? null
      : { sessionId, className: initialMoveClass },
  );
  const moveClass =
    moveFilter?.sessionId === sessionId ? moveFilter.className : null;
  // Moves filters by the choice only when that class moved: a class picked in
  // Where that never moved leaves Moves showing every move.
  const movedClass =
    moveClass !== null &&
    recordedMoves?.some((move) => move.class_name === moveClass)
      ? moveClass
      : null;
  // The Compare tab's two photos, kept with their session like the class.
  const [compareChoice, setCompareChoice] = useState<{
    sessionId: string;
    choice: CompareChoice;
  } | null>(() =>
    initialCompare === null ? null : { sessionId, choice: initialCompare },
  );
  // Within this session's photos, so the address never keeps a photo
  // number past its end (a hand-edited or stale link).
  const compare = clampCompare(
    compareChoice?.sessionId === sessionId ? compareChoice.choice : null,
    photos.length,
  );
  const chooseCompare = useCallback(
    (choice: CompareChoice | null) =>
      setCompareChoice(choice === null ? null : { sessionId, choice }),
    [sessionId],
  );
  const chooseMoveClass = useCallback(
    (className: string | null) =>
      setMoveFilter(className === null ? null : { sessionId, className }),
    [sessionId],
  );
  const strip = useMemo(
    () => countStrip(photos, lanes, detected),
    [photos, lanes, detected],
  );
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [loadError, setLoadError] = useState<{
    message: string;
    index: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [targetIndex, setTargetIndex] = useState<number | null>(null);
  // Kept here, not in the stage, because the stage remounts for every photo.
  const [showBoxes, setShowBoxes] = useState(true);
  const [stageMode, setStageMode] = useState<StageMode>(
    initialStage ?? "detections",
  );
  const [view, setView] = useState<ZoomView>(NO_ZOOM);
  const [focus, setFocus] = useState(focusClass);
  // The box the "In photo" list points at, drawn highlighted on the photo.
  const [highlight, setHighlight] = useState<number | null>(null);
  // The photo a step opened, spoken when the step came from somewhere other
  // than the slider (which speaks its own value) or the time-lapse (which
  // keeps its own status). Its words are fixed when the step happens, so a
  // later change of tab or class does not say it again.
  const [announced, setAnnounced] = useState("");
  // Words for a photo as things stand; set after each render (below).
  const describePhoto = useRef<(index: number) => string>(() => "");
  const [tab, setTab] = useState<PanelTab>(initialTab ?? "ask");
  // Below lg, choosing an entry in a list jumps up to the photo; this tab's
  // list is then offered as the way back, until used or another tab opens.
  const [returnTab, setReturnTab] = useState<PanelTab | null>(null);
  const returnTarget = useRef<{ scrollY: number; entry: HTMLElement | null }>({
    scrollY: 0,
    entry: null,
  });
  // While Moves shows a chosen class, or Where maps one (the chosen class or
  // else its commonest, which it reports), stepping by move follows that
  // class; elsewhere no class is in sight, so stepping covers every move.
  const [whereShown, setWhereShown] = useState<string | null>(null);
  const whereMoved =
    whereShown !== null &&
    recordedMoves?.some((move) => move.class_name === whereShown)
      ? whereShown
      : null;
  const steppedClass =
    tab === "moves" ? movedClass : tab === "where" ? whereMoved : null;
  const moveIdx = useMemo(
    () =>
      recordedMoves
        ? moveIndexes(
            steppedClass === null
              ? recordedMoves
              : recordedMoves.filter((m) => m.class_name === steppedClass),
          )
        : [],
    [recordedMoves, steppedClass],
  );
  const panelScroll = useRef<HTMLDivElement>(null);
  const stageColumn = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);

  // A new session or photo from the server (a link, "Show this photo") starts
  // the workbench afresh. This used to be a key on the whole workbench; it is
  // done here instead so the question panel in `aside` keeps its conversation.
  const resetKey = `${sessionId}|${initialSnapshot.photo?.photo_id ?? ""}`;
  const [shownKey, setShownKey] = useState(resetKey);
  const [shownFocus, setShownFocus] = useState(focusClass);
  if (shownFocus !== focusClass) {
    setShownFocus(focusClass);
    setFocus(focusClass);
  }
  if (shownKey !== resetKey) {
    setShownKey(resetKey);
    setFocus(focusClass);
    setSnapshot(initialSnapshot);
    setLoadError(null);
    setLoading(false);
    setTargetIndex(null);
    setShowBoxes(true);
    setView(NO_ZOOM);
    setHighlight(null);
    setAnnounced("");
  }
  // Leaving a session or photo (or the page) cancels its pending photo request.
  useEffect(() => () => request.current?.abort(), [resetKey]);

  const shownIndex = Math.max(
    0,
    photos.findIndex((photo) => photo.photo_id === snapshot.photo?.photo_id),
  );
  // The scrubber moves at once; the photo follows when it arrives.
  const index = targetIndex ?? shownIndex;

  // A link that names a tab (a landing-page card, a saved view) is about that
  // tab: on narrower screens, where the panel comes after the photo and its
  // transport, bring the panel into view once the page has loaded.
  const linkedTab = useRef(initialTab);
  useEffect(() => {
    if (linkedTab.current === null || linkedTab.current === "ask") return;
    if (window.matchMedia("(min-width: 64rem)").matches) return;
    document
      .getElementById("console-panel")
      ?.scrollIntoView({ block: "start" });
  }, []);

  // The open tab, chosen class, compared photos and the stage's view live in
  // the address and history entry.
  const writeAddress = useConsoleAddress({
    sessionId,
    replacedSession,
    // A new object with every server render of the page.
    page: initialSnapshot,
    view: { tab, moveClass, compare, stage: stageMode },
    linked: {
      tab: initialTab,
      moveClass: initialMoveClass,
      compare: initialCompare,
      stage: initialStage,
    },
    adopt: (next) => {
      setTab(next.tab);
      setStageMode(next.stage);
      chooseCompare(next.compare);
      setMoveFilter(
        next.moveClass === null
          ? null
          : { sessionId, className: next.moveClass },
      );
    },
  });

  const showPhoto = useCallback(
    async (nextIndex: number, announce = true) => {
      const photo = photos[nextIndex];
      if (!photo) return;
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      // Pointing belongs to the photo the answer opened, not the next one.
      setFocus(null);
      setTargetIndex(nextIndex);
      setLoading(true);
      try {
        const response = await fetch(
          `/api/snapshot?photo=${encodeURIComponent(photo.photo_id)}`,
          {
            signal: controller.signal,
          },
        );
        const body: unknown = await response.json();
        if (controller.signal.aborted) return;
        const parsed = snapshotSchema.safeParse(body);
        if (response.ok && parsed.success) {
          setSnapshot(parsed.data);
          setHighlight(null);
          setLoadError(null);
          setAnnounced(
            announce &&
              document.activeElement?.closest('[role="slider"]') === null
              ? describePhoto.current(nextIndex)
              : "",
          );
          writeAddress(
            selectionHref({ session: sessionId, photo: photo.photo_id }),
          );
        } else {
          const problem = problemSchema.safeParse(body);
          setLoadError({
            message: problem.success
              ? problem.data.detail
              : "The photo could not be loaded.",
            index: nextIndex,
          });
        }
      } catch {
        if (!controller.signal.aborted)
          setLoadError({
            message: "The history service could not be reached.",
            index: nextIndex,
          });
      } finally {
        if (request.current === controller) {
          setLoading(false);
          setTargetIndex(null);
        }
      }
    },
    [photos, sessionId, writeAddress],
  );

  // Said on the photo frame when a step key has nowhere to go, so a key that
  // does nothing never looks broken. Each press stores a new object, so a
  // repeated press restarts the timer; the note belongs to the photo it was
  // said at and is gone as soon as another photo is shown.
  const [keyNote, setKeyNote] = useState<{ text: string; at: number } | null>(
    null,
  );
  useEffect(() => {
    if (keyNote === null) return;
    const timer = window.setTimeout(() => setKeyNote(null), KEY_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [keyNote]);
  const movesRecorded = recordedMoves !== null;
  // The latest index and loader, for the document-wide key listener.
  const keyState = useRef({
    index,
    showPhoto,
    moveIdx,
    movesRecorded,
    steppedClass,
  });
  useEffect(() => {
    keyState.current = {
      index,
      showPhoto,
      moveIdx,
      movesRecorded,
      steppedClass,
    };
  });
  useEffect(() => {
    // Home and End also scroll the page (below lg) and the side panel, so
    // they open the first or last photo only from the photo's column, or,
    // where the console fills one screen, from anywhere outside the panel.
    function homeEndMeansPhoto(target: EventTarget | null): boolean {
      if (target instanceof Node && stageColumn.current?.contains(target))
        return true;
      if (!window.matchMedia("(min-width: 64rem)").matches) return false;
      return (
        !(target instanceof Element) ||
        // A closed popover holds no focus, so `[popover]` is an open one.
        target.closest("#console-panel, [popover]") === null
      );
    }
    function onKey(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (keyBelongsToTarget(keyTarget(event.target), event.key)) return;
      const {
        index: at,
        showPhoto: show,
        moveIdx: moved,
        movesRecorded: recorded,
        steppedClass: stepped,
      } = keyState.current;
      let handled = true;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        const forward = event.key === "ArrowRight";
        const target = event.shiftKey
          ? forward
            ? nextChange(changeIdx, at)
            : previousChange(changeIdx, at)
          : at + (forward ? 1 : -1);
        if (target !== null && target >= 0 && target < photos.length)
          void show(target);
        else
          setKeyNote({
            text: event.shiftKey
              ? noChangeNote(forward, changeIdx.length > 0)
              : forward
                ? "This is the last photo. Home goes to the first."
                : "This is the first photo.",
            at,
          });
      } else if (
        (event.key === "Home" || event.key === "End") &&
        homeEndMeansPhoto(event.target)
      ) {
        const target = event.key === "Home" ? 0 : photos.length - 1;
        if (target !== at) void show(target);
      } else if (event.key === "m" || event.key === "M") {
        const target = event.shiftKey
          ? previousChange(moved, at)
          : nextChange(moved, at);
        if (target !== null) void show(target);
        else
          setKeyNote({
            text: noMoveNote(
              !event.shiftKey,
              recorded,
              moved.length > 0,
              stepped,
            ),
            at,
          });
      } else if (event.key === "b" || event.key === "B") {
        setShowBoxes((shown) => !shown);
      } else if (event.key === "+" || event.key === "=") {
        setView((current) => zoomAt(current, ZOOM_STEP));
      } else if (event.key === "-" || event.key === "_") {
        setView((current) => zoomAt(current, 1 / ZOOM_STEP));
      } else if (event.key === "0") {
        setView(NO_ZOOM);
      } else {
        handled = false;
      }
      if (handled) event.preventDefault();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [changeIdx, photos.length]);

  // With Changes or Moves open, keep the entry for the photo on screen in view
  // as the photo moves. Only the panel scrolls (from lg); on a phone, where the
  // panel is part of the page, nothing moves.
  useEffect(() => {
    const view = panelScroll.current;
    if (
      (tab !== "changes" && tab !== "moves") ||
      !view ||
      view.scrollHeight <= view.clientHeight
    )
      return;
    // The first current entry: in Moves, the move list comes before the
    // pickups, so a move step wins over a pickup at the same photo.
    const entry = view.querySelector<HTMLElement>(
      `#console-panel-${tab} [aria-current="true"]`,
    );
    const item = entry?.closest("li");
    if (!item) return;
    const box = view.getBoundingClientRect();
    const span = item.getBoundingClientRect();
    view.scrollTop = revealScrollTop(
      { top: box.top, height: box.height, scrollTop: view.scrollTop },
      { top: span.top, height: span.height },
      16,
    );
  }, [index, tab]);

  const select = (i: number) => void showPhoto(i);
  const movesAt = (i: number) =>
    recordedMoves?.filter(
      (move) =>
        move.after.photo_index === i &&
        (steppedClass === null || move.class_name === steppedClass),
    ).length ?? 0;
  useEffect(() => {
    describePhoto.current = (i) =>
      photos[i]
        ? photoValueText(
            i,
            photos.length,
            photos[i].captured_at,
            changesAt(lanes, i).length,
            movesAt(i),
            steppedClass,
          )
        : "";
  });
  // From a list in the panel. On a phone the panel is under the photo, so a
  // choice there would change a photo far off screen: bring the photo into
  // view. Where the photo is already in view (from lg, always) nothing moves.
  // The button last pressed in the panel, seen before its own handler runs.
  // A click, not focus: Safari does not focus a tapped button.
  const pressedInPanel = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const panel = panelScroll.current;
    if (!panel) return;
    const onPress = (event: MouseEvent) => {
      pressedInPanel.current =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("button")
          : null;
    };
    panel.addEventListener("click", onPress, { capture: true });
    return () => panel.removeEventListener("click", onPress, { capture: true });
  }, []);
  const selectFromPanel = (i: number) => {
    select(i);
    const column = stageColumn.current;
    if (!column) return;
    const top = column.getBoundingClientRect().top;
    if (top >= 0 && top <= window.innerHeight / 2) return;
    // Where the list was, for the way back: it is far below the photo.
    returnTarget.current = {
      scrollY: window.scrollY,
      entry: pressedInPanel.current,
    };
    setReturnTab(tab);
    // A jump, not a glide: the new photo's render cuts a glide short, and
    // "instant" rather than "auto", which would follow the page's
    // scroll-behavior: smooth.
    requestAnimationFrame(() =>
      column.scrollIntoView({ behavior: "instant", block: "start" }),
    );
  };
  function backToList() {
    const { scrollY, entry } = returnTarget.current;
    setReturnTab(null);
    // The entry itself (it may have moved, as the list gains its "Find
    // photo N's change" button); else where the list was.
    if (entry?.isConnected) {
      entry.scrollIntoView({ behavior: "instant", block: "center" });
      entry.focus({ preventScroll: true });
    } else window.scrollTo({ top: scrollY, behavior: "instant" });
  }
  const boxCount = snapshot.objects.length;
  const slipNotes = photoSlipNotes(strip, shownIndex);

  return (
    <div className="grid min-w-0 gap-x-6 gap-y-6 lg:h-full lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,24rem)] xl:grid-cols-[minmax(0,1fr)_28rem]">
      <div
        key={`top-${resetKey}`}
        ref={stageColumn}
        // Clear of the sticky site header when scrolled into view.
        className="flex min-w-0 scroll-mt-28 flex-col gap-3 lg:min-h-0"
      >
        {/* At the column's top, which the jump scrolls to, so it is on
            screen as soon as the photo is. */}
        {returnTab !== null && returnTab === tab ? (
          <button
            type="button"
            onClick={backToList}
            className="inline-flex min-h-11 items-center gap-2 self-start rounded-[3px] border border-rule-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-sunken lg:hidden"
          >
            <span aria-hidden="true">↓</span>
            Back to the {tabLabel(returnTab)} list
          </button>
        ) : null}
        <SnapshotStage
          key={snapshot.photo?.photo_id ?? "none"}
          snapshot={snapshot}
          changes={changes}
          photos={photos}
          onSelectPhoto={select}
          loading={loading}
          showBoxes={showBoxes}
          onToggleBoxes={() => setShowBoxes((shown) => !shown)}
          mode={stageMode}
          onMode={setStageMode}
          view={view}
          onView={setView}
          focusClass={focus}
          onClearFocus={() => setFocus(null)}
          highlight={highlight}
          moves={recordedMoves}
          moveClass={steppedClass}
          onSwipe={(step) => {
            const target = index + step;
            if (target >= 0 && target < photos.length) void select(target);
            else
              setKeyNote({
                text:
                  step > 0
                    ? "This is the last photo."
                    : "This is the first photo.",
                at: index,
              });
          }}
        />
        {loadError ? (
          <p
            role="alert"
            className="rounded-[3px] border border-danger/50 bg-surface px-4 py-3 text-sm text-ink"
          >
            {loadError.message} Still showing photo {shownIndex + 1}.{" "}
            <button
              type="button"
              className="min-h-11 font-medium underline underline-offset-4"
              onClick={() => void showPhoto(loadError.index)}
            >
              Try photo {loadError.index + 1} again
            </button>
          </p>
        ) : null}
        {/* With the Detector tab open, the photo says where it is part of a
            slip, so "Show photo 4" lands on a photo that explains itself.
            The tab's own list says the same for screen readers. */}
        {tab === "detector" && slipNotes.length > 0 ? (
          <div className="flex items-start gap-2 rounded-[3px] border border-danger/60 bg-surface px-3 py-2 text-sm text-ink">
            <AttentionMark className="mt-0.5 shrink-0 text-danger" />
            <div className="flex min-w-0 flex-col gap-1">
              {slipNotes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </div>
          </div>
        ) : null}
        <div className="console-frame bg-surface/80 px-3 py-2">
          <PhotoScrubber
            photos={photos}
            index={index}
            changeIndexes={changeIdx}
            changesAtIndex={(i) => changesAt(lanes, i).length}
            moveIndexes={moveIdx}
            moveClass={steppedClass}
            movesAtIndex={movesAt}
            onSelect={select}
            onNoChange={(forward) =>
              setKeyNote({
                text: noChangeNote(forward, changeIdx.length > 0),
                at: index,
              })
            }
          >
            <TimelapsePlayer
              variant="bar"
              photoIds={photos.map((photo) => photo.photo_id)}
              index={index}
              loading={loading}
              onSelect={(i) => void showPhoto(i, false)}
              failedIndex={loadError?.index ?? null}
              className="sm:ml-2"
            />
          </PhotoScrubber>
          <p className="sr-only" aria-live="polite">
            {announced}
          </p>
          {/* On the frame's top edge, so the note never moves the layout. */}
          <p
            role="status"
            className="pointer-events-none absolute -top-3 right-3 max-w-[calc(100%-1.5rem)] rounded-[3px] bg-ink px-2 py-1 text-xs text-stone shadow-md empty:hidden"
          >
            {keyNote?.at === index ? keyNote.text : null}
          </p>
        </div>
      </div>

      <ConsolePanel
        active={tab}
        onActive={setTab}
        scrollRef={panelScroll}
        badges={{
          photo: {
            text: String(boxCount),
            label: boxCount === 1 ? "1 box" : `${boxCount} boxes`,
          },
          changes: {
            text: String(log.length),
            label: log.length === 1 ? "1 change" : `${log.length} changes`,
          },
          // Moves only, like the session line ("0 moves"); the pairs of
          // taken away then put down are listed in the tab, not counted here.
          // With a class chosen, that class's moves, as the tab lists them.
          ...(recordedMoves
            ? { moves: movesBadge(recordedMoves, movedClass) }
            : {}),
        }}
        panels={{
          ask: aside,
          photo: (
            <PhotoObjects
              key={snapshot.photo?.photo_id ?? "none"}
              snapshot={snapshot}
              moves={moves}
              onHighlight={setHighlight}
              onSelectPhoto={selectFromPanel}
            />
          ),
          changes: (
            <ChangeLog
              key={`log-${resetKey}`}
              entries={log}
              start={photos[0]}
              startCounts={startingCounts(lanes)}
              index={index}
              onSelect={selectFromPanel}
              confidence={confidence}
            />
          ),
          moves: (
            <MoveLog
              key={`moves-${sessionId}`}
              sessionId={sessionId}
              moves={moves}
              changes={changes}
              photos={photos}
              index={index}
              onSelect={selectFromPanel}
              only={movedClass}
              onOnlyChange={chooseMoveClass}
            />
          ),
          compare: (
            <MomentDiff
              key={`moment-diff-${sessionId}`}
              photos={photos}
              lanes={lanes}
              index={index}
              onSelect={selectFromPanel}
              moves={moves}
              choice={compare}
              onChoice={chooseCompare}
            />
          ),
          detector: (
            <CountStrip
              key={`strip-${resetKey}`}
              rows={strip}
              photoCount={photos.length}
              index={index}
              available={detected !== null}
              onSelect={selectFromPanel}
            />
          ),
          where: (
            <PlacementHeatmap
              key={`heatmap-${sessionId}`}
              sessionId={sessionId}
              firstPhoto={photos[0]}
              moves={moves}
              index={index}
              onSelect={selectFromPanel}
              picked={moveClass}
              onPick={chooseMoveClass}
              onShownChange={setWhereShown}
            />
          ),
        }}
      />
    </div>
  );
}

/** The Moves tab's count: every move, or the chosen class's out of them. */
function movesBadge(
  moves: readonly { class_name: string }[],
  className: string | null,
): TabBadge {
  if (className === null)
    return { text: String(moves.length), label: plural(moves.length, "move") };
  const shown = moves.filter((move) => move.class_name === className).length;
  // A dot in the class's colour, and "/152" where the tab has room, so the
  // badge shows it counts one class's part of the session's moves.
  return {
    text: String(shown),
    total: `/${moves.length}`,
    color: classColor(className),
    label: `${plural(shown, `${className} move`)} of ${moves.length}`,
  };
}

function tabLabel(tab: PanelTab): string {
  return PANEL_TABS.find((candidate) => candidate.id === tab)?.label ?? tab;
}
