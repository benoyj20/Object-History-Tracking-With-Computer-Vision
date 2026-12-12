import { joinAnd } from "./format";
import type { SnapshotObject } from "./schemas";

type Nearest = SnapshotObject["nearest"][number];

/**
 * Overlapping boxes named before the rest are only counted. Most boxes on a
 * crowded counter overlap several others (on 2026-12-12, 88% of the boxes in
 * the history overlapped at least one, up to 6), and a list of six names
 * says little more than two and a count.
 */
export const OVERLAPS_NAMED = 2;

/**
 * Where a box lies against the box nearest it in the same photo, in words its
 * edges prove: "right of plate 1" only when the whole box lies right of the
 * plate's whole box (an object is inside its box, so the objects are too).
 * Up and down say "in the photo", since higher in the photo is usually
 * farther from the camera, not on top. Overlapping boxes get no side: the
 * objects may or may not touch. Nothing is called near or close: a box can
 * hold empty margin, so a small gap between boxes does not show it. Null for
 * a photo's only box.
 */
export function besideText(nearest: readonly Nearest[]): string | null {
  if (nearest.length === 0) return null;
  const groups = new Map<string, { vertical: boolean; labels: string[] }>();
  const overlapping: string[] = [];
  for (const n of nearest) {
    if (n.horizontal === null && n.vertical === null) {
      overlapping.push(`${n.label}’s`);
      continue;
    }
    const words =
      n.vertical === null
        ? `${n.horizontal} of`
        : n.horizontal === null
          ? n.vertical
          : `${n.vertical} and ${n.horizontal} of`;
    const group = groups.get(words) ?? {
      vertical: n.vertical !== null,
      labels: [],
    };
    group.labels.push(n.label);
    groups.set(words, group);
  }
  const parts = [...groups].map(
    ([words, { vertical, labels }]) =>
      `${words} ${joinAnd(labels)}${vertical ? " in the photo" : ""}`,
  );
  if (overlapping.length > 0) {
    const named = overlapping.slice(0, OVERLAPS_NAMED);
    const more = overlapping.length - named.length;
    parts.push(
      `its box overlaps ${joinAnd(more > 0 ? [...named, `${more} more`] : named)}`,
    );
  }
  return parts.join("; ");
}

/**
 * `besideText` only when every nearest box lies to a side, for a caption that
 * has room for a side but not for a list of overlapping boxes.
 */
export function sideOnlyText(nearest: readonly Nearest[]): string | null {
  return nearest.every((n) => n.horizontal !== null || n.vertical !== null)
    ? besideText(nearest)
    : null;
}
