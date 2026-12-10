import type { DemoChange, DemoPhoto } from "./landing-demo";
import { betweenText, countsAt, intervalFigure } from "./landing-story";

/*
 * What the landing page's rendered counter says about one object when it is
 * clicked: its class's morning in the demo history, read at the photo the
 * render stages. Built only from the exported demo photos (the detector's
 * boxes) and confirmed changes. The history counts a class at a spot; it never
 * tracks one particular object, so nothing here claims which cup left.
 */

export interface HistoryEntry {
  key: string;
  /** Margin time: a photo time, or "9:30–9:36 am" for a change between photos. */
  time: string;
  mark: "seen" | "between";
  title: string;
  /** Continues the title as one sentence: "Put down" + "between 9:30 and 9:36 am." */
  detail: string;
  /** Where the entry falls relative to the photo the render stages. */
  relation: "before" | "after";
}

export interface ObjectHistory {
  className: string;
  /** Confirmed count of the class in each demo photo. */
  counts: number[];
  /** Boxes the detector drew for the class in each demo photo. */
  boxes: number[];
  /** Photos with at least one box for the class. */
  photosSeen: number;
  /** Photos where the detector drew fewer boxes than the confirmed count. */
  slips: number;
  /** When the current run of presence began, as of the staged photo. */
  since: string;
  entries: HistoryEntry[];
  /** One sentence for the summary table. */
  story: string;
}

export function displayName(className: string): string {
  return className.charAt(0).toUpperCase() + className.slice(1);
}

function boxCount(photo: DemoPhoto, className: string): number {
  return photo.boxes.filter((box) => box.className === className).length;
}

function changeTitle(change: DemoChange): string {
  const moved = Math.abs(change.after - change.before);
  if (change.change === "added") {
    return change.before === 0 ? "Put down" : `${moved} more put down`;
  }
  if (change.after === 0) return "Taken away";
  return moved === 1 ? "One taken away" : `${moved} taken away`;
}

function relationText(change: DemoChange, photoIndex: number): string {
  if (change.fromIndex === photoIndex) return " Just after this photo.";
  if (change.fromIndex > photoIndex) return " After this photo.";
  return "";
}

export function objectHistory(
  className: string,
  photos: DemoPhoto[],
  changes: DemoChange[],
  photoIndex: number,
): ObjectHistory {
  if (photoIndex < 0 || photoIndex >= photos.length) {
    throw new RangeError(
      `photo ${photoIndex} is outside the ${photos.length} demo photos`,
    );
  }
  const own = changes
    .filter((change) => change.className === className)
    .sort((a, b) => a.toIndex - b.toIndex);
  const counts = photos.map(
    (_, i) => countsAt(photos, changes, i).get(className) ?? 0,
  );
  const boxes = photos.map((photo) => boxCount(photo, className));
  const timeOf = (i: number) => photos[i]?.time ?? "";
  const first = photos[0];
  const lastIndex = photos.length - 1;

  const entries: HistoryEntry[] = [];
  const startCount = counts[0] ?? 0;
  if (first && startCount > 0) {
    entries.push({
      key: "start",
      time: first.time,
      mark: "seen",
      title: "Already there",
      detail:
        startCount === 1
          ? `in the first photo, ${first.time}.`
          : `in the first photo, ${first.time}: ${startCount} of them.`,
      relation: "before",
    });
  }
  for (const change of own) {
    const from = timeOf(change.fromIndex);
    const to = timeOf(change.toIndex);
    entries.push({
      key: `${change.change}-${change.toIndex}`,
      time: intervalFigure(from, to),
      mark: "between",
      title: changeTitle(change),
      detail: `${betweenText(from, to)}. ${change.before} → ${change.after}.${relationText(change, photoIndex)}`,
      relation: change.toIndex <= photoIndex ? "before" : "after",
    });
  }
  const endCount = counts[lastIndex] ?? 0;
  if (endCount > 0) {
    entries.push({
      key: "end",
      time: timeOf(lastIndex),
      mark: "seen",
      title: "Still there",
      detail: `in the last photo, ${timeOf(lastIndex)}.`,
      relation: lastIndex === photoIndex ? "before" : "after",
    });
  }

  // The current run of presence began at the latest put-down from zero by the
  // staged photo; with none, the class was already there in the first photo.
  const arrival = own
    .filter(
      (c) => c.change === "added" && c.before === 0 && c.toIndex <= photoIndex,
    )
    .at(-1);
  const since = arrival
    ? betweenText(timeOf(arrival.fromIndex), timeOf(arrival.toIndex))
    : startCount > 0
      ? `the first photo, ${timeOf(0)}`
      : "not on the counter";

  return {
    className,
    counts,
    boxes,
    photosSeen: boxes.filter((n) => n > 0).length,
    slips: boxes.filter((n, i) => n < (counts[i] ?? 0)).length,
    since,
    entries,
    story: storySentence(own, photos, photoIndex),
  };
}

function storySentence(
  own: DemoChange[],
  photos: DemoPhoto[],
  photoIndex: number,
): string {
  if (own.length === 0) return "No changes all morning.";
  return own
    .map((change) => {
      const between = betweenText(
        photos[change.fromIndex]?.time ?? "",
        photos[change.toIndex]?.time ?? "",
      );
      const when =
        change.fromIndex === photoIndex
          ? `${between}, just after this photo`
          : change.fromIndex > photoIndex
            ? `${between}, after this photo`
            : between;
      if (change.change === "removed" && change.after > 0) {
        const moved = change.before - change.after;
        const left = moved === 1 ? "one was" : `${moved} were`;
        return `There were ${change.before} until ${left} taken away ${when}.`;
      }
      return `${changeTitle(change)} ${when}.`;
    })
    .join(" ");
}
