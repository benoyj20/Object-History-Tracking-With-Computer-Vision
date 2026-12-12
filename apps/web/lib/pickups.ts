import { changeOverlay, iou, MATCH_IOU } from "./change-overlay";
import type { CountChange, SnapshotObject } from "./schemas";
import type { ReferenceBox, SessionBoxes } from "./session-boxes";

/*
 * "Lifted, then set down": a confirmed "taken away" of a class followed later
 * by a confirmed "put down" of the same class. On a counter filmed from a
 * fixed stand, picking something up and putting it down elsewhere is
 * recorded this way, not as a move, because the object leaves the view in
 * between.
 *
 * This only pairs two events the history recorded; it is not a new event.
 * The history has no identities, so a pair says "a glass was taken away,
 * and later a glass was put down", never that it was the same glass. Each
 * taking away is paired with the next putting down of its class, item by
 * item, oldest first; one never put back stays unpaired and is not listed.
 *
 * Where each end stood comes from the session's boxes: the box that left
 * (in the photo before it was taken away) and the box that arrived (in the
 * photo it was first seen in), picked out as the change holograms pick them
 * (lib/change-overlay.ts). Whether it came back to the same spot is judged
 * only in the first photo's frame, from the service's camera alignment; when
 * either photo is not aligned, or the boxes do not say which item it was, the
 * page does not say.
 */

export interface Pickup {
  className: string;
  /** The confirmed "taken away" (removed) change. */
  lifted: CountChange;
  /** The confirmed "put down" (added) change after it. */
  setDown: CountChange;
}

/**
 * Each class's removals paired, item by item, with its next additions,
 * in the order they were taken away.
 */
export function pickups(changes: readonly CountChange[]): Pickup[] {
  const open = new Map<string, { change: CountChange; left: number }[]>();
  const paired: Pickup[] = [];
  const ordered = [...changes].sort(
    (a, b) =>
      Date.parse(a.happened_by.captured_at) -
      Date.parse(b.happened_by.captured_at),
  );
  for (const change of ordered) {
    if (change.change === "removed") {
      const queue = open.get(change.class_name) ?? [];
      queue.push({
        change,
        left: change.count_before - change.count_after,
      });
      open.set(change.class_name, queue);
    } else if (change.change === "added") {
      const queue = open.get(change.class_name) ?? [];
      let items = change.count_after - change.count_before;
      while (items > 0 && queue.length > 0) {
        const slot = queue[0];
        const last = paired.at(-1);
        // One pair per (taken away, put down), however many items it moved.
        if (!(last && last.lifted === slot.change && last.setDown === change))
          paired.push({
            className: change.class_name,
            lifted: slot.change,
            setDown: change,
          });
        slot.left -= 1;
        items -= 1;
        if (slot.left === 0) queue.shift();
      }
    }
  }
  // In the order things were taken away, as the list's time column reads
  // (it starts at the taking away); ties by when one was put down.
  const at = (change: CountChange) =>
    Date.parse(change.happened_by.captured_at);
  return paired.sort(
    (a, b) => at(a.lifted) - at(b.lifted) || at(a.setDown) - at(b.setDown),
  );
}

export interface PickupEnd {
  photoId: string;
  /** In that photo, as fractions of its width and height. */
  box: SnapshotObject["box"];
  /** The same box in the session's first photo's frame; null when not aligned. */
  reference: ReferenceBox | null;
}

export interface PickupSpots {
  /** Where the item taken away had stood, in the photo before it left. */
  from: PickupEnd | null;
  /** Where the item put down stands, in the photo it was first seen in. */
  to: PickupEnd | null;
  /** Null when the history cannot tell. */
  sameSpot: boolean | null;
}

/** Where a pickup's two ends stood, from the session's boxes. */
export function pickupSpots(pickup: Pickup, boxes: SessionBoxes): PickupSpots {
  const from = end(pickup.lifted, "took", boxes);
  const to = end(pickup.setDown, "put", boxes);
  const sameSpot =
    from?.reference && to?.reference
      ? iou(from.reference, to.reference) >= MATCH_IOU
      : null;
  return { from, to, sameSpot };
}

function end(
  change: CountChange,
  kind: "put" | "took",
  boxes: SessionBoxes,
): PickupEnd | null {
  const photoOf = (id: string | undefined) =>
    id === undefined
      ? undefined
      : boxes.photos.find((p) => p.photo.photo_id === id);
  const here = photoOf(change.happened_by.photo_id);
  const before = photoOf(change.happened_after?.photo_id);
  if (!here || !before) return null;
  const plan = changeOverlay(
    [change],
    here.photo.photo_id,
    here.objects,
    before.objects,
    { width: here.width_px, height: here.height_px },
  );
  // One item, settled by the boxes; otherwise which one it was is unknown.
  if (plan.marks.length !== 1) return null;
  const [mark] = plan.marks;
  const photo = kind === "put" ? here : before;
  const index = photo.objects.findIndex(
    (o) =>
      o.class_name === mark.className &&
      o.box.left === mark.box.left &&
      o.box.top === mark.box.top &&
      o.box.right === mark.box.right &&
      o.box.bottom === mark.box.bottom,
  );
  if (index < 0) return null;
  return {
    photoId: photo.photo.photo_id,
    box: mark.box,
    reference: photo.reference_boxes?.[index] ?? null,
  };
}
