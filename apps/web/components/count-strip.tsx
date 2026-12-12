"use client";

import { useState } from "react";
import { ClassGlyph } from "@/components/class-glyph";
import { AttentionMark, CheckMark } from "@/components/marks";
import { PanelHeading } from "@/components/panel-heading";
import {
  CONFIRMATION_PHOTOS,
  countChanges,
  sharedSlipReason,
  slipText,
  stripSlips,
  stripVerdict,
  type Slip,
  type StripRow,
} from "@/lib/count-strip";
import { classPlural } from "@/lib/format";
import { cn } from "@/lib/utils";

/*
 * "Where did the detector's count slip?": a plain-words verdict, one
 * sentence per slip (a photo where the detector's count differs from the
 * count the history kept), and a table of the detector's number in every
 * photo with the slips and the history's real changes marked. The table is a
 * real table, so screen readers can read it cell by cell; clicking a cell
 * shows that photo, and keyboard users have the slip buttons, the scrubber
 * and the arrow keys.
 */

/** Slips listed before "Show all" folds the rest away. */
const SLIPS_SHOWN = 5;

export function CountStrip({
  rows,
  photoCount,
  index,
  available,
  onSelect,
}: {
  rows: StripRow[];
  photoCount: number;
  index: number;
  /** False when the service could not give the detector's counts. */
  available: boolean;
  onSelect: (index: number) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  if (rows.length === 0) return null;
  const slips = rows
    .flatMap(stripSlips)
    .sort(
      (a, b) => a.first - b.first || a.className.localeCompare(b.className),
    );
  const shown = showAll ? slips : slips.slice(0, SLIPS_SHOWN);
  // Said once above the list when every slip shares it, not on each.
  const sharedReason = sharedSlipReason(slips);
  const slipAt = new Set(
    slips.flatMap((slip) =>
      Array.from(
        { length: slip.last - slip.first + 1 },
        (_, k) => `${slip.className}:${slip.first + k}`,
      ),
    ),
  );

  return (
    <section
      aria-labelledby="strip-heading"
      className="flex min-w-0 flex-col gap-4"
    >
      <PanelHeading
        id="strip-heading"
        context={`${photoCount === 1 ? "1 photo" : `${photoCount} photos`} checked`}
        title="Where did the detector’s count slip?"
        hint={`It counts every photo on its own, so now and then it misses an object (a hand in the way) or counts one twice. A count only changes when the new number holds for ${CONFIRMATION_PHOTOS} photos in a row, so a one-photo slip never becomes a change. Listed here: the slips the history ignored. A slip that lasted ${CONFIRMATION_PHOTOS} photos or more did become a change; Changes lists those, and labels the ones more likely a detector mistake. Not seen by this check: a miscount that lasts, an object taken for another class, or a box in the wrong place.`}
      />

      <p
        className={cn(
          "flex items-start gap-2 rounded-[3px] px-3 py-2 text-sm",
          available && slips.length === 0
            ? "border border-rule-strong text-ink"
            : "border border-danger/60 text-ink",
        )}
      >
        {available && slips.length === 0 ? (
          <CheckMark className="mt-0.5 text-plate" />
        ) : (
          <AttentionMark className="mt-0.5 text-danger" />
        )}
        <span>{stripVerdict(rows, photoCount, available)}</span>
      </p>

      {shown.length > 0 && sharedReason ? (
        <p className="text-sm text-graphite">{sharedReason}</p>
      ) : null}
      {shown.length > 0 ? (
        <ul
          className="flex flex-col gap-1"
          aria-label="Where the detector slipped"
        >
          {shown.map((slip) => (
            <SlipItem
              key={`${slip.className}-${slip.first}`}
              slip={slip}
              withReason={sharedReason === null}
              onSelect={onSelect}
            />
          ))}
        </ul>
      ) : null}
      {slips.length > SLIPS_SHOWN ? (
        <button
          type="button"
          className="min-h-11 self-start text-sm font-medium text-ink underline underline-offset-4"
          aria-expanded={showAll}
          onClick={() => setShowAll((all) => !all)}
        >
          {showAll ? "Show fewer" : `Show all ${slips.length} slips`}
        </button>
      ) : null}

      {available ? (
        <CountTable
          rows={rows}
          photoCount={photoCount}
          index={index}
          slipAt={slipAt}
          onSelect={onSelect}
        />
      ) : null}
    </section>
  );
}

function SlipItem({
  slip,
  withReason,
  onSelect,
}: {
  slip: Slip;
  withReason: boolean;
  onSelect: (index: number) => void;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[3px] px-1 py-1 text-sm">
      <span className="flex min-w-0 flex-1 basis-64 items-start gap-2">
        <ClassGlyph variant="pencil" name={slip.className} />
        <span className="text-ink">{slipText(slip, withReason)}</span>
      </span>
      <button
        type="button"
        className="inline-flex min-h-11 shrink-0 items-center rounded-[3px] border border-rule px-3 text-xs font-medium text-ink hover:bg-sunken focus-visible:bg-sunken"
        onClick={() => onSelect(slip.first)}
      >
        Show photo {slip.first + 1}
      </button>
    </li>
  );
}

function CountTable({
  rows,
  photoCount,
  index,
  slipAt,
  onSelect,
}: {
  rows: StripRow[];
  photoCount: number;
  index: number;
  slipAt: ReadonlySet<string>;
  onSelect: (index: number) => void;
}) {
  const columns = Array.from({ length: photoCount }, (_, i) => i);
  return (
    <div className="flex flex-col gap-2">
      <div
        role="region"
        aria-label="The detector's count in every photo"
        tabIndex={0}
        className="-mx-1 overflow-x-auto px-1 pb-1"
      >
        <table className="border-separate border-spacing-0 text-center text-sm tabular">
          <caption className="sr-only">
            How many of each object the detector found in each photo. Cells
            marked &ldquo;kept&rdquo; are slips the history ignored;
            &ldquo;+1&rdquo; or &ldquo;−1&rdquo; marks where the history&apos;s
            count changed.
          </caption>
          <thead>
            <tr>
              <th
                scope="col"
                className="sticky left-0 z-10 bg-surface pr-3 text-left text-xs font-medium text-graphite"
              >
                Photo
              </th>
              {columns.map((i) => (
                <th
                  key={i}
                  scope="col"
                  aria-current={i === index ? "true" : undefined}
                  className={cn(
                    "h-8 min-w-11 cursor-pointer rounded-t-[3px] px-1 text-xs font-medium",
                    i === index ? "bg-ink text-stone" : "text-graphite",
                  )}
                  onClick={() => onSelect(i)}
                >
                  {i + 1}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const changes = countChanges(row);
              return (
                <tr key={row.className}>
                  <th
                    scope="row"
                    className="sticky left-0 z-10 bg-surface pr-3 text-left font-normal"
                  >
                    <span className="flex items-center gap-2 whitespace-nowrap text-ink">
                      <ClassGlyph variant="pencil" name={row.className} />
                      {classPlural(row.className)}
                    </span>
                  </th>
                  {columns.map((i) => (
                    <Cell
                      key={i}
                      seen={row.detected[i] ?? null}
                      kept={row.confirmed[i] ?? 0}
                      change={changes[i] ?? 0}
                      slip={slipAt.has(`${row.className}:${i}`)}
                      current={i === index}
                      onClick={() => onSelect(i)}
                    />
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-graphite">
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="tabular">
            <SlipNumber value={3} /> <span>kept 2</span>
          </span>
          Slip: the detector&apos;s number struck out, with the count the
          history kept
        </li>
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="font-semibold text-ink">
            +1
          </span>
          The history&apos;s count changed in this photo
        </li>
        <li>Choose a photo number or cell to show that photo.</li>
      </ul>
    </div>
  );
}

function Cell({
  seen,
  kept,
  change,
  slip,
  current,
  onClick,
}: {
  seen: number | null;
  kept: number;
  change: number;
  slip: boolean;
  current: boolean;
  onClick: () => void;
}) {
  return (
    <td
      className={cn(
        "h-12 min-w-11 cursor-pointer border-y border-transparent px-1 align-middle",
        current && "bg-sunken",
      )}
      onClick={onClick}
    >
      <span className="mx-auto flex h-10 w-10 flex-col items-center justify-center leading-tight">
        {seen === null ? (
          <>
            <span aria-hidden="true" className="text-graphite">
              –
            </span>
            <span className="sr-only">not available</span>
          </>
        ) : slip ? (
          <SlipNumber value={seen} />
        ) : (
          <span className={cn(seen === 0 ? "text-graphite" : "text-ink")}>
            {seen}
          </span>
        )}
        {slip ? (
          <span className="text-[11px] text-graphite">kept {kept}</span>
        ) : change !== 0 ? (
          <span className="text-[11px] font-semibold text-ink">
            {change > 0 ? `+${change}` : `−${-change}`}
          </span>
        ) : null}
      </span>
    </td>
  );
}

/** A slip's number, struck out as a correction; the cell's
 * "kept N" (and the caption) carry the meaning in text. */
function SlipNumber({ value }: { value: number }) {
  return (
    <span className="font-semibold text-ink line-through decoration-danger decoration-2">
      {value}
    </span>
  );
}
