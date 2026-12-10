import type { Spot } from "./spot";

/*
 * "How long here?" as a strip across the session's photos (components/spot-history.tsx):
 * what the service's `/spot` answer says about each photo, and nothing more. Photos it
 * did not check stay "unchecked"; a photo where the detector found nothing at the spot
 * is "empty" only when the answer says the spot was empty there (`stop == "absent"`),
 * and otherwise "not detected", which may still mean it was there.
 */

export type StripCell =
  /** A box of the class was at the spot. */
  | "here"
  /** Between two sightings, missed by the detector; still counted as here. */
  | "missed"
  /** Checked, no box at the spot, and the answer says the spot was empty. */
  | "empty"
  /** Checked and no box found, but that alone does not show the spot was empty. */
  | "not-detected"
  /** The photo the spot could not be followed into (outside it, or not lined up). */
  | "lost"
  /** Never checked: the answer says nothing about this photo. */
  | "unchecked";

export interface SpotStrip {
  cells: StripCell[];
  /** The photo asked about. */
  current: number;
  /** Put at the spot between these two photos (indexes), when the answer says so. */
  placed: { after: number; by: number } | null;
  /** Gone from the spot between these two photos, when the answer says so. */
  left: { after: number; by: number } | null;
}

export function spotStrip(spot: Spot): SpotStrip {
  const count = spot.session_photo_count;
  const first = spot.first_seen.photo_index;
  const last = spot.last_seen.photo_index;
  const missed = new Set(spot.missed.map((p) => p.photo_index));
  const cells: StripCell[] = Array.from({ length: count }, (_, i) =>
    i >= first && i <= last ? (missed.has(i) ? "missed" : "here") : "unchecked",
  );
  for (const side of [spot.earlier, spot.later]) {
    const gone = side.stop === "absent";
    for (const photo of side.not_detected) {
      if (photo.photo_index < count)
        cells[photo.photo_index] = gone ? "empty" : "not-detected";
    }
    if (side.lost_at !== null && side.lost_at.photo_index < count)
      cells[side.lost_at.photo_index] = "lost";
  }
  const placed =
    spot.earlier.stop === "absent" && spot.before_first !== null
      ? { after: spot.before_first.photo_index, by: first }
      : null;
  const left =
    spot.later.stop === "absent" && spot.after_last !== null
      ? { after: last, by: spot.after_last.photo_index }
      : null;
  return { cells, current: spot.photo.photo_index, placed, left };
}

/** The photo index under a point `share` (0 to 1) of the way along a strip of `count`. */
export function stripIndexAt(share: number, count: number): number {
  if (count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, Math.floor(share * count)));
}
