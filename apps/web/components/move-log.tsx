"use client";

import { useMemo, useRef, useState } from "react";
import { MarginTime } from "@/components/change-log";
import { ClassGlyph } from "@/components/class-glyph";
import { ComparePhotosDialog } from "@/components/compare-dialog";
import { OutlinedThumb } from "@/components/outlined-thumb";
import { JumpToCurrent } from "@/components/jump-to-current";
import { DisclosureMark } from "@/components/marks";
import { PanelHeading } from "@/components/panel-heading";
import { PickupLog } from "@/components/pickup-log";
import { capitalise, dayAndZone, formatInterval, plural } from "@/lib/format";
import {
  isShiftWithinPlace,
  movePath,
  moveShare,
  moveSteps,
  movesPerClass,
  type Move,
  type MoveStep,
  type SessionMoves,
} from "@/lib/moves";
import type { CountChange, PhotoRef } from "@/lib/schemas";
import { cn } from "@/lib/utils";

/*
 * "What moved": the session's recorded moves as a log, oldest first, one
 * entry per step between two photos. Each entry says which classes moved,
 * from where to where in each photo (in words: "top right → middle left"),
 * how far, and the interval it happened in, with the two photos and the
 * moved boxes outlined on them. Choosing an entry shows the photo where the
 * new spot was first seen; the stage draws where it came from there.
 *
 * Moves are per class, like the counts: "a glass moved" means a glass left
 * one spot and a glass is at another. Shifts shorter than the run's threshold
 * are not moves, and an object lifted out of view and put down elsewhere is a
 * count change (taken away, then put down), so it is in Changes instead.
 * When the history has no moves run for the session, the tab says so rather
 * than "nothing moved".
 */

/** How far it moved, as a thin bar of the photo's long side. */
function DistanceBar({ distance }: { distance: number }) {
  return (
    <span
      aria-hidden="true"
      className="block h-1 w-16 overflow-hidden rounded-full bg-rule"
    >
      <span
        className="move-distance block h-full"
        style={{ width: `${Math.min(1, distance) * 100}%` }}
      />
    </span>
  );
}

function stepTitle(moves: Move[]): string {
  if (moves.length === 1) return `${capitalise(moves[0].class_name)} moved`;
  const names = [...new Set(moves.map((m) => m.class_name))];
  return `${moves.length} objects moved: ${names.join(", ")}`;
}

