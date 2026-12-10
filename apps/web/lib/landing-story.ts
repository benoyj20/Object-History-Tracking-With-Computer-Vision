import { classPlural } from "./format";
import type { DemoChange, DemoPhoto } from "./landing-demo";

/*
 * Shared wording for the landing page's counter story (the demo morning, or the
 * latest session read from the history service): change intervals as the two
 * photos that bracket them, and the confirmed counts at a photo. Everything is
 * derived from the exported demo history or the service's own answers; nothing
 * is invented.
 */

/**
 * A photo of the story. A photo read from the history service also carries the
 * counts the service confirmed at it (from its present-at-first-photo and change
 * events), which can differ from the boxes the detector drew in it. The
 * exported demo photos leave it out: their first photo's boxes are the
 * confirmed start.
 */
export interface StoryPhoto extends DemoPhoto {
  confirmed?: Readonly<Record<string, number>>;
}

/** "9:30 am" + "9:36 am" -> "between 9:30 and 9:36 am". */
export function betweenText(from: string, to: string): string {
  const suffix = (t: string) => t.slice(-2);
  const start = suffix(from) === suffix(to) ? from.slice(0, -3) : from;
  return `between ${start} and ${to}`;
}

/** "9:30–9:36 am", for the monumental interval figure. */
export function intervalFigure(from: string, to: string): string {
  const suffix = (t: string) => t.slice(-2);
  const start = suffix(from) === suffix(to) ? from.slice(0, -3) : from;
  return `${start}–${to}`;
}

/**
 * Confirmed counts per class in the first photo: the service's own when the
 * photo carries them, otherwise as the detector boxed it (the demo export).
 */
export function startingCounts(photos: StoryPhoto[]): Map<string, number> {
  const confirmed = photos[0]?.confirmed;
  if (confirmed) {
    return new Map(Object.entries(confirmed).filter(([, n]) => n > 0));
  }
  const counts = new Map<string, number>();
  for (const box of photos[0]?.boxes ?? []) {
    counts.set(box.className, (counts.get(box.className) ?? 0) + 1);
  }
  return counts;
}

/** The confirmed counts at photo `index`: the start plus every change by then. */
export function countsAt(
  photos: StoryPhoto[],
  changes: DemoChange[],
  index: number,
): Map<string, number> {
  const counts = startingCounts(photos);
  for (const change of changes) {
    if (change.toIndex <= index) counts.set(change.className, change.after);
  }
  return counts;
}

/** "2 cups, a fork, a glass and a plate" (classes with a count of 0 left out). */
export function countsSentence(counts: Map<string, number>): string {
  const parts = [...counts.entries()]
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, n]) => (n === 1 ? `a ${name}` : `${n} ${classPlural(name)}`));
  if (parts.length === 0) return "nothing";
  if (parts.length === 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}
