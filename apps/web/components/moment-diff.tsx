"use client";

import { useId, useMemo, useState } from "react";
import { ClassGlyph } from "@/components/class-glyph";
import { ComparePhotosDialog } from "@/components/compare-dialog";
import { DisclosureMark } from "@/components/marks";
import { PanelHeading, PanelSubheading } from "@/components/panel-heading";
import { movesSentence, sessionDigest } from "@/lib/digest";
import { formatInterval } from "@/lib/format";
import { historyCsv } from "@/lib/history-csv";
import {
  movePath,
  moveShare,
  moveFit,
  movesBetween,
  movesPerClass,
  moveSteps,
  type MoveFit,
  type SessionMoves,
} from "@/lib/moves";
import {
  classDiffText,
  momentDiff,
  partlyNote,
  photoOptionLabel,
  unchangedText,
  type MomentDiff as Diff,
} from "@/lib/moment-diff";
import type { CountChange, PhotoRef } from "@/lib/schemas";
import type { Lane } from "@/lib/timeline";
import { cn } from "@/lib/utils";

/*
 * "Session summary" and "Compare two moments": the session's digest over a
 * comparison of any two photos, like `git diff A..B` for the counter. It is
 * the console's Compare tab, so both are always shown.
 *
 * "From" starts at the first photo. "To" follows the photo shown on the page
 * until the person picks one, swaps, or jumps to a photo from the list; after
 * that it stays put, so the comparison never shifts under them. A reversed
 * pair is compared in time order with a note, not silently swapped.
 */

const pill =
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[3px] border border-rule-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-sunken";
const primary =
  "inline-flex min-h-11 items-center justify-center rounded-[3px] bg-ink px-4 text-sm font-medium text-stone hover:opacity-90";
const select =
  "min-h-11 w-full min-w-0 rounded-[3px] border border-rule-strong bg-surface px-3 text-sm text-ink tabular";

/** In the comparison dialog the photos are shown in time order. */
const SIDE_LABELS = { before: "Earlier", after: "Later" };

function clampIndex(i: number, count: number): number {
  return Math.min(Math.max(0, i), Math.max(0, count - 1));
}

function capitalize(text: string): string {
  return text.replace(/^./, (c) => c.toUpperCase());
}

export interface MomentDiffProps {
  /** The session's photos, oldest first (the workbench's `photos`). */
  photos: PhotoRef[];
  /** Lanes built from those photos (`buildLanes(photos, changes)`). */
  lanes: Lane[];
  /** The photo shown on the page; "To" follows it until the person picks one. */
  index: number;
  /** Shows a photo on the page (the workbench's `showPhoto`). */
  onSelect: (index: number) => void;
  /** The session's recorded moves; null when they could not be loaded. */
  moves: SessionMoves | null;
  /** The session's count changes, for the download. */
  changes: CountChange[];
}

/** Saves text as a file through a temporary link. */
function saveFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // The download has started from the link; the URL is no longer needed.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function MomentDiff({
  photos,
  lanes,
  index,
  onSelect,
  moves,
  changes,
}: MomentDiffProps) {
  const digest = useMemo(() => {
    const moved = photos.length > 1 ? movesSentence(moves) : null;
    const sentences = sessionDigest(photos, lanes);
    return moved === null ? sentences : [...sentences, moved];
  }, [photos, lanes, moves]);
  return (
    <section
      aria-labelledby="digest-heading"
      className="@container flex min-w-0 flex-col gap-4"
    >
      <PanelHeading
        id="digest-heading"
        context={`${photos.length === 1 ? "1 photo" : `${photos.length} photos`} · whole session`}
        title="Session summary"
      />
      <p className="break-words text-sm leading-relaxed text-ink">
        {digest.join(" ")}
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <button
          type="button"
          className={pill}
          onClick={() =>
            saveFile(
              `${photos[0].session_id}-history.csv`,
              historyCsv(changes, moves, photos),
              "text/csv;charset=utf-8",
            )
          }
        >
          Download this session as CSV
        </button>
        <p className="text-xs text-graphite">
          Every change and move, with the two photos it happened between.
        </p>
      </div>
      <PanelSubheading id="moments-heading">
        Compare two moments
      </PanelSubheading>
      <MomentComparison
        photos={photos}
        lanes={lanes}
        index={index}
        onSelect={onSelect}
        moves={moves}
      />
    </section>
  );
}

