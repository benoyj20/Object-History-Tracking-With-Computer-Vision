"use client";

import { useId, useMemo, useState } from "react";
import { ClassGlyph } from "@/components/class-glyph";
import { ComparePhotosDialog } from "@/components/compare-dialog";
import { PanelHeading, PanelSubheading } from "@/components/panel-heading";
import { sessionDigest } from "@/lib/digest";
import { formatInterval } from "@/lib/format";
import {
  classDiffText,
  momentDiff,
  partlyNote,
  photoOptionLabel,
  unchangedText,
  type MomentDiff as Diff,
} from "@/lib/moment-diff";
import type { PhotoRef } from "@/lib/schemas";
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
}

export function MomentDiff({
  photos,
  lanes,
  index,
  onSelect,
}: MomentDiffProps) {
  const digest = useMemo(() => sessionDigest(photos, lanes), [photos, lanes]);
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
      <PanelSubheading id="moments-heading">
        Compare two moments
      </PanelSubheading>
      <MomentComparison
        photos={photos}
        lanes={lanes}
        index={index}
        onSelect={onSelect}
      />
    </section>
  );
}

function MomentComparison({ photos, lanes, index, onSelect }: MomentDiffProps) {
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
      <div className="grid items-end gap-2 @sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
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
          className={cn(pill, "min-w-11 px-0 text-base")}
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
            : {summaryText(diff)}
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
              detail={` · ${summaryText(diff)}`}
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

/** "2 counts differ, 3 changes listed.", for the status line and dialog. */
function summaryText(diff: Diff): string {
  const moved = diff.changed.filter((d) => d.delta !== 0).length;
  const counts =
    moved === 0
      ? "no confirmed count differs"
      : moved === 1
        ? "1 count differs"
        : `${moved} counts differ`;
  const listed =
    diff.changes.length === 1
      ? "1 change listed"
      : `${diff.changes.length} changes listed`;
  return `${counts}, ${listed}.`;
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
