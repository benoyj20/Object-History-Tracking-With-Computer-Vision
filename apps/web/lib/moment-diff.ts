import { changeLog, type LogEntry } from "./change-log";
import {
  capitalise,
  classPlural,
  countOf,
  formatClock,
  formatDay,
  parseLocal,
} from "./format";
import type { PhotoRef } from "./schemas";
import type { Lane } from "./timeline";

/*
 * "Compare two moments": what the confirmed history says changed between two
 * photos of one session, like `git diff A..B` for the counter.
 *
 * Counts come straight from the lanes (`counts[i]`), so the net difference is
 * exactly what the history confirmed at each photo. A change is an interval,
 * not an instant: it happened after its "happened after" photo and by its
 * "happened by" photo. Against the range from photo `earlier` to photo `later`:
 *
 * - within: after >= earlier and by <= later. It happened inside the range.
 * - partly: the interval overlaps the range but is not inside it. It started
 *   before the earlier photo (or its start is unknown), or it was confirmed
 *   only after the later photo. A change confirmed after the later photo is
 *   not in the later photo's count, and the list says so.
 * - outside: confirmed at or before the earlier photo, or happened after the
 *   later photo. Not listed.
 *
 * "Present at the first photo" is the starting state, not a change, and is
 * never listed.
 */

export interface MomentRange {
  /** The earlier of the two chosen photos. */
  earlier: number;
  /** The later of the two chosen photos. */
  later: number;
  /** True when "From" was after "To"; the range is still shown in time order. */
  reversed: boolean;
  same: boolean;
}

export function momentRange(fromIndex: number, toIndex: number): MomentRange {
  return {
    earlier: Math.min(fromIndex, toIndex),
    later: Math.max(fromIndex, toIndex),
    reversed: fromIndex > toIndex,
    same: fromIndex === toIndex,
  };
}

export interface ClassDiff {
  className: string;
  /** Confirmed count at the earlier photo. */
  from: number;
  /** Confirmed count at the later photo. */
  to: number;
  delta: number;
  /** Changes of this class confirmed inside the range (by in (earlier, later]). */
  countedChanges: number;
}

export interface RangeChange {
  entry: LogEntry;
  fit: "within" | "partly";
  /** It may have happened before the earlier photo (or its start is unknown). */
  mayStartBefore: boolean;
  /** It was confirmed after the later photo, so the later count does not include it. */
  confirmedAfter: boolean;
}

export interface MomentDiff extends MomentRange {
  /** Classes whose count differs, or that changed and came back, in class order. */
  changed: ClassDiff[];
  /** Classes present at both photos with the same count and no change between. */
  unchanged: ClassDiff[];
  /** Changes overlapping the range, oldest first. Empty for the same photo. */
  changes: RangeChange[];
}

function clampIndex(index: number, photoCount: number): number {
  return Math.min(Math.max(0, Math.trunc(index)), Math.max(0, photoCount - 1));
}

function rangeChange(
  entry: LogEntry,
  earlier: number,
  later: number,
): RangeChange | null {
  const { afterIndex, byIndex } = entry.change;
  // An unknown start could be any time before the confirming photo.
  const after = afterIndex ?? Number.NEGATIVE_INFINITY;
  if (!(after < later && byIndex > earlier)) return null;
  const mayStartBefore = after < earlier;
  const confirmedAfter = byIndex > later;
  return {
    entry,
    fit: mayStartBefore || confirmedAfter ? "partly" : "within",
    mayStartBefore,
    confirmedAfter,
  };
}

/**
 * The difference between photo `fromIndex` and photo `toIndex`. Indexes out of
 * range are clamped to the session; a reversed pair is compared in time order
 * and marked `reversed`.
 */
export function momentDiff(
  photos: PhotoRef[],
  lanes: Lane[],
  fromIndex: number,
  toIndex: number,
): MomentDiff {
  const range = momentRange(
    clampIndex(fromIndex, photos.length),
    clampIndex(toIndex, photos.length),
  );
  const { earlier, later } = range;
  const changes = range.same
    ? []
    : changeLog(lanes, photos)
        .map((entry) => rangeChange(entry, earlier, later))
        .filter((c) => c !== null);

  const changed: ClassDiff[] = [];
  const unchanged: ClassDiff[] = [];
  for (const lane of lanes) {
    const from = lane.counts[earlier] ?? 0;
    const to = lane.counts[later] ?? 0;
    // Changes this class confirmed by the later photo; these make up `delta`.
    const countedChanges = changes.filter(
      (c) =>
        c.entry.change.change.class_name === lane.className &&
        !c.confirmedAfter,
    ).length;
    const diff: ClassDiff = {
      className: lane.className,
      from,
      to,
      delta: to - from,
      countedChanges,
    };
    if (diff.delta !== 0 || countedChanges > 0) changed.push(diff);
    else if (from > 0) unchanged.push(diff);
    // A class absent at both photos with no change between is not mentioned.
  }
  return { ...range, changed, unchanged, changes };
}

/** "+1", "−2" (real minus sign), or "no net change". */
export function deltaText(delta: number): string {
  if (delta === 0) return "no net change";
  return delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`;
}

/** "Cups: 2 → 1 (−1)". */
export function classDiffText(diff: ClassDiff): string {
  return `${capitalise(classPlural(diff.className))}: ${diff.from} → ${diff.to} (${deltaText(diff.delta)})`;
}

/** "Unchanged: 1 fork, 1 glass, 1 plate", or null when nothing is unchanged. */
export function unchangedText(unchanged: ClassDiff[]): string | null {
  if (unchanged.length === 0) return null;
  return `Unchanged: ${unchanged.map((d) => countOf(d.from, d.className)).join(", ")}`;
}

/** True when every photo was taken on the same day in the same offset. */
export function oneDay(photos: PhotoRef[]): boolean {
  const first = photos[0];
  if (first === undefined) return true;
  const a = parseLocal(first.captured_at);
  return photos.every((photo) => {
    const b = parseLocal(photo.captured_at);
    return (
      a.year === b.year &&
      a.month === b.month &&
      a.day === b.day &&
      a.offset === b.offset
    );
  });
}

/**
 * Option text for a photo picker: "Photo 3 · 9:12 am", with the day added
 * when the session spans more than one day or offset.
 */
export function photoOptionLabel(photos: PhotoRef[], index: number): string {
  const photo = photos[index];
  if (!photo) return `Photo ${index + 1}`;
  const day = oneDay(photos) ? "" : `, ${formatDay(photo.captured_at)}`;
  // Seconds on every option when any photo has them, so the list lines up
  // and "1:38 am" never reads as rounded beside "1:38:06 am".
  const seconds = photos.some((p) => parseLocal(p.captured_at).second !== 0)
    ? "always"
    : true;
  return `Photo ${index + 1} · ${formatClock(photo.captured_at, seconds)}${day}`;
}

/** Why a change is only partly in the range, in words; null when it is within. */
export function partlyNote(c: RangeChange, diff: MomentRange): string | null {
  if (c.fit === "within") return null;
  const from = `photo ${diff.earlier + 1}`;
  const to = `photo ${diff.later + 1}`;
  const reasons: string[] = [];
  if (c.mayStartBefore) {
    reasons.push(
      c.entry.change.afterIndex === null
        ? `its start is unknown, so it may have happened before ${from}`
        : `it may have happened before ${from}`,
    );
  }
  if (c.confirmedAfter) {
    reasons.push(
      `it may have happened after ${to}; it was confirmed only at photo ${c.entry.change.byIndex + 1}, so ${to}'s count does not include it`,
    );
  }
  return `Partly in this range: ${reasons.join(", and ")}.`;
}
