"use client";

import { ClassGlyph, classColor } from "@/components/class-glyph";
import { SpotHistory } from "@/components/spot-history";
import { PanelHeading, PanelSubheading } from "@/components/panel-heading";
import { besideText } from "@/lib/beside";
import { countOf, formatMoment, regionLabel } from "@/lib/format";
import { boxMoveNotes, type SessionMoves } from "@/lib/moves";
import type { Snapshot } from "@/lib/schemas";

/*
 * The photo's boxes as a list (the text alternative to the drawing) and its
 * confirmed counts. It sits in the console's "In photo" tab, beside the photo:
 * hovering or focusing an item highlights its box there, through the
 * workbench's `highlight`. Each item has its "How long here?" history, and
 * a box the recorded moves arrived at or left from says so.
 */

function detectedCounts(snapshot: Snapshot): [string, number][] {
  const counts = new Map<string, number>();
  for (const item of snapshot.objects) {
    counts.set(item.class_name, (counts.get(item.class_name) ?? 0) + 1);
  }
  return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export function PhotoObjects({
  snapshot,
  moves,
  onHighlight,
  onSelectPhoto,
}: {
  snapshot: Snapshot;
  /** The session's recorded moves; null when not loaded. */
  moves: SessionMoves | null;
  /** The box to highlight in the photo, or null for none. */
  onHighlight: (box: number | null) => void;
  /** Opens another photo of the session by its index. */
  onSelectPhoto: (photoIndex: number) => void;
}) {
  const photo = snapshot.photo;
  if (photo === null) return null;
  const detected = detectedCounts(snapshot);
  const moveNotes = boxMoveNotes(moves?.moves ?? [], photo.photo_id);
  const confirmed = Object.entries(snapshot.confirmed.counts).sort(([a], [b]) =>
    a.localeCompare(b),
  );

  const shownAt = `Photo ${(snapshot.photo_index ?? 0) + 1} of ${snapshot.session_photo_count ?? "?"} · ${formatMoment(photo.captured_at, true)}`;

  return (
    <section aria-labelledby="detected-heading" className="flex flex-col gap-4">
      <PanelHeading
        id="detected-heading"
        context={shownAt}
        title="In this photo"
        hint="Point at an object to find its box. One photo can miss or double an object."
      />
      {snapshot.objects.length === 0 ? (
        <p className="text-sm text-graphite">
          The detector found nothing in this photo.
        </p>
      ) : (
        <ol className="@container -mx-2 flex flex-col">
          {snapshot.objects.map((item, index) => {
            const percent = Math.round(item.confidence * 100);
            const beside = besideText(item.nearest);
            return (
              <li
                key={`${item.label}-${index}`}
                // Two fixed columns where there is room: the object (label,
                // place, score) and its "How long here?" button, so every row
                // lines up. In a narrow panel the button goes under the object,
                // so the object's words keep the width.
                className="grid grid-cols-1 items-center gap-x-1 border-b border-rule/70 pb-1 last:border-b-0 @md:grid-cols-[minmax(0,1fr)_auto] @md:pb-0"
              >
                <button
                  type="button"
                  className="flex min-h-12 min-w-0 items-center gap-3 rounded-[3px] px-2 py-1.5 text-left text-sm hover:bg-sunken focus-visible:bg-sunken"
                  onMouseEnter={() => onHighlight(index)}
                  onMouseLeave={() => onHighlight(null)}
                  onFocus={() => onHighlight(index)}
                  onBlur={() => onHighlight(null)}
                  aria-describedby="labels-note"
                >
                  <span
                    className="flex h-6 min-w-6 items-center justify-center rounded-full text-xs font-semibold text-white tabular"
                    style={{ backgroundColor: classColor(item.class_name) }}
                    aria-hidden="true"
                  >
                    {index + 1}
                  </span>
                  <ClassGlyph variant="pencil" name={item.class_name} />
                  <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                      <span className="font-medium text-ink">{item.label}</span>
                      <span className="text-xs text-graphite">
                        {regionLabel(item.region)}
                      </span>
                      {beside ? (
                        <span className="text-xs text-graphite">
                          <span aria-hidden="true">· </span>
                          <span className="sr-only">, </span>
                          {beside}
                        </span>
                      ) : null}
                    </span>
                    {(moveNotes.get(index) ?? []).map((note, i) => (
                      <span key={`${i}-${note}`} className="text-xs text-ink">
                        <span aria-hidden="true">↝ </span>
                        {note}
                      </span>
                    ))}
                    <span
                      aria-hidden="true"
                      className="confidence-meter"
                      style={{ "--meter-colour": classColor(item.class_name) }}
                    >
                      <span style={{ width: `${percent}%` }} />
                    </span>
                  </span>
                  {/* "confidence", the detector's own word for its score;
                      "sure" is kept for how likely a change is real. */}
                  <span className="shrink-0 text-xs text-graphite tabular">
                    {percent}% confidence
                  </span>
                </button>
                <SpotHistory
                  key={`${photo.photo_id}-${index}`}
                  photoId={photo.photo_id}
                  box={index}
                  label={item.label}
                  onSelectPhoto={onSelectPhoto}
                />
              </li>
            );
          })}
        </ol>
      )}
      <p id="labels-note" className="-mt-1 text-xs text-graphite">
        Labels like “cup 1” count the boxes in this photo only; they are not
        identities across photos. A side such as “right of plate 1” is given
        only when one whole box lies past the other, in the photo’s directions;
        overlapping boxes get no side.
      </p>

      <PanelSubheading id="confirmed-heading" aside="held 2 photos in a row">
        Confirmed counts
      </PanelSubheading>
      {confirmed.length === 0 ? (
        <p className="text-sm text-graphite">
          No confirmed items at this photo.
        </p>
      ) : (
        <ul
          aria-labelledby="confirmed-heading"
          className="grid grid-cols-2 gap-2 @sm:grid-cols-3"
        >
          {confirmed.map(([name, count]) => {
            const seen = detected.find(([n]) => n === name)?.[1] ?? 0;
            return (
              <li
                key={name}
                className="flex items-center gap-2.5 rounded-[3px] bg-sunken/70 px-3 py-2.5"
              >
                <ClassGlyph variant="pencil" name={name} />
                <span className="font-display text-2xl leading-none text-ink tabular">
                  {count}
                </span>
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="truncate text-sm text-ink">
                    {countOf(count, name).replace(/^\d+ /, "")}
                  </span>
                  {seen !== count ? (
                    <span
                      className="text-xs text-graphite tabular"
                      title="Boxes in this photo"
                    >
                      {seen} seen
                    </span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {detected
        .filter(([name]) => !(name in snapshot.confirmed.counts))
        .map(([name, seen]) => (
          <p
            key={`unconfirmed-${name}`}
            className="-mt-2 text-xs text-graphite"
          >
            {countOf(seen, name)} seen here but not yet confirmed.
          </p>
        ))}
    </section>
  );
}