export function MoveLog({
  sessionId,
  moves,
  changes,
  photos,
  index,
  onSelect,
  only,
  onOnlyChange,
}: {
  sessionId: string;
  /** Null when the service could not give the moves. */
  moves: SessionMoves | null;
  /** The session's confirmed count changes, for "lifted, then set down". */
  changes: CountChange[];
  photos: PhotoRef[];
  /** The photo on screen. */
  index: number;
  onSelect: (index: number) => void;
  /** The one class shown; null shows every class. Its owner steps by it too. */
  only: string | null;
  onOnlyChange: (className: string | null) => void;
}) {
  const [newestFirst, setNewestFirst] = useState(false);
  const recorded = useMemo(
    () => (moves?.status === "recorded" ? moves.moves : []),
    [moves],
  );
  // By name, like the Where tab's buttons and every other class list, so a
  // class keeps its place across tabs and sessions; each shows its count.
  const classes = useMemo(
    () =>
      movesPerClass(recorded).sort((a, b) =>
        a.className.localeCompare(b.className),
      ),
    [recorded],
  );
  const steps = useMemo(
    () =>
      moveSteps(
        only === null
          ? recorded
          : recorded.filter((m) => m.class_name === only),
      ),
    [recorded, only],
  );
  const listed = newestFirst ? [...steps].reverse() : steps;
  // A long list folds after the first few steps, always keeping the step
  // for the photo on screen (with a line saying how many it skipped).
  const [showAll, setShowAll] = useState(false);
  const folded = !showAll && listed.length > MOVE_STEPS_SHOWN;
  const rows = foldedRows(
    listed,
    (step, at) => !folded || at < MOVE_STEPS_SHOWN || step.afterIndex === index,
  );
  const list = useRef<HTMLOListElement>(null);
  const hasCurrent = steps.some((step) => step.afterIndex === index);
  const listedMoves = steps.reduce((sum, step) => sum + step.moves.length, 0);
  const withinPlace = steps.reduce(
    (sum, step) => sum + step.moves.filter(isShiftWithinPlace).length,
    0,
  );
  const threshold =
    moves?.min_move_distance != null
      ? moveShare(moves.min_move_distance)
      : null;

  const line = (selected: boolean) =>
    cn(
      "grid grid-cols-[5.25rem_minmax(0,1fr)] border-b border-rule @xl:grid-cols-[6.5rem_minmax(0,1fr)]",
      selected ? "bg-sunken" : "has-[button:hover]:bg-sunken/60",
    );

  return (
    <section
      aria-labelledby="moves-heading"
      className="@container flex flex-col gap-4"
    >
      <PanelHeading
        id="moves-heading"
        context={
          moves?.status === "recorded" && steps.length > 0
            ? `${plural(listedMoves, only === null ? "move" : `${only} move`)} between ${plural(steps.length, "pair")} of photos${withinPlace > 0 ? `, ${withinPlace} within one place` : ""}`
            : "Moves"
        }
        title="What moved"
        hint={
          recorded.length > 0
            ? "Choose one to see where it went; the photo shows where it came from."
            : undefined
        }
      />

      {moves === null ? (
        <p role="status" className="text-sm text-ink">
          The moves could not be loaded from the history service. The rest of
          the session is still shown; reload the page to try again.
        </p>
      ) : moves.status === "not_recorded" ? (
        <div className="flex flex-col gap-2 text-sm text-graphite">
          <p className="text-ink">
            Moves were not recorded for this session, so the history cannot say
            whether anything moved.
          </p>
          <p>
            Record them with{" "}
            <code className="break-all">
              uv run python -m objhist_tracking.count_session {moves.session_id}{" "}
              --moves
            </code>{" "}
            and restart the service. Videos added from this page record them
            automatically.
          </p>
        </div>
      ) : (
        <>
          <div className="text-sm text-graphite">
            <p>
              Moves are by class, like the counts: &ldquo;glass moved&rdquo;
              means a glass left one spot and a glass stands at another
              {threshold
                ? `, at least ${threshold} of the photo’s long side away`
                : ""}
              .
            </p>
            <details className="group">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 font-medium text-ink [&::-webkit-details-marker]:hidden">
                What a move can miss
                <DisclosureMark />
              </summary>
              <ul className="flex list-disc flex-col gap-1 pb-2 pl-5">
                <li>
                  An object lifted out of view and put down elsewhere shows in
                  Changes instead, as taken away and put down.
                </li>
                <li>
                  Between photos that could not be lined up (too little counter
                  in view), moves are unknown, not absent.
                </li>
                <li>
                  The distance threshold is provisional: it has not yet been
                  checked against labelled moves.
                </li>
                <li>
                  A small shift within one place may be the detector&apos;s box
                  wobbling rather than the object moving; its Compare button
                  shows the two photos.
                </li>
              </ul>
            </details>
          </div>
          {classes.length > 1 || steps.length > 1 ? (
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
              {classes.length > 1 ? (
                <div
                  role="group"
                  aria-label="Show moves of"
                  className="flex flex-wrap gap-1.5"
                >
                  <button
                    type="button"
                    aria-pressed={only === null}
                    onClick={() => onOnlyChange(null)}
                    className="move-filter inline-flex min-h-11 items-center gap-1.5 rounded-[3px] border border-rule px-3 text-sm font-medium"
                  >
                    All{" "}
                    <span className="tabular text-graphite">
                      {recorded.length}
                    </span>
                  </button>
                  {classes.map(({ className, count }) => (
                    <button
                      key={className}
                      type="button"
                      aria-pressed={only === className}
                      onClick={() =>
                        onOnlyChange(only === className ? null : className)
                      }
                      className="move-filter inline-flex min-h-11 items-center gap-1.5 rounded-[3px] border border-rule px-3 text-sm font-medium"
                    >
                      <ClassGlyph name={className} />
                      {className}
                      <span className="tabular text-graphite">{count}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {steps.length > 1 ? (
                <div
                  role="group"
                  aria-label="Order"
                  className="flex flex-wrap gap-1.5"
                >
                  <button
                    type="button"
                    aria-pressed={!newestFirst}
                    onClick={() => setNewestFirst(false)}
                    className="move-filter inline-flex min-h-11 items-center rounded-[3px] border border-rule px-3 text-sm font-medium"
                  >
                    Oldest first
                  </button>
                  <button
                    type="button"
                    aria-pressed={newestFirst}
                    onClick={() => setNewestFirst(true)}
                    className="move-filter inline-flex min-h-11 items-center rounded-[3px] border border-rule px-3 text-sm font-medium"
                  >
                    Newest first
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
          {hasCurrent && steps.length > 1 ? (
            <JumpToCurrent list={list}>
              Find photo {index + 1}’s move in the list
            </JumpToCurrent>
          ) : null}
          {steps.length > 0 ? (
            <ol ref={list} className="-mx-1 flex flex-col border-t border-rule">
              {rows.map((row) => {
                if (row.kind === "gap")
                  return (
                    <li
                      key={`gap-${row.at}`}
                      className="border-b border-rule py-2 text-center text-xs text-graphite"
                    >
                      {plural(row.count, "more pair")} of photos not shown
                    </li>
                  );
                const { step } = row;
                const selected = step.afterIndex === index;
                const after = step.before.captured_at;
                const by = step.after.captured_at;
                return (
                  <li key={step.key} className={line(selected)}>
                    <MarginTime after={after} by={by} selected={selected} />
                    {/* The select button and the Compare button are siblings
                        (buttons cannot nest). */}
                    <div className="flex min-w-0 flex-col">
                      <button
                        type="button"
                        className="flex min-h-11 w-full flex-col gap-3 rounded-[2px] py-4 pr-2 pl-4 text-left @xl:flex-row @xl:items-center @xl:justify-between"
                        onClick={() => onSelect(step.afterIndex)}
                        aria-current={selected ? "true" : undefined}
                      >
                        <span className="flex min-w-0 flex-col gap-1.5 @xl:flex-1">
                          <span className="font-medium text-ink">
                            {stepTitle(step.moves)}
                          </span>
                          <span className="text-sm text-graphite">
                            <span className="sr-only">
                              {capitalise(formatInterval(after, by))}, between
                              photo {step.beforeIndex + 1} and photo{" "}
                              {step.afterIndex + 1}.{" "}
                            </span>
                            <span aria-hidden="true">
                              {dayAndZone(after, by)} · photo{" "}
                              <span className="tabular">
                                {step.beforeIndex + 1} → {step.afterIndex + 1}
                              </span>
                            </span>
                          </span>
                          {/* Plain spans: a button may hold only phrasing content. */}
                          <span className="flex flex-col gap-1">
                            {step.moves.map((move, i) => (
                              <span
                                key={`${move.class_name}-${move.after.box}-${i}`}
                                className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-graphite"
                              >
                                <ClassGlyph name={move.class_name} />
                                <span className="text-ink">
                                  {move.class_name}
                                </span>
                                <span>{movePath(move)}</span>
                                {/* The bar and its number wrap as one. */}
                                <span className="inline-flex items-center gap-2 whitespace-nowrap">
                                  <DistanceBar
                                    distance={move.distance_long_sides}
                                  />
                                  <span className="tabular">
                                    {moveShare(move.distance_long_sides)}
                                    <span className="sr-only">
                                      {" "}
                                      of the photo’s long side
                                    </span>
                                  </span>
                                </span>
                              </span>
                            ))}
                          </span>
                        </span>
                        <span
                          aria-hidden="true"
                          className="flex shrink-0 items-center gap-2"
                        >
                          <OutlinedThumb
                            photoId={step.before.photo_id}
                            capturedAt={step.before.captured_at}
                            label="Before"
                            outlines={step.moves.map((m) => ({
                              className: m.class_name,
                              box: m.before.position,
                              dashed: true,
                            }))}
                          />
                          <span className="text-graphite">→</span>
                          <OutlinedThumb
                            photoId={step.after.photo_id}
                            capturedAt={step.after.captured_at}
                            label="After"
                            outlines={step.moves.map((m) => ({
                              className: m.class_name,
                              box: m.after.position,
                            }))}
                          />
                        </span>
                      </button>
                      <div className="-mt-1 flex pr-2 pb-4 pl-4">
                        <CompareMoveStep
                          step={step}
                          onShowAfter={() => onSelect(step.afterIndex)}
                        />
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : null}
          {listed.length > MOVE_STEPS_SHOWN ? (
            <button
              type="button"
              className="min-h-11 self-start text-sm font-medium text-ink underline underline-offset-4"
              aria-expanded={showAll}
              onClick={() => setShowAll((all) => !all)}
            >
              {showAll
                ? "Show fewer"
                : `Show all ${plural(listed.length, "pair")} of photos`}
            </button>
          ) : null}
          {steps.length > 0 ? null : (
            <p className="text-sm text-graphite">
              No move was recorded between photos that could be lined up
              {threshold
                ? ` (shifts of ${threshold} of the photo’s long side or more)`
                : ""}
              . Moves across photos that could not be lined up are unknown.
            </p>
          )}
        </>
      )}
      <PickupLog
        sessionId={sessionId}
        changes={changes}
        photos={photos}
        index={index}
        onSelect={onSelect}
      />
    </section>
  );
}

/**
 * The two photos of one step, large, side by side or faded one into the
 * other, with the moved class's boxes picked out (every box when several
 * classes moved in the step) and each move's path in words, since the boxes
 * alone do not say which one moved.
 */
function CompareMoveStep({
  step,
  onShowAfter,
}: {
  step: MoveStep;
  onShowAfter: () => void;
}) {
  const title = stepTitle(step.moves);
  const classes = new Set(step.moves.map((move) => move.class_name));
  return (
    <ComparePhotosDialog
      idPrefix={`compare-move-${step.beforeIndex}-${step.afterIndex}`}
      before={step.before}
      after={step.after}
      title={title}
      when={capitalise(
        formatInterval(step.before.captured_at, step.after.captured_at),
      )}
      detail={` · ${step.moves
        .map(
          (move) =>
            `${classes.size === 1 ? "" : `${move.class_name} `}${movePath(move)}, ${moveShare(move.distance_long_sides)} of the photo’s long side`,
        )
        .join("; ")}`}
      focusClass={classes.size === 1 ? step.moves[0].class_name : null}
      triggerLabel="Compare"
      // Photo numbers tell apart buttons whose titles repeat ("Cup moved").
      triggerDescription={`the photos before and after: ${title} (photos ${step.beforeIndex + 1} and ${step.afterIndex + 1})`}
      showAfterLabel="Show the after photo"
      onShowAfter={onShowAfter}
    />
  );
}

/** Steps listed before "Show all". */
const MOVE_STEPS_SHOWN = 20;

/**
 * The items to list, in order, with each run of left-out items replaced by
 * one gap that counts them (a trailing run is left to "Show all").
 */
function foldedRows<T>(
  items: readonly T[],
  keep: (item: T, at: number) => boolean,
): ({ kind: "item"; step: T } | { kind: "gap"; at: number; count: number })[] {
  const rows: (
    { kind: "item"; step: T } | { kind: "gap"; at: number; count: number }
  )[] = [];
  let skipped = 0;
  items.forEach((item, at) => {
    if (!keep(item, at)) {
      skipped += 1;
      return;
    }
    if (skipped > 0) rows.push({ kind: "gap", at, count: skipped });
    skipped = 0;
    rows.push({ kind: "item", step: item });
  });
  return rows;
}
