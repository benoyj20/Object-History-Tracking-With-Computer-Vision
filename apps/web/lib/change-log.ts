import { classPlural, countOf } from "./format";
import type { PhotoRef } from "./schemas";
import type { Lane, LaneChange } from "./timeline";

/*
 * The session's changes as a plain log, oldest first, worded for people rather
 * than engineers: "A cup was taken away". Each entry keeps the photo before
 * and the photo after the change, which bound when it happened.
 */

export interface LogEntry {
  change: LaneChange;
  title: string;
  before: PhotoRef | null;
  after: PhotoRef;
}

function article(word: string): string {
  return /^[aeiou]/i.test(word) ? "An" : "A";
}

export function changeTitle(c: LaneChange): string {
  const { class_name: name, count_before, count_after } = c.change;
  const amount = Math.abs(count_after - count_before);
  const verb = c.change.change === "added" ? "put down" : "taken away";
  return amount === 1
    ? `${article(name)} ${name} was ${verb}`
    : `${amount} ${classPlural(name)} were ${verb}`;
}

/** Every change after the first photo, oldest first; ties keep class order. */
export function changeLog(lanes: Lane[], photos: PhotoRef[]): LogEntry[] {
  return lanes
    .flatMap((lane) => lane.changes)
    .filter((c) => c.change.change !== "present_at_first_photo")
    .sort(
      (a, b) =>
        a.byIndex - b.byIndex ||
        a.change.class_name.localeCompare(b.change.class_name),
    )
    .map((c) => ({
      change: c,
      title: changeTitle(c),
      before: c.afterIndex === null ? null : (photos[c.afterIndex] ?? null),
      after: photos[c.byIndex],
    }));
}

/** What the first photo's confirmed counts were, as "2 cups, 1 fork". */
export function startingCounts(lanes: Lane[]): string {
  const present = lanes
    .filter((lane) => lane.counts[0] > 0)
    .map((lane) => countOf(lane.counts[0], lane.className));
  return present.length ? present.join(", ") : "nothing";
}
