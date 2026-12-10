"use client";

import { classColor } from "@/components/class-glyph";
import type { Spot } from "@/lib/spot";
import { spotStrip, stripIndexAt, type StripCell } from "@/lib/spot-strip";

/*
 * The "How long here?" answer drawn across the session: one cell per photo,
 * filled where a box of the class was at the spot, hatched where the detector
 * missed it between sightings, outlined where nothing was found, faint where
 * the answer did not check. The gaps where it was put down or taken away are
 * marked between their two photos, as the intervals they are. Clicking a cell
 * opens its photo. Decorative: the sentences under it say the same in words,
 * and the photo scrubber reaches every photo from the keyboard.
 */

const LEGEND: Record<StripCell, string> = {
  here: "here",
  missed: "missed, still counted",
  empty: "not here",
  "not-detected": "not detected",
  lost: "could not follow",
  unchecked: "not checked",
};

export function SpotStrip({
  spot,
  onSelect,
}: {
  spot: Spot;
  onSelect: (photoIndex: number) => void;
}) {
  const strip = spotStrip(spot);
  const count = strip.cells.length;
  const at = (index: number) => `${(index / count) * 100}%`;
  const shown = [...new Set(strip.cells)];
  return (
    <div
      aria-hidden="true"
      className="spot-strip mt-2"
      style={{ "--spot-class": classColor(spot.class_name) }}
    >
      <div
        className="relative flex h-4 cursor-pointer gap-px"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          onSelect(
            stripIndexAt((event.clientX - rect.left) / rect.width, count),
          );
        }}
      >
        {strip.cells.map((cell, index) => (
          <span
            key={index}
            title={`Photo ${index + 1}: ${LEGEND[cell]}`}
            className="spot-cell flex-1"
            data-cell={cell}
            data-current={index === strip.current || undefined}
          />
        ))}
        {strip.placed ? (
          <span
            className="spot-gap"
            data-kind="placed"
            style={{ left: at(strip.placed.by) }}
          />
        ) : null}
        {strip.left ? (
          <span
            className="spot-gap"
            data-kind="left"
            style={{ left: at(strip.left.by) }}
          />
        ) : null}
      </div>
      <div className="mt-1 flex justify-between text-[0.6875rem] text-graphite tabular">
        <span>photo 1</span>
        <span>photo {count}</span>
      </div>
      <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[0.6875rem] text-graphite">
        {shown.map((cell) => (
          <li key={cell} className="flex items-center gap-1">
            <span
              className="spot-cell inline-block size-2.5"
              data-cell={cell}
            />
            {LEGEND[cell]}
          </li>
        ))}
        {strip.placed ? (
          <li className="flex items-center gap-1">
            <span className="spot-key" data-kind="placed" />
            put down between
          </li>
        ) : null}
        {strip.left ? (
          <li className="flex items-center gap-1">
            <span className="spot-key" data-kind="left" />
            gone between
          </li>
        ) : null}
        <li className="flex items-center gap-1">
          <span
            className="spot-cell inline-block size-2.5"
            data-cell="here"
            data-current
          />
          this photo
        </li>
      </ul>
    </div>
  );
}
