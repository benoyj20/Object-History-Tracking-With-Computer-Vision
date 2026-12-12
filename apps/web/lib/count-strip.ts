import { countOf, plural } from "./format";
import type { PhotoRef, SessionDetectedCounts } from "./schemas";
import type { Lane } from "./timeline";

/*
 * One row per class across a session's photos: what the detector counted in
 * each photo next to the confirmed count. The counter (class-count-v1) only
 * changes a count once the same new number holds in 2 photos in a row, and
 * dates the change from the first of them, so wherever the two still differ
 * the detector slipped (missed or doubled an object) and the counter ignored
 * it, or the session ended before a second photo could confirm it. Both
 * numbers come from the service; nothing is filled in.
 */

/** The counter's confirmation rule, as the page states it to people. */
export const CONFIRMATION_PHOTOS = 2;

export interface StripRow {
  className: string;
  /** Boxes the detector found in each photo; null where the service gave no counts. */
  detected: (number | null)[];
  /** Confirmed count at each photo. */
  confirmed: number[];
  /** Photo indexes where the detector's count differs from the confirmed one. */
  disagreements: number[];
  /** The largest count in the row, at least 1, for scaling bars. */
  max: number;
}

export function countStrip(
  photos: PhotoRef[],
  lanes: Lane[],
  detected: SessionDetectedCounts["photos"] | null,
): StripRow[] {
  const byPhoto = new Map(
    (detected ?? []).map((entry) => [entry.photo.photo_id, entry.counts]),
  );
  const classes = new Set(lanes.map((lane) => lane.className));
  for (const counts of byPhoto.values()) {
    for (const name of Object.keys(counts)) classes.add(name);
  }
  return [...classes].sort().map((className) => {
    const lane = lanes.find((l) => l.className === className);
    const confirmed = photos.map((_, i) => lane?.counts[i] ?? 0);
    const seen = photos.map((photo) => {
      const counts = byPhoto.get(photo.photo_id);
      return counts === undefined ? null : (counts[className] ?? 0);
    });
    const disagreements = seen.flatMap((count, i) =>
      count !== null && count !== confirmed[i] ? [i] : [],
    );
    const max = Math.max(1, ...confirmed, ...seen.map((n) => n ?? 0));
    return { className, detected: seen, confirmed, disagreements, max };
  });
}