function MomentComparison({
  photos,
  lanes,
  index,
  onSelect,
  moves,
}: Omit<MomentDiffProps, "changes">) {
  const id = useId();
  const [fromChoice, setFromChoice] = useState(0);
  // null: follow the photo shown on the page.
  const [toChoice, setToChoice] = useState<number | null>(null);
  const from = clampIndex(fromChoice, photos.length);
  const to = clampIndex(toChoice ?? index, photos.length);
  const diff = useMemo(
    () => momentDiff(photos, lanes, from, to),
    [photos, lanes, from, to],
  );
  const recorded = moves?.status === "recorded" ? moves.moves : null;
  const rangeMoves = useMemo(
    () =>
      recorded === null
        ? null
        : movesBetween(recorded, diff.earlier, diff.later),
    [recorded, diff.earlier, diff.later],
  );
  const summary = summaryText(diff, rangeMoves);

  /** Stops "To" following the page, so showing a photo keeps this comparison. */
  const pinTo = () => {
    if (toChoice === null) setToChoice(to);
  };
  const show = (photoIndex: number) => {
    pinTo();
    onSelect(photoIndex);
  };

  const options = photos.map((photo, i) => (
    <option key={photo.photo_id} value={i}>
      {photoOptionLabel(photos, i)}
      {i === index ? " (shown now)" : ""}
    </option>
  ));

  return (
    <div className="flex flex-col gap-4">
      {/* Side by side only where each select can show "Photo 12 · 4:18:50 pm"
          whole; in the side panel they stack. */}
      <div className="grid items-end gap-2 @md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-1">
          <label
            htmlFor={`${id}-from`}
            className="text-sm font-medium text-ink"
          >
            From
          </label>
          <select
            id={`${id}-from`}
            className={select}
            value={from}
            onChange={(event) => setFromChoice(Number(event.target.value))}
          >
            {options}
          </select>
        </div>
        <button
          type="button"
          className={cn(
            pill,
            "min-w-11 justify-self-start px-0 text-base @md:justify-self-auto",
          )}
          onClick={() => {
            setFromChoice(to);
            setToChoice(from);
          }}
          title="Swap From and To"
        >
          <span aria-hidden="true">⇄</span>
          <span className="sr-only">Swap From and To</span>
        </button>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${id}-to`} className="text-sm font-medium text-ink">
            To
          </label>
          <select
            id={`${id}-to`}
            className={select}
            value={to}
            onChange={(event) => setToChoice(Number(event.target.value))}
            aria-describedby={toChoice === null ? `${id}-to-hint` : undefined}
          >
            {options}
          </select>
        </div>
      </div>
      {toChoice === null ? (
        <p id={`${id}-to-hint`} className="-mt-2 text-xs text-graphite">
          “To” follows the photo shown until you choose one.
        </p>
      ) : null}

      <div role="status" className="text-sm text-ink">
        {diff.same ? (
          <p>
            Same photo: From and To are both photo {diff.earlier + 1}. Choose
            two different photos to compare.
          </p>
        ) : (
          <p>
            {diff.reversed
              ? `From (photo ${from + 1}) is later than To (photo ${to + 1}), so they are compared in time order. `
              : ""}
            Photo {diff.earlier + 1} to photo {diff.later + 1},{" "}
            {formatInterval(
              photos[diff.earlier].captured_at,
              photos[diff.later].captured_at,
            )}
            : {summary}
          </p>
        )}
      </div>

      {diff.same ? null : (
        <>
          <CountsDiff diff={diff} headingId={`${id}-counts`} />
          <RangeChanges
            diff={diff}
            headingId={`${id}-changes`}
            index={index}
            onShow={show}
          />
          <RangeMoves
            moves={moves}
            found={rangeMoves}
            diff={diff}
            headingId={`${id}-moves`}
            index={index}
            onShow={show}
          />
          <div className="flex flex-wrap gap-2">
            <ComparePhotosDialog
              idPrefix={`${id}-compare`}
              before={photos[diff.earlier]}
              after={photos[diff.later]}
              title={`Photo ${diff.earlier + 1} and photo ${diff.later + 1}`}
              when={capitalize(
                formatInterval(
                  photos[diff.earlier].captured_at,
                  photos[diff.later].captured_at,
                ),
              )}
              detail={` · ${summary}`}
              sideLabels={SIDE_LABELS}
              triggerLabel="Compare these two photos"
              triggerDescription={`(photo ${diff.earlier + 1} and photo ${diff.later + 1}, side by side)`}
              triggerClassName={primary}
              showAfterLabel={`Show photo ${diff.later + 1}`}
              onShowAfter={() => show(diff.later)}
            />
          </div>
        </>
      )}
    </div>
  );
}

/**
 * "2 counts differ, 3 changes listed, 1 move.", for the status line and
 * dialog; moves are left out when they were not recorded or not loaded.
 */
function summaryText(
  diff: Diff,
  rangeMoves: ReturnType<typeof movesBetween> | null,
): string {
  const differing = diff.changed.filter((d) => d.delta !== 0).length;
  const counts =
    differing === 0
      ? "no confirmed count differs"
      : differing === 1
        ? "1 count differs"
        : `${differing} counts differ`;
  const listed =
    diff.changes.length === 1
      ? "1 change listed"
      : `${diff.changes.length} changes listed`;
  let moved = "";
  if (rangeMoves !== null) {
    const within = rangeMoves.filter((m) => m.fit === "within").length;
    const partly = rangeMoves.length - within;
    moved = `, ${within === 1 ? "1 move" : `${within} moves`}${partly > 0 ? ` (and ${partly} that may lie partly outside)` : ""}`;
  }
  return `${counts}, ${listed}${moved}.`;
}

function CountsDiff({ diff, headingId }: { diff: Diff; headingId: string }) {
  const unchanged = unchangedText(diff.unchanged);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="console-label text-graphite">
        Confirmed counts, photo {diff.earlier + 1} → photo {diff.later + 1}
      </h3>
      {diff.changed.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {diff.changed.map((d) => (
            <li
              key={d.className}
              className="flex min-w-0 items-center gap-2 text-sm text-ink"
            >
              <ClassGlyph variant="pencil" name={d.className} />
              <span className="min-w-0 break-words tabular">
                {classDiffText(d)}
                {d.delta === 0 ? ", changed and changed back in between" : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-graphite">
          {diff.unchanged.length > 0
            ? "No confirmed count changed between these photos."
            : "Nothing was confirmed at either photo."}
        </p>
      )}
      {unchanged !== null ? (
        <p className="break-words text-sm text-graphite tabular">{unchanged}</p>
      ) : null}
    </section>
  );
}

function RangeChanges({
  diff,
  headingId,
  index,
  onShow,
}: {
  diff: Diff;
  headingId: string;
  index: number;
  onShow: (index: number) => void;
}) {
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="console-label text-graphite">
        Changes between them, oldest first
      </h3>
      {diff.changes.length === 0 ? (
        <p className="text-sm text-graphite">
          No confirmed changes between these photos.
        </p>
      ) : (
        <ol className="flex flex-col gap-2">
          {diff.changes.map((c) => {
            const { change } = c.entry.change;
            const byIndex = c.entry.change.byIndex;
            const shown = byIndex === index;
            const note = partlyNote(c, diff);
            return (
              <li
                key={`${change.class_name}-${change.change}-${byIndex}`}
                className={cn(
                  "flex flex-col gap-3 rounded-[3px] border bg-surface p-3 @xl:flex-row @xl:items-center @xl:justify-between",
                  shown ? "border-ink ring-2 ring-focus" : "border-rule",
                )}
              >
                <span className="flex min-w-0 items-start gap-3">
                  <ClassGlyph variant="pencil" name={change.class_name} />
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="font-medium text-ink">
                      {c.entry.title}
                    </span>
                    <span className="text-sm text-graphite">
                      {capitalize(
                        formatInterval(
                          change.happened_after?.captured_at ?? null,
                          change.happened_by.captured_at,
                        ),
                      )}
                      {" · "}
                      <span className="tabular">
                        {change.count_before} → {change.count_after}
                      </span>
                    </span>
                    {note !== null ? (
                      <span className="text-sm text-ink">{note}</span>
                    ) : null}
                  </span>
                </span>
                <button
                  type="button"
                  className={cn(pill, "shrink-0 self-start @xl:self-center")}
                  onClick={() => onShow(byIndex)}
                  aria-current={shown ? "true" : undefined}
                >
                  {shown ? "Shown now" : "Show this photo"}
                  <span className="sr-only">
                    {`: photo ${byIndex + 1}, where “${c.entry.title.toLowerCase()}” was first seen`}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** Why a move that straddles an end of the range is only partly in it. */
function moveFitNote(fit: MoveFit, diff: Diff): string | null {
  const from = `photo ${diff.earlier + 1}`;
  const to = `photo ${diff.later + 1}`;
  switch (fit) {
    case "within":
      return null;
    case "starts_before":
      return `Partly in this range: it may have happened before ${from}.`;
    case "ends_after":
      return `Partly in this range: it may have happened after ${to}.`;
    case "around":
      return `Partly in this range: it may have happened before ${from} or after ${to}.`;
  }
}

function RangeMoves({
  moves,
  found,
  diff,
  headingId,
  index,
  onShow,
}: {
  moves: SessionMoves | null;
  found: ReturnType<typeof movesBetween> | null;
  diff: Diff;
  headingId: string;
  index: number;
  onShow: (index: number) => void;
}) {
  const steps = useMemo(
    () => (found === null ? [] : moveSteps(found.map((m) => m.move))),
    [found],
  );
  // Counted only when they surely happened between the two photos; the
  // ones that straddle an end are counted apart, and each says why.
  const perClass = useMemo(
    () =>
      found === null
        ? []
        : movesPerClass(
            found.filter((m) => m.fit === "within").map((m) => m.move),
          ),
    [found],
  );
  const partly = (found ?? []).filter((m) => m.fit !== "within").length;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="console-label text-graphite">
        Moves between them, oldest first
      </h3>
      {moves === null ? (
        <p className="text-sm text-graphite">
          The moves could not be loaded from the history service.
        </p>
      ) : found === null ? (
        <p className="text-sm text-graphite">
          Moves were not recorded for this session, so the history cannot say
          whether anything moved between these photos.
        </p>
      ) : found.length === 0 ? (
        <p className="text-sm text-graphite">
          No move was recorded between these photos. Moves across photos that
          could not be lined up are unknown.
        </p>
      ) : (
        <>
          <p className="break-words text-sm text-ink tabular">
            {perClass.length > 0
              ? `Moved: ${perClass
                  .map(({ className, count }) =>
                    count === 1
                      ? `${className} once`
                      : `${className} ${count} times`,
                  )
                  .join(", ")}.`
              : "No move happened entirely between these photos."}
            {partly > 0
              ? ` ${partly === 1 ? "1 more move" : `${partly} more moves`} may lie partly outside them; the steps below say which.`
              : ""}
          </p>
          <details className="group rounded-[3px] border border-rule bg-surface">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 px-3 text-sm font-medium text-ink [&::-webkit-details-marker]:hidden">
              {steps.length === 1
                ? "Show the step"
                : `Show the ${steps.length} steps`}
              <DisclosureMark />
            </summary>
            <ol className="flex flex-col gap-2 border-t border-rule p-3">
              {steps.map((step) => {
                const shown = step.afterIndex === index;
                const note = moveFitNote(
                  moveFit(
                    step.beforeIndex,
                    step.afterIndex,
                    diff.earlier,
                    diff.later,
                  ),
                  diff,
                );
                return (
                  <li
                    key={step.key}
                    className={cn(
                      "flex flex-col gap-3 rounded-[3px] border bg-surface p-3 @xl:flex-row @xl:items-center @xl:justify-between",
                      shown ? "border-ink ring-2 ring-focus" : "border-rule",
                    )}
                  >
                    <span className="flex min-w-0 flex-col gap-1">
                      <span className="text-sm text-graphite">
                        Photo {step.beforeIndex + 1} → photo{" "}
                        {step.afterIndex + 1},{" "}
                        {formatInterval(
                          step.before.captured_at,
                          step.after.captured_at,
                        )}
                      </span>
                      <ul className="flex flex-col gap-1">
                        {step.moves.map((move, i) => (
                          <li
                            key={`${move.class_name}-${move.after.box}-${i}`}
                            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-graphite"
                          >
                            <ClassGlyph
                              variant="pencil"
                              name={move.class_name}
                            />
                            <span className="font-medium text-ink">
                              {move.class_name}
                            </span>
                            <span>{movePath(move)}</span>
                            <span className="tabular">
                              {moveShare(move.distance_long_sides)}
                              <span className="sr-only">
                                {" "}
                                of the photo&apos;s long side
                              </span>
                            </span>
                          </li>
                        ))}
                      </ul>
                      {note !== null ? (
                        <span className="text-sm text-ink">{note}</span>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      className={cn(
                        pill,
                        "shrink-0 self-start @xl:self-center",
                      )}
                      onClick={() => onShow(step.afterIndex)}
                      aria-current={shown ? "true" : undefined}
                    >
                      {shown ? "Shown now" : "Show this photo"}
                      <span className="sr-only">
                        {`: photo ${step.afterIndex + 1}, where the move was first seen`}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </details>
        </>
      )}
    </section>
  );
}
