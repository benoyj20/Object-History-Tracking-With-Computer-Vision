import assert from "node:assert/strict";
import test from "node:test";
import { pickups, pickupSpots } from "../lib/pickups";
import type { CountChange, SnapshotObject } from "../lib/schemas";
import type { SessionBoxes } from "../lib/session-boxes";

/*
 * Pairs of "taken away" and "put down", as on a counter filmed from a fixed
 * stand. Synthetic: photos p0..p5 a minute apart from 9:00 am at UTC−5.
 */

const SESSION = "video-2026-12-01-090000";

function photo(index: number) {
  return {
    photo_id: `${SESSION}/p${index}.jpg`,
    session_id: SESSION,
    captured_at: `2026-12-01T09:0${index}:00-05:00`,
  };
}

function change(
  className: string,
  kind: "added" | "removed",
  before: number,
  after: number,
  at: number,
): CountChange {
  return {
    session_id: SESSION,
    class_name: className,
    change: kind,
    count_before: before,
    count_after: after,
    happened_after: photo(at - 1),
    happened_by: photo(at),
  };
}

function object(className: string, left: number, top: number): SnapshotObject {
  return {
    label: `${className} 1`,
    class_name: className,
    confidence: 0.9,
    box: { left, top, right: left + 0.1, bottom: top + 0.1 },
    region: "middle centre",
    nearest: [],
  };
}

/** Each photo's objects; `aligned` false leaves a photo without reference boxes. */
function sessionBoxes(
  photos: SnapshotObject[][],
  aligned: boolean[] = photos.map(() => true),
): SessionBoxes {
  return {
    session_id: SESSION,
    aligned: true,
    reference_photo: photo(0),
    alignment: null,
    photos: photos.map((objects, index) => ({
      photo: photo(index),
      photo_index: index,
      width_px: 1000,
      height_px: 1000,
      objects,
      aligned: aligned[index],
      alignment_inliers: aligned[index] ? 5 : null,
      reference_boxes: aligned[index] ? objects.map((o) => o.box) : null,
    })),
  };
}

test("a taking away is paired with the next putting down of its class", () => {
  const lifted = change("glass", "removed", 1, 0, 2);
  const setDown = change("glass", "added", 0, 1, 4);
  const other = change("cup", "added", 1, 2, 3);
  assert.deepEqual(pickups([setDown, other, lifted]), [
    { className: "glass", lifted, setDown },
  ]);
});

test("something never put back is not a pickup", () => {
  assert.deepEqual(pickups([change("knife", "removed", 1, 0, 2)]), []);
});

test("a putting down with nothing taken away before it is not a pickup", () => {
  assert.deepEqual(pickups([change("spoon", "added", 0, 1, 2)]), []);
});

test("two cups taken at once pair with two later puttings down, oldest first", () => {
  const lifted = change("cup", "removed", 2, 0, 1);
  const first = change("cup", "added", 0, 1, 3);
  const second = change("cup", "added", 1, 2, 5);
  assert.deepEqual(
    pickups([lifted, first, second]).map((p) => p.setDown),
    [first, second],
  );
});

test("a glass put back where it stood is at the same spot", () => {
  const pair = {
    className: "glass",
    lifted: change("glass", "removed", 1, 0, 2),
    setDown: change("glass", "added", 0, 1, 4),
  };
  const glass = object("glass", 0.2, 0.2);
  const boxes = sessionBoxes([[glass], [glass], [], [], [glass]]);
  const spots = pickupSpots(pair, boxes);
  assert.equal(spots.from?.photoId, photo(1).photo_id);
  assert.equal(spots.to?.photoId, photo(4).photo_id);
  assert.equal(spots.sameSpot, true);
});

test("a glass put down across the counter is somewhere else", () => {
  const pair = {
    className: "glass",
    lifted: change("glass", "removed", 1, 0, 2),
    setDown: change("glass", "added", 0, 1, 4),
  };
  const boxes = sessionBoxes([
    [object("glass", 0.2, 0.2)],
    [object("glass", 0.2, 0.2)],
    [],
    [],
    [object("glass", 0.7, 0.6)],
  ]);
  assert.equal(pickupSpots(pair, boxes).sameSpot, false);
});

test("without alignment the page does not say whether it came back", () => {
  const pair = {
    className: "glass",
    lifted: change("glass", "removed", 1, 0, 2),
    setDown: change("glass", "added", 0, 1, 4),
  };
  const glass = object("glass", 0.2, 0.2);
  const boxes = sessionBoxes(
    [[glass], [glass], [], [], [glass]],
    [true, true, true, true, false],
  );
  const spots = pickupSpots(pair, boxes);
  assert.ok(spots.to);
  assert.equal(spots.to.reference, null);
  assert.equal(spots.sameSpot, null);
});

test("when the boxes do not say which cup left, no spot is given", () => {
  // Two cups, both moved a little: neither still overlaps its old box, so
  // the boxes cannot settle which one was taken away.
  const pair = {
    className: "cup",
    lifted: change("cup", "removed", 2, 1, 2),
    setDown: change("cup", "added", 1, 2, 4),
  };
  const boxes = sessionBoxes([
    [object("cup", 0.1, 0.1), object("cup", 0.5, 0.5)],
    [object("cup", 0.1, 0.1), object("cup", 0.5, 0.5)],
    [object("cup", 0.3, 0.3)],
    [object("cup", 0.3, 0.3)],
    [object("cup", 0.3, 0.3), object("cup", 0.8, 0.1)],
  ]);
  const spots = pickupSpots(pair, boxes);
  assert.equal(spots.from, null);
  assert.equal(spots.sameSpot, null);
});

test("pairs are listed in the order things were taken away", () => {
  // The knife goes first but comes back last.
  const pairs = pickups([
    change("knife", "removed", 1, 0, 1),
    change("spoon", "removed", 1, 0, 2),
    change("spoon", "added", 0, 1, 3),
    change("knife", "added", 0, 1, 5),
  ]);
  assert.deepEqual(
    pairs.map((pair) => pair.className),
    ["knife", "spoon"],
  );
});
