import assert from "node:assert/strict";
import { test } from "node:test";
import { changeOverlay, changesAtPhoto, iou } from "../lib/change-overlay";
import type { CountChange, SnapshotObject } from "../lib/schemas";

const IMAGE = { width: 1600, height: 1200 };
const A = {
  photo_id: "s/a.jpg",
  session_id: "s",
  captured_at: "2026-12-01T09:00:00-05:00",
};
const B = {
  photo_id: "s/b.jpg",
  session_id: "s",
  captured_at: "2026-12-01T09:06:00-05:00",
};

function box(
  className: string,
  [left, top, right, bottom]: [number, number, number, number],
): SnapshotObject {
  return {
    label: className,
    class_name: className,
    confidence: 0.9,
    box: { left, top, right, bottom },
    region: "middle",
    nearest: [],
  };
}

function change(
  className: string,
  kind: CountChange["change"],
  before: number,
  after: number,
): CountChange {
  return {
    session_id: "s",
    class_name: className,
    change: kind,
    count_before: before,
    count_after: after,
    happened_after: A,
    happened_by: B,
  };
}

const CUP_LEFT = box("cup", [0.1, 0.2, 0.2, 0.4]);
const CUP_RIGHT = box("cup", [0.6, 0.2, 0.7, 0.4]);

test("overlap of boxes", () => {
  assert.equal(iou(CUP_LEFT.box, CUP_RIGHT.box), 0);
  assert.equal(iou(CUP_LEFT.box, CUP_LEFT.box), 1);
});

test("only changes confirmed by this photo, never the starting state", () => {
  const changes = [
    change("cup", "added", 1, 2),
    { ...change("plate", "present_at_first_photo", 0, 1), happened_by: B },
    { ...change("spoon", "added", 0, 1), happened_by: A },
  ];
  assert.deepEqual(
    changesAtPhoto(changes, B.photo_id).map((c) => c.class_name),
    ["cup"],
  );
});

test("a class that was absent: every box of it here is the new one", () => {
  const plan = changeOverlay(
    [change("spoon", "added", 0, 1)],
    B.photo_id,
    [box("spoon", [0.4, 0.5, 0.6, 0.55]), CUP_LEFT],
    null,
    IMAGE,
  );
  assert.equal(plan.marks.length, 1);
  assert.equal(plan.marks[0].kind, "put");
  assert.equal(plan.marks[0].basis, "every-one");
  assert.equal(plan.marks[0].orientation, "across");
});

test("a second cup is placed by the cup with no cup at its spot before", () => {
  const plan = changeOverlay(
    [change("cup", "added", 1, 2)],
    B.photo_id,
    [CUP_LEFT, CUP_RIGHT],
    [box("cup", [0.11, 0.2, 0.21, 0.4])],
    IMAGE,
  );
  assert.deepEqual(
    plan.marks.map((m) => m.box),
    [CUP_RIGHT.box],
  );
  assert.equal(plan.marks[0].basis, "position");
});

test("a cup taken away is drawn where it stood in the photo before", () => {
  const plan = changeOverlay(
    [change("cup", "removed", 2, 1)],
    B.photo_id,
    [CUP_LEFT],
    [CUP_LEFT, CUP_RIGHT],
    IMAGE,
  );
  assert.deepEqual(
    plan.marks.map((m) => [m.kind, m.box]),
    [["took", CUP_RIGHT.box]],
  );
});

test("without the photo before, a removal cannot be drawn", () => {
  const plan = changeOverlay(
    [change("cup", "removed", 1, 0)],
    B.photo_id,
    [],
    null,
    IMAGE,
  );
  assert.deepEqual(plan.marks, []);
  assert.deepEqual(plan.unplaced, [
    { className: "cup", kind: "took", count: 1 },
  ]);
});

test("when the boxes do not say which, nothing is drawn", () => {
  // Both cups moved: neither matches, but only one was added.
  const plan = changeOverlay(
    [change("cup", "added", 1, 2)],
    B.photo_id,
    [CUP_LEFT, CUP_RIGHT],
    [box("cup", [0.35, 0.6, 0.45, 0.8])],
    IMAGE,
  );
  assert.deepEqual(plan.marks, []);
  assert.equal(plan.unplaced.length, 1);
});

test("a missed detection is not guessed at", () => {
  // The count went from 0 to 1, but the detector drew no spoon here.
  const plan = changeOverlay(
    [change("spoon", "added", 0, 1)],
    B.photo_id,
    [CUP_LEFT],
    [CUP_LEFT],
    IMAGE,
  );
  assert.deepEqual(plan.marks, []);
});
