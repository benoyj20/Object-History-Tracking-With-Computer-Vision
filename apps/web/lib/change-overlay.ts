import { liesAcross } from "./reconstruction";
import type { CountChange, SnapshotObject } from "./schemas";

/*
 * The hologram drawn over a photo where a confirmed change happened: cyan over
 * what was put down, amber where something taken away had stood. It is drawn
 * on the change's "happened by" photo, the first that shows the new count.
 *
 * The history counts objects; it does not say which cup left. So a mark is
 * drawn only when the boxes settle it:
 *
 * - every one of them changed: a count from 0 (all of this photo's boxes of
 *   the class are new) or to 0 (all of the photo before's left), with as many
 *   boxes as the change counts; or
 * - by position: exactly as many boxes as the change counts have no box of the
 *   same class at about the same place (MATCH_IOU) in the other photo.
 *
 * Otherwise the change is listed as not placed, and nothing is drawn.
 */

/** Boxes of one class overlapping this much in two photos are the same spot. */
export const MATCH_IOU = 0.3;

type Box = SnapshotObject["box"];

export interface OverlayMark {
  className: string;
  kind: "put" | "took";
  /** In this photo's frame: for "took", where it stood in the photo before. */
  box: Box;
  orientation: "along" | "across";
  basis: "every-one" | "position";
}

export interface OverlayPlan {
  marks: OverlayMark[];
  /** Confirmed here, but the boxes do not say which object it was. */
  unplaced: { className: string; kind: "put" | "took"; count: number }[];
}

export function iou(a: Box, b: Box): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  const area = (box: Box) => (box.right - box.left) * (box.bottom - box.top);
  return inter / (area(a) + area(b) - inter);
}

/** Changes the history confirmed with this photo as their "happened by". */
export function changesAtPhoto(
  changes: CountChange[],
  photoId: string,
): CountChange[] {
  return changes.filter(
    (c) =>
      c.change !== "present_at_first_photo" &&
      c.happened_by.photo_id === photoId,
  );
}

export function changeOverlay(
  changes: CountChange[],
  photoId: string,
  here: SnapshotObject[],
  before: SnapshotObject[] | null,
  image: { width: number; height: number },
): OverlayPlan {
  const plan: OverlayPlan = { marks: [], unplaced: [] };
  for (const change of changesAtPhoto(changes, photoId)) {
    const kind = change.change === "added" ? "put" : "took";
    const count = Math.abs(change.count_after - change.count_before);
    const ofClass = (list: SnapshotObject[]) =>
      list.filter((o) => o.class_name === change.class_name);
    // Put down: look among this photo's boxes. Taken away: among the photo before's.
    const pool =
      kind === "put" ? ofClass(here) : before ? ofClass(before) : null;
    const other =
      kind === "put" ? (before ? ofClass(before) : null) : ofClass(here);
    const everyOne =
      kind === "put" ? change.count_before === 0 : change.count_after === 0;

    let chosen: SnapshotObject[] | null = null;
    let basis: OverlayMark["basis"] = "every-one";
    if (pool && everyOne && pool.length === count) {
      chosen = pool;
    } else if (pool && other) {
      const unmatched = pool.filter(
        (p) => !other.some((o) => iou(p.box, o.box) >= MATCH_IOU),
      );
      if (unmatched.length === count) {
        chosen = unmatched;
        basis = "position";
      }
    }
    if (!chosen || count === 0) {
      plan.unplaced.push({ className: change.class_name, kind, count });
      continue;
    }
    for (const object of chosen) {
      plan.marks.push({
        className: change.class_name,
        kind,
        box: object.box,
        orientation: liesAcross(object, image) ? "across" : "along",
        basis,
      });
    }
  }
  return plan;
}
