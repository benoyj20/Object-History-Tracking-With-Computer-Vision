import type { CountChange, PhotoRef } from "./schemas";

/*
 * Derives the per-class "ledger" for one session from the service's photos and
 * count changes. Nothing is invented: every count comes from a recorded change,
 * and every change keeps its two photos (happened after / happened by).
 */

export interface LaneChange {
  change: CountChange;
  /** Index of the last photo with the old count, or null when present from the start. */
  afterIndex: number | null;
  /** Index of the photo that confirmed the new count. */
  byIndex: number;
}

export interface Lane {
  className: string;
  /** Confirmed count at each photo (0 where the class is absent). */
  counts: number[];
  changes: LaneChange[];
}

export function buildLanes(photos: PhotoRef[], changes: CountChange[]): Lane[] {
  const indexOf = new Map(
    photos.map((photo, index) => [photo.photo_id, index]),
  );
  const byClass = new Map<string, LaneChange[]>();
  for (const change of changes) {
    const byIndex = indexOf.get(change.happened_by.photo_id);
    if (byIndex === undefined) continue;
    const afterIndex =
      change.happened_after === null
        ? null
        : (indexOf.get(change.happened_after.photo_id) ?? null);
    const list = byClass.get(change.class_name) ?? [];
    list.push({ change, afterIndex, byIndex });
    byClass.set(change.class_name, list);
  }
  return [...byClass.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([className, list]) => {
      const ordered = [...list].sort((a, b) => a.byIndex - b.byIndex);
      const counts = photos.map(() => 0);
      for (const { change, byIndex } of ordered) {
        for (let i = byIndex; i < counts.length; i += 1)
          counts[i] = change.count_after;
      }
      return { className, counts, changes: ordered };
    });
}

/** Changes after the first photo that a photo index sits inside or confirms. */
export function changesAt(lanes: Lane[], index: number): LaneChange[] {
  return lanes.flatMap((lane) =>
    lane.changes.filter(
      (c) =>
        c.change.change !== "present_at_first_photo" && c.byIndex === index,
    ),
  );
}

/** Indexes of photos that confirm a change, for "previous/next change" navigation. */
export function changeIndexes(lanes: Lane[]): number[] {
  const indexes = new Set<number>();
  for (const lane of lanes) {
    for (const c of lane.changes) {
      if (c.change.change !== "present_at_first_photo") indexes.add(c.byIndex);
    }
  }
  return [...indexes].sort((a, b) => a - b);
}

export function previousChange(
  indexes: number[],
  current: number,
): number | null {
  const earlier = indexes.filter((i) => i < current);
  return earlier.length ? earlier[earlier.length - 1] : null;
}

export function nextChange(indexes: number[], current: number): number | null {
  return indexes.find((i) => i > current) ?? null;
}