/** "photos 3, 4 and 9" (1-based, as the page numbers photos). */
export function photoList(indexes: number[]): string {
  const numbers = indexes.map((i) => String(i + 1));
  if (numbers.length <= 1) return `photo ${numbers.join("")}`;
  return `photos ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;
}

/** Change in the confirmed count at each photo (0 at the first photo). */
export function countChanges(row: StripRow): number[] {
  return row.confirmed.map((count, i) =>
    i === 0 ? 0 : count - (row.confirmed[i - 1] ?? count),
  );
}

/**
 * Consecutive photos where the detector's count differed from the confirmed
 * one. `ignored`: the counter did not take the new number because it did not
 * hold long enough. `unconfirmed`: it reaches the session's last photo, so no
 * later photo could confirm it.
 */
export interface Slip {
  className: string;
  first: number;
  last: number;
  /** What the detector counted in each photo of the slip. */
  seen: number[];
  /** The confirmed count the history kept through the slip. */
  kept: number;
  outcome: "ignored" | "unconfirmed";
}

export function stripSlips(row: StripRow): Slip[] {
  const slips: Slip[] = [];
  const lastPhoto = row.confirmed.length - 1;
  for (const i of row.disagreements) {
    const seen = row.detected[i];
    const kept = row.confirmed[i];
    if (seen === null || seen === undefined || kept === undefined) continue;
    const open = slips.at(-1);
    if (open && open.last === i - 1 && open.kept === kept) {
      open.last = i;
      open.seen.push(seen);
    } else {
      slips.push({
        className: row.className,
        first: i,
        last: i,
        seen: [seen],
        kept,
        outcome: "ignored",
      });
    }
  }
  for (const slip of slips) {
    if (slip.last === lastPhoto) slip.outcome = "unconfirmed";
  }
  return slips;
}

/** "Photo 5" or "Photos 5–6" (1-based). */
export function slipPhotos(slip: Slip): string {
  return slip.first === slip.last
    ? `Photo ${slip.first + 1}`
    : `Photos ${slip.first + 1}–${slip.last + 1}`;
}

/** Why the history ignored a slip, said once when every slip shares it. */
export const IGNORED_REASON = `Ignored: the new number did not hold for ${CONFIRMATION_PHOTOS} photos in a row.`;

/**
 * "Photo 5: the detector saw 0 forks, the history kept 1. Ignored: …". With
 * `withReason` false the reason is left off, for a list that says it once
 * (`sharedSlipReason`).
 */
export function slipText(slip: Slip, withReason = true): string {
  const seen = slip.seen.map((n, i) =>
    i === 0 ? countOf(n, slip.className) : String(n),
  );
  const why =
    slip.outcome === "unconfirmed"
      ? "Not counted yet: the session ended before a second photo could confirm it."
      : IGNORED_REASON;
  const what = `${slipPhotos(slip)}: the detector saw ${seen.join(", then ")}; the history kept ${slip.kept}.`;
  return withReason ? `${what} ${why}` : what;
}

/**
 * The sentence to say once above a list of two or more slips that were all
 * ignored for the same reason, instead of on each; null otherwise.
 */
export function sharedSlipReason(slips: readonly Slip[]): string | null {
  return slips.length > 1 && slips.every((s) => s.outcome === "ignored")
    ? `In each, the new number did not hold for ${CONFIRMATION_PHOTOS} photos in a row, so the history ignored it.`
    : null;
}

/**
 * One sentence per slip the photo at `index` is part of, for a note on the
 * photo itself: what the detector saw there and what the history kept.
 */
export function photoSlipNotes(rows: StripRow[], index: number): string[] {
  return rows.flatMap((row) =>
    stripSlips(row)
      .filter((slip) => slip.first <= index && index <= slip.last)
      .map((slip) => {
        const number = slip.seen[index - slip.first];
        const seen = countOf(number, slip.className);
        // "No later photo could confirm" only where every photo from here
        // to the session's end saw this number; a slip that changed number
        // on its way to the end was not held, whatever its outcome.
        const heldToEnd =
          slip.outcome === "unconfirmed" &&
          slip.seen.slice(index - slip.first).every((n) => n === number);
        const why = heldToEnd
          ? "no later photo could confirm the new number"
          : `the new number did not hold for ${CONFIRMATION_PHOTOS} photos in a row`;
        return `The detector saw ${seen} in this photo; the history kept ${slip.kept}, because ${why}.`;
      }),
  );
}

/** The one-line answer the panel leads with. */
export function stripVerdict(
  rows: StripRow[],
  photoCount: number,
  available: boolean,
): string {
  if (!available)
    return "The detector's own counts could not be loaded, so this check is not available.";
  const slips = rows.flatMap(stripSlips);
  if (slips.length === 0)
    return `The detector's count matched the history in all ${plural(photoCount, "photo")}.`;
  const photosWithSlip = new Set(rows.flatMap((row) => row.disagreements)).size;
  const unconfirmed = slips.filter((s) => s.outcome === "unconfirmed").length;
  const ignored = slips.length - unconfirmed;
  const slipped = `The detector's count slipped in ${photosWithSlip} of ${plural(photoCount, "photo")}.`;
  if (unconfirmed === 0)
    return `${slipped} The history ignored ${slips.length === 1 ? "it" : "every one"}, so none became a change.`;
  const atEnd = `${unconfirmed === 1 ? "one" : unconfirmed} at the end of the session could not be confirmed yet`;
  if (ignored === 0)
    return `${slipped} The session ended before a second photo could confirm ${slips.length === 1 ? "it" : "them"}, so the history has not counted ${slips.length === 1 ? "it" : "them"}.`;
  const parts = [
    slipped,
    `The history ignored ${ignored === 1 ? "one" : ignored}, and ${atEnd}.`,
  ];
  return parts.join(" ");
}
