import assert from "node:assert/strict";
import { test } from "node:test";
import type { CountChange, PhotoRef, SnapshotObject } from "../lib/schemas";
import {
  buildReplay,
  endCaption,
  goneAt,
  goneScene,
  goneTag,
  goneText,
  orderedChanges,
  photoScene,
  photosFor,
  placeChange,
  REPLAY,
  replayLengthMs,
  replayMoment,
  replayPhotoIds,
  replayScene,
  replayStepScene,
  startMs,
  stepCaption,
} from "../lib/stage-history";

// Synthetic fixtures: a four-photo session, six minutes apart.
const IMAGE = { width: 1600, height: 1200 };
/** lib/format.ts keeps times and days together with no-break spaces. */
const plain = (text: string) => text.replace(/ /g, " ");
const PHOTOS: PhotoRef[] = [0, 6, 12, 18].map((minute, i) => ({
  photo_id: `s/${i + 1}.jpg`,
  session_id: "s",
  captured_at: `2026-12-01T09:${String(minute).padStart(2, "0")}:00-05:00`,
}));

function box(
  className: string,
  [left, top, right, bottom]: [number, number, number, number],
  confidence = 0.9,
): SnapshotObject {
  return {
    label: className,
    class_name: className,
    confidence,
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
  byIndex: number,
): CountChange {
  return {
    session_id: "s",
    class_name: className,
    change: kind,
    count_before: before,
    count_after: after,
    happened_after:
      kind === "present_at_first_photo" ? null : PHOTOS[byIndex - 1],
    happened_by: PHOTOS[byIndex],
  };
}

const CUP_A = box("cup", [0.1, 0.2, 0.2, 0.4]);
const CUP_B = box("cup", [0.6, 0.2, 0.7, 0.4]);
const KNIFE = box("knife", [0.4, 0.5, 0.45, 0.9]);
const SPOON = box("spoon", [0.8, 0.5, 0.85, 0.85]);

const START = [
  change("cup", "present_at_first_photo", 0, 2, 0),
  change("knife", "present_at_first_photo", 0, 1, 0),
];
const CUP_TAKEN = change("cup", "removed", 2, 1, 1);
const SPOON_PUT = change("spoon", "added", 0, 1, 2);
const KNIFE_TAKEN = change("knife", "removed", 1, 0, 3);
const CHANGES = [...START, KNIFE_TAKEN, SPOON_PUT, CUP_TAKEN];

// Each photo's detections as the replay and the gone layer would load them.
const LOADED = new Map<string, SnapshotObject[] | null>([
  ["s/1.jpg", [CUP_A, CUP_B, KNIFE]],
  ["s/2.jpg", [CUP_A, KNIFE]],
  ["s/3.jpg", [CUP_A, KNIFE, SPOON]],
  ["s/4.jpg", [CUP_A, SPOON]],
]);

test("changes are ordered by photo, without the starting counts", () => {
  const ordered = orderedChanges(CHANGES, PHOTOS);
  assert.deepEqual(
    ordered.map((o) => [o.change.class_name, o.afterIndex, o.byIndex]),
    [
      ["cup", 0, 1],
      ["spoon", 1, 2],
      ["knife", 2, 3],
    ],
  );
});

test("a removal shows from the photo that confirmed it, not before", () => {
  assert.deepEqual(goneAt(CHANGES, PHOTOS, 0), []);
  assert.deepEqual(
    goneAt(CHANGES, PHOTOS, 1).map((g) => g.change),
    [CUP_TAKEN],
  );
  assert.deepEqual(
    goneAt(CHANGES, PHOTOS, 3).map((g) => g.change),
    [CUP_TAKEN, KNIFE_TAKEN],
  );
  // A put down is never shown as gone.
  assert.ok(
    goneAt(CHANGES, PHOTOS, 3).every((g) => g.change.change === "removed"),
  );
});

test("a class whose count has since come back clears its removal", () => {
  const back = change("cup", "added", 1, 2, 3);
  const changes = [...START, CUP_TAKEN, back];
  assert.equal(goneAt(changes, PHOTOS, 2).length, 1, "still gone at photo 3");
  assert.deepEqual(goneAt(changes, PHOTOS, 3), [], "count back at photo 4");
  // Coming back only part way does not clear a two-cup removal.
  const twoTaken = change("cup", "removed", 2, 0, 1);
  const oneBack = change("cup", "added", 0, 1, 2);
  assert.equal(goneAt([twoTaken, oneBack], PHOTOS, 3).length, 1);
  // A later removal after a return is shown; the earlier one is cleared.
  const again = change("cup", "removed", 2, 1, 3);
  const cycle = [CUP_TAKEN, change("cup", "added", 1, 2, 2), again];
  assert.deepEqual(
    goneAt(cycle, PHOTOS, 3).map((g) => g.change),
    [again],
  );
});

test("the photos a gone list needs are each change's two", () => {
  const gone = goneAt(CHANGES, PHOTOS, 3);
  assert.deepEqual(photosFor(gone).sort(), [
    "s/1.jpg",
    "s/2.jpg",
    "s/3.jpg",
    "s/4.jpg",
  ]);
  assert.deepEqual(replayPhotoIds(CHANGES, PHOTOS).sort(), [
    "s/1.jpg",
    "s/2.jpg",
    "s/3.jpg",
    "s/4.jpg",
  ]);
  assert.deepEqual(replayPhotoIds(START, PHOTOS), ["s/1.jpg"]);
});

test("a taken-away object is placed where it was last seen, by the overlay's rule", () => {
  const cup = placeChange(CUP_TAKEN, LOADED, IMAGE);
  assert.deepEqual(cup, { objects: [CUP_B], reason: null });
  const knife = placeChange(KNIFE_TAKEN, LOADED, IMAGE);
  assert.deepEqual(knife.objects, [KNIFE], "to zero: every one left");
  const spoon = placeChange(SPOON_PUT, LOADED, IMAGE);
  assert.deepEqual(spoon.objects, [SPOON]);
});

test("a removal the boxes cannot settle, or whose photo failed, is not placed", () => {
  // Both cups moved: no box is unmatched, so which left is not known.
  const moved = new Map(LOADED);
  moved.set("s/2.jpg", [box("cup", [0.3, 0.2, 0.4, 0.4]), KNIFE]);
  assert.deepEqual(placeChange(CUP_TAKEN, moved, IMAGE), {
    objects: [],
    reason: "ambiguous",
  });
  const failed = new Map(LOADED);
  failed.set("s/1.jpg", null);
  assert.deepEqual(placeChange(CUP_TAKEN, failed, IMAGE), {
    objects: [],
    reason: "missing",
  });
  const absent = new Map(LOADED);
  absent.delete("s/2.jpg");
  assert.equal(placeChange(CUP_TAKEN, absent, IMAGE).reason, "missing");
});

test("labels give the interval, and the list adds the day and zone", () => {
  assert.equal(
    plain(goneTag(KNIFE_TAKEN)),
    "knife · gone between 9:12 and 9:18 am",
  );
  assert.equal(
    plain(goneText(KNIFE_TAKEN)),
    "knife, gone between 9:12 and 9:18 am, Dec 1 (UTC−5)",
  );
  const two = change("cup", "removed", 2, 0, 1);
  assert.equal(plain(goneTag(two)), "2 cups · gone between 9:00 and 9:06 am");
});

test("the replay starts from the first photo and applies each change", () => {
  const plan = buildReplay(CHANGES, PHOTOS, LOADED, IMAGE);
  assert.ok(plan);
  assert.equal(plan.start, PHOTOS[0]);
  assert.deepEqual(
    plan.startItems.map((i) => i.object),
    [CUP_A, CUP_B, KNIFE],
  );
  assert.equal(plan.steps.length, 3);
  const [cup, spoon, knife] = plan.steps;
  assert.equal(cup.kind, "took");
  assert.deepEqual(
    cup.lifted.map((i) => i.key),
    ["start-1"],
    "the matching cup lifts out",
  );
  assert.deepEqual(
    cup.standing.map((i) => i.key),
    ["start-0", "start-2"],
  );
  assert.equal(spoon.kind, "put");
  assert.deepEqual(
    spoon.arrived.map((i) => i.object),
    [SPOON],
  );
  assert.deepEqual(
    knife.standing.map((i) => i.object),
    [CUP_A, SPOON],
  );
});

test("a change the replay cannot place leaves the counter as it was", () => {
  const moved = new Map(LOADED);
  moved.set("s/2.jpg", [box("cup", [0.3, 0.2, 0.4, 0.4]), KNIFE]);
  const plan = buildReplay(CHANGES, PHOTOS, moved, IMAGE);
  assert.ok(plan);
  assert.equal(plan.steps[0].reason, "ambiguous");
  assert.deepEqual(plan.steps[0].lifted, []);
  assert.deepEqual(plan.steps[0].standing, plan.startItems);
  assert.match(
    plain(stepCaption(plan, 1)),
    /do not say which cup, so it is not drawn/,
  );
  const noFirst = new Map(LOADED);
  noFirst.set("s/1.jpg", null);
  assert.equal(buildReplay(CHANGES, PHOTOS, noFirst, IMAGE), null);
});

test("replay captions give the class, the change and its interval", () => {
  const plan = buildReplay(CHANGES, PHOTOS, LOADED, IMAGE);
  assert.ok(plan);
  assert.equal(
    plain(stepCaption(plan, 0)),
    "Start: the first photo's detections, 9:00 am, Dec 1 (UTC−5).",
  );
  assert.equal(
    plain(stepCaption(plan, 2)),
    "Change 2 of 3: spoon put down between 9:06 and 9:12 am, Dec 1 (UTC−5).",
  );
  assert.equal(
    plain(stepCaption(plan, 3)),
    "Change 3 of 3: knife taken away between 9:12 and 9:18 am, Dec 1 (UTC−5).",
  );
  assert.match(plain(endCaption(plan)), /by 9:18 am/);
});

test("the replay clock plays each step once and ends", () => {
  const plan = buildReplay(CHANGES, PHOTOS, LOADED, IMAGE);
  assert.ok(plan);
  assert.deepEqual(replayMoment(plan, 0), {
    step: 0,
    progress: 1,
    done: false,
  });
  const first = startMs(plan);
  assert.equal(replayMoment(plan, first).step, 1);
  assert.equal(replayMoment(plan, first).progress, 0);
  assert.equal(replayMoment(plan, first + REPLAY.changeMs).progress, 1);
  assert.equal(
    replayMoment(plan, first + REPLAY.changeMs + REPLAY.holdMs).step,
    2,
  );
  const end = replayLengthMs(plan);
  assert.equal(replayMoment(plan, end - 1).done, false);
  assert.deepEqual(replayMoment(plan, end), {
    step: 3,
    progress: 1,
    done: true,
  });
  assert.equal(replayMoment(plan, end * 10).step, 3, "no loop");
});

test("scenes: arrivals, gone holograms and replay steps", () => {
  const plan = buildReplay(CHANGES, PHOTOS, LOADED, IMAGE);
  assert.ok(plan);
  // The photo's detections arrive, numbered; an uncertain one stays a hologram.
  const ghost = box("cup", [0.1, 0.2, 0.2, 0.4], 0.3);
  const still = photoScene([CUP_A, ghost], Infinity);
  assert.deepEqual(
    still.map((a) => [a.number, a.solid]),
    [
      [1, 1],
      [2, 0],
    ],
  );
  assert.deepEqual(photoScene([CUP_A], -1), []);
  // Gone holograms are amber, labelled once per change, and open their photo.
  const gone = goneScene(
    [{ id: "k", change: KNIFE_TAKEN, objects: [KNIFE] }],
    1,
  );
  assert.equal(gone[0].amber, 1);
  assert.equal(gone[0].tag, goneTag(KNIFE_TAKEN));
  assert.deepEqual(gone[0].target, { kind: "gone", id: "k" });
  // A held step: the spoon ringed; the knife step's knife amber where it was.
  const spoonStep = replayStepScene(plan, 2);
  assert.ok(spoonStep.find((a) => a.object === SPOON)?.ring);
  const knifeStep = replayStepScene(plan, 3);
  const knife = knifeStep.find((a) => a.object === KNIFE);
  assert.equal(knife?.amber, 1);
  // Playing: mid-change the cup is lifting; after it, the cup is gone.
  const mid = replayScene(plan, startMs(plan) + REPLAY.changeMs / 2);
  const lifting = mid.find((a) => a.key === "start-1");
  assert.ok(lifting && lifting.liftM > 0 && lifting.amber === 1);
  const after = replayScene(plan, startMs(plan) + REPLAY.changeMs + 10);
  assert.equal(
    after.find((a) => a.key === "start-1"),
    undefined,
  );
  // At the end it rests on the final state.
  const end = replayScene(plan, replayLengthMs(plan) + 1000);
  assert.deepEqual(end, replayStepScene(plan, 3));
});
