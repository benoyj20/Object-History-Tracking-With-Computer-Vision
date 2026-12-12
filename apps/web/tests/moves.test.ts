import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { SnapshotObject } from "../lib/schemas";
import {
  boxMoveNotes,
  moveIndexes,
  movesBetween,
  isShiftWithinPlace,
  movePath,
  moveShare,
  moveSteps,
  mostMovesFirst,
  moveTrailsSchema,
  movesInto,
  movesPerClass,
  regionOf,
  sessionMovesSchema,
  standingPoint,
  layoutTags,
  moveCaption,
  tagPlacement,
  trailOnCounter,
  type Move,
} from "../lib/moves";

/*
 * Moves as the page reads them. The base is the recorded fixture: in the
 * demo's evening session the glass is moved from the back right to the front
 * left between photos 4 and 5 (indexes 3 and 4), with the camera still.
 */

function fixture(name: string): unknown {
  return JSON.parse(
    readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"),
  );
}

const recorded = sessionMovesSchema.parse(fixture("session-moves.json"));
const trails = moveTrailsSchema.parse(fixture("move-trails.json"));
const glass = recorded.moves[0];

function moved(
  className: string,
  beforeIndex: number,
  afterIndex: number,
  overrides: Partial<Move> = {},
): Move {
  const end = (index: number) => ({
    ...glass.before,
    photo: {
      ...glass.before.photo,
      photo_id: `2026-12-01-0900/${String(index + 1).padStart(6, "0")}.jpg`,
    },
    photo_index: index,
  });
  return {
    ...glass,
    class_name: className,
    before: end(beforeIndex),
    after: end(afterIndex),
    ...overrides,
  };
}

test("the recorded fixture is the demo's one glass move", () => {
  assert.equal(recorded.status, "recorded");
  assert.equal(recorded.moves.length, 1);
  assert.equal(glass.class_name, "glass");
  assert.equal(glass.before.photo_index, 3);
  assert.equal(glass.after.photo_index, 4);
});

test("moves not recorded cannot list any", () => {
  const notRecorded = {
    session_id: recorded.session_id,
    status: "not_recorded",
    tracker_run_id: null,
    min_move_distance: null,
    moves: [],
  };
  assert.equal(sessionMovesSchema.safeParse(notRecorded).success, true);
  assert.equal(
    sessionMovesSchema.safeParse({ ...notRecorded, moves: recorded.moves })
      .success,
    false,
  );
});

test("a trail is the move that arrived in its photo, lined up", () => {
  assert.equal(trails.photo.photo_id, glass.after.photo.photo_id);
  assert.deepEqual(trails.trails[0].move, glass);
  assert.equal(trails.trails[0].lined_up, "lined_up");
  assert.ok(trails.trails[0].from_box);
});

test("movesInto picks the moves that arrived in a photo", () => {
  assert.deepEqual(movesInto(recorded.moves, glass.after.photo.photo_id), [
    glass,
  ]);
  assert.deepEqual(movesInto(recorded.moves, glass.before.photo.photo_id), []);
});

test("moveIndexes lists each arrival photo once, in order", () => {
  const moves = [moved("cup", 6, 7), moved("glass", 1, 2), moved("fork", 6, 7)];
  assert.deepEqual(moveIndexes(moves), [2, 7]);
});

test("moveSteps groups moves that share their two photos", () => {
  const steps = moveSteps([
    moved("cup", 6, 7),
    moved("glass", 1, 2),
    moved("fork", 6, 7),
    moved("plate", 5, 7),
  ]);
  assert.deepEqual(
    steps.map((step) => [
      step.beforeIndex,
      step.afterIndex,
      step.moves.map((m) => m.class_name),
    ]),
    [
      [1, 2, ["glass"]],
      [5, 7, ["plate"]],
      [6, 7, ["cup", "fork"]],
    ],
  );
});

test("movesPerClass counts by class, most first", () => {
  assert.deepEqual(
    movesPerClass([
      moved("glass", 1, 2),
      moved("cup", 2, 3),
      moved("cup", 3, 4),
      moved("bowl", 4, 5),
    ]),
    [
      { className: "cup", count: 2 },
      { className: "bowl", count: 1 },
      { className: "glass", count: 1 },
    ],
  );
});

test("regions name the thirds of the photo", () => {
  assert.equal(
    regionOf({ left: 0.8, right: 0.9, top: 0.1, bottom: 0.2 }),
    "top right",
  );
  assert.equal(
    regionOf({ left: 0.4, right: 0.6, top: 0.4, bottom: 0.6 }),
    "middle centre",
  );
  assert.equal(
    regionOf({ left: 0, right: 0.1, top: 0.9, bottom: 1 }),
    "bottom left",
  );
});

test("the demo glass goes from the top right to the middle left", () => {
  assert.equal(movePath(glass), "top right → middle left");
  const sameRegion = moved("cup", 1, 2, {
    before: { ...glass.after },
    after: { ...glass.after },
    distance_long_sides: 0.1,
  });
  assert.equal(movePath(sameRegion), "shifted within the middle left");
  assert.equal(isShiftWithinPlace(sameRegion), true);
  assert.equal(isShiftWithinPlace(glass), false);
  // The middle square reads as the centre; the data keeps "middle centre".
  const centre = { left: 0.4, top: 0.4, right: 0.6, bottom: 0.6 };
  const inCentre = moved("cup", 1, 2, {
    before: { ...glass.after, position: centre },
    after: { ...glass.after, position: centre },
    distance_long_sides: 0.1,
  });
  assert.equal(regionOf(centre), "middle centre");
  assert.equal(movePath(inCentre), "shifted within the centre");
  // A long move that keeps the region's name is not called a shift.
  const long = { ...inCentre, distance_long_sides: 0.4 };
  assert.equal(movePath(long), "moved within the centre");
  assert.equal(isShiftWithinPlace(long), false);
});

test("a move's share of the photo never reads as zero", () => {
  assert.equal(moveShare(0.318), "32%");
  assert.equal(moveShare(0.004), "1%");
});

test("an object stands on the middle of its box's bottom edge", () => {
  assert.deepEqual(standingPoint({ left: 0.2, right: 0.4, bottom: 0.9 }), {
    x: 0.30000000000000004,
    y: 0.9,
  });
});

test("movesBetween lists moves inside the range, oldest first", () => {
  const inside = moved("cup", 2, 3);
  const earlier = moved("glass", 1, 2);
  const later = moved("plate", 3, 5);
  const before = moved("bowl", 0, 1);
  const after = moved("fork", 6, 7);

  const found = movesBetween([after, later, inside, earlier, before], 1, 5);

  assert.deepEqual(
    found.map((m) => [m.move.class_name, m.fit]),
    [
      ["glass", "within"],
      ["cup", "within"],
      ["plate", "within"],
    ],
  );
});

test("movesBetween keeps moves that straddle an end, marked as partly in", () => {
  const acrossFrom = moved("cup", 0, 3);
  const acrossTo = moved("glass", 4, 7);
  const around = moved("plate", 0, 9);

  const found = movesBetween([around, acrossTo, acrossFrom], 2, 5);

  assert.deepEqual(
    found.map((m) => [m.move.class_name, m.fit]),
    [
      ["cup", "starts_before"],
      ["glass", "ends_after"],
      ["plate", "around"],
    ],
  );
});

test("movesBetween finds nothing for one photo", () => {
  assert.deepEqual(movesBetween([moved("cup", 2, 3)], 3, 3), []);
});

test("boxMoveNotes tells a box where it came from and where it goes", () => {
  const { before, after } = glass;

  assert.deepEqual(
    [...boxMoveNotes(recorded.moves, after.photo.photo_id)],
    [[after.box, ["Moved here from the top right of photo 4"]]],
  );
  assert.deepEqual(
    [...boxMoveNotes(recorded.moves, before.photo.photo_id)],
    [[before.box, ["Moves to the middle left in photo 5"]]],
  );
  assert.equal(boxMoveNotes(recorded.moves, "elsewhere.jpg").size, 0);
});

test("trailOnCounter draws only a lined-up old spot inside the view", () => {
  const [trail] = trails.trails;
  const objects = Array.from({ length: trail.move.after.box + 1 }, (_, i) => ({
    class_name: i === trail.move.after.box ? "glass" : "cup",
  }));

  assert.deepEqual(trailOnCounter(trail, objects), trail.from_box);
  assert.equal(trailOnCounter({ ...trail, from_box: null }, objects), null);
  // Standing beyond the photo's left edge: drawing it would pin it to the counter's edge.
  assert.equal(
    trailOnCounter(
      {
        ...trail,
        from_box: { left: -0.4, top: 0.2, right: -0.2, bottom: 0.5 },
      },
      objects,
    ),
    null,
  );
  // The box it arrived as is not in this photo's list, or is another class.
  assert.equal(trailOnCounter(trail, []), null);
  assert.equal(
    trailOnCounter(
      trail,
      objects.map(() => ({ class_name: "cup" })),
    ),
    null,
  );
});

test("a moved tag stays inside the photo", () => {
  const box = (left: number, top: number, right: number, bottom: number) => ({
    left,
    top,
    right,
    bottom,
  });
  // Room above: the tag sits over the box, from its left edge.
  assert.deepEqual(tagPlacement(box(0.1, 0.5, 0.2, 0.7)), {
    vertical: "above",
    alignRight: false,
  });
  // Near the top: below the box instead.
  assert.deepEqual(tagPlacement(box(0.1, 0.05, 0.2, 0.3)).vertical, "below");
  // Near the top and the bottom: inside the box.
  assert.deepEqual(tagPlacement(box(0.1, 0.02, 0.2, 0.95)).vertical, "inside");
  // In the right half: from the box's right edge, growing left, so it does
  // not run off a narrow portrait photo.
  assert.equal(tagPlacement(box(0.8, 0.5, 0.95, 0.7)).alignRight, true);
  assert.equal(tagPlacement(box(0.55, 0.5, 0.7, 0.7)).alignRight, true);
  assert.equal(tagPlacement(box(0.3, 0.5, 0.6, 0.7)).alignRight, false);
});

test("tags of moves into one photo never overlap; one with no room shrinks", () => {
  const box = (left: number, top: number, right: number, bottom: number) => ({
    left,
    top,
    right,
    bottom,
  });
  // Three boxes side by side near the bottom: each tag would go above its
  // box, from its left edge, and the wide tags would run into each other.
  const boxes = [
    box(0.1, 0.6, 0.2, 0.8),
    box(0.22, 0.6, 0.32, 0.8),
    box(0.34, 0.6, 0.44, 0.8),
  ];
  const tag = { width: 0.3, height: 0.08 };
  const spots = layoutTags(
    boxes,
    boxes.map(() => tag),
    { gapY: 0.05, insideY: 0.01 },
  );
  assert.equal(spots[0].compact, false);
  assert.deepEqual(
    { vertical: spots[0].vertical, alignRight: spots[0].alignRight },
    tagPlacement(boxes[0]),
  );
  const rects = spots
    .map((spot, i) => ({ spot, rect: spot.rect, i }))
    .filter(({ spot }) => !spot.compact);
  for (const a of rects)
    for (const b of rects)
      if (a.i < b.i)
        assert.ok(
          a.rect.right <= b.rect.left ||
            b.rect.right <= a.rect.left ||
            a.rect.bottom <= b.rect.top ||
            b.rect.bottom <= a.rect.top,
          `tags ${a.i} and ${b.i} overlap`,
        );
  for (const { rect } of rects) {
    assert.ok(rect.left >= 0 && rect.right <= 1);
    assert.ok(rect.top >= 0 && rect.bottom <= 1);
  }
  // A lone box keeps its usual spot.
  const [alone] = layoutTags([boxes[1]], [tag], { gapY: 0.05, insideY: 0.01 });
  assert.equal(alone.compact, false);
  assert.equal(alone.vertical, tagPlacement(boxes[1]).vertical);
  // A tag wider than the photo has nowhere to go.
  const [wide] = layoutTags([boxes[0]], [{ width: 1.2, height: 0.08 }], {
    gapY: 0.05,
    insideY: 0.01,
  });
  assert.equal(wide.compact, true);
});

test("a shrunk tag also finds a free spot, clear of the full tags", () => {
  const box = { left: 0.3, top: 0.4, right: 0.4, bottom: 0.5 };
  const gaps = { gapY: 0.02, insideY: 0.01 };
  const compact = { width: 0.05, height: 0.05 };
  // The first tag takes the spot above the box; the second, too wide to fit
  // anywhere, shrinks and must not sit on the first.
  const spots = layoutTags(
    [box, box],
    [
      { width: 0.2, height: 0.05 },
      { width: 1.5, height: 0.05 },
    ],
    gaps,
    [compact, compact],
  );
  assert.equal(spots[0].compact, false);
  assert.equal(spots[1].compact, true);
  const [a, b] = [spots[0].rect, spots[1].rect];
  assert.ok(
    a.right <= b.left ||
      b.right <= a.left ||
      a.bottom <= b.top ||
      b.bottom <= a.top,
  );
  assert.ok(b.right - b.left <= compact.width + 1e-9);
});

test("a mark with no free spot is left out, never drawn over a tag", () => {
  // A box filling the photo: the only spots are inside it, along its top.
  const whole = { left: 0, top: 0, right: 1, bottom: 1 };
  const spots = layoutTags(
    [whole, whole],
    [
      { width: 0.5, height: 0.05 },
      { width: 1.5, height: 0.05 },
    ],
    { gapY: 0.02, insideY: 0.01 },
    [
      { width: 0.6, height: 0.05 },
      { width: 0.6, height: 0.05 },
    ],
  );
  assert.equal(spots[0].hidden, false);
  assert.equal(spots[1].hidden, true);
});

test("tags keep clear of the boxes' number badges where they can", () => {
  const gaps = { gapY: 0.02, insideY: 0.01 };
  const compact = { width: 0.05, height: 0.05 };
  const box = { left: 0.3, top: 0.5, right: 0.5, bottom: 0.7 };
  // A badge where the tag would usually go (above the box, from its left):
  // the tag takes another spot rather than hide the number.
  const usualRect = { left: 0.3, top: 0.43, right: 0.5, bottom: 0.48 };
  assert.equal(tagPlacement(box).vertical, "above");
  const [moved] = layoutTags(
    [box],
    [{ width: 0.2, height: 0.05 }],
    gaps,
    [compact],
    [usualRect],
  );
  assert.equal(moved.compact, false);
  const clear = (a: typeof usualRect, b: typeof usualRect) =>
    a.right <= b.left ||
    b.right <= a.left ||
    a.bottom <= b.top ||
    b.bottom <= a.top;
  assert.ok(clear(moved.rect, usualRect));
  // Badges all around: the tag shrinks to the arrow mark in a clear spot
  // before it would cover a number.
  const narrow = { left: 0.3, top: 0.5, right: 0.36, bottom: 0.7 };
  const around = [
    { left: 0.0, top: 0.4, right: 1.0, bottom: 0.49 },
    { left: 0.0, top: 0.71, right: 1.0, bottom: 1.0 },
    // Inside the box, only its left edge is taken.
    { left: 0.29, top: 0.51, right: 0.305, bottom: 0.56 },
    { left: 0.36, top: 0.56, right: 1.0, bottom: 0.7 },
  ];
  const [shrunk] = layoutTags(
    [narrow],
    [{ width: 0.2, height: 0.05 }],
    gaps,
    [compact],
    around,
  );
  assert.equal(shrunk.hidden, false);
  assert.equal(shrunk.compact, true);
  for (const badge of around) assert.ok(clear(shrunk.rect, badge));
  // With no clear spot at all, the tag is still drawn (over a badge), not lost.
  const [over] = layoutTags(
    [box],
    [{ width: 0.2, height: 0.05 }],
    gaps,
    [compact],
    [{ left: 0, top: 0, right: 1, bottom: 1 }],
  );
  assert.equal(over.hidden, false);
  // Over a badge, the short form, which covers less of it.
  assert.equal(over.compact, true);
});

test("the arrow mark alone is tried before a tag would cover a badge", () => {
  const gaps = { gapY: 0.02, insideY: 0.01 };
  const box = { left: 0.4, top: 0.4, right: 0.5, bottom: 0.6 };
  // Badges everywhere a tag 0.12 wide could go, leaving room only for a
  // 0.04-wide mark at the box's top right, inside it.
  const badges = [
    { left: 0, top: 0, right: 1, bottom: 0.405 },
    { left: 0, top: 0.6, right: 1, bottom: 1 },
    { left: 0, top: 0.405, right: 0.455, bottom: 0.6 },
  ];
  const [mark] = layoutTags(
    [box],
    [{ width: 0.2, height: 0.04 }],
    gaps,
    [{ width: 0.12, height: 0.04 }],
    badges,
    { width: 0.04, height: 0.04 },
  );
  assert.equal(mark.hidden, false);
  assert.equal(mark.markOnly, true);
  // Without a mark size, the short tag is drawn over a badge instead.
  const [short] = layoutTags(
    [box],
    [{ width: 0.2, height: 0.04 }],
    gaps,
    [{ width: 0.12, height: 0.04 }],
    badges,
  );
  assert.equal(short.markOnly, false);
  assert.equal(short.compact, true);
});

test("the move caption names the source photo and the unit once", () => {
  const cup = moved("cup", 3, 4, { distance_long_sides: 0.16 });
  const spoon = moved("spoon", 3, 4, { distance_long_sides: 0.33 });
  const text = moveCaption([cup, spoon], [], false) ?? "";
  assert.match(text, /^Moved here from photo 4, between /);
  assert.equal(text.match(/photo 4/g)?.length, 1);
  assert.equal(text.match(/long side/g)?.length, 1);
  assert.match(
    text,
    /the cup in box \d+, from the .+ \(16% of the photo’s long side away\); the spoon in box \d+, from the .+ \(33%\)\.$/,
  );
  assert.equal(moveCaption([], [], true), null);
});

test("the move caption names each source photo when they differ", () => {
  const text =
    moveCaption([moved("cup", 2, 4), moved("fork", 3, 4)], [], false) ?? "";
  assert.match(text, /^Moved here between /);
  assert.match(text, /the cup in box \d+, from the .+ of photo 3 \(/);
  assert.match(text, /the fork in box \d+, from the .+ of photo 4 \(/);
});

test("the move caption says which side of its nearest box a moved object now stands", () => {
  const knife = moved("knife", 3, 4);
  const here = (nearest: SnapshotObject["nearest"]) => {
    const objects: Pick<SnapshotObject, "nearest">[] = [];
    objects[knife.after.box] = { nearest };
    return objects;
  };
  const sided =
    moveCaption(
      [knife],
      [],
      false,
      null,
      here([{ label: "plate 1", horizontal: "right", vertical: null }]),
    ) ?? "";
  assert.match(sided, /the knife in box \d+, now right of plate 1, from the /);
  // Overlapping boxes prove no side: the caption leaves it out.
  const overlapping =
    moveCaption(
      [knife],
      [],
      false,
      null,
      here([{ label: "plate 1", horizontal: null, vertical: null }]),
    ) ?? "";
  assert.match(overlapping, /the knife in box \d+, from the /);
  assert.doesNotMatch(overlapping, /now|overlaps/);
});

test("the move caption says why a trail is not drawn", () => {
  const text = moveCaption([moved("cup", 3, 4)], null, true) ?? "";
  assert.match(
    text,
    /, where it stood could not be loaded, so it is not drawn\.$/,
  );
});

test("tags keep a little space between them", () => {
  const box = { left: 0.3, top: 0.4, right: 0.5, bottom: 0.6 };
  const size = { width: 0.2, height: 0.05 };
  const gaps = { gapY: 0.02, insideY: 0.01, apartX: 0.01, apartY: 0.01 };
  const [a, b] = layoutTags([box, box], [size, size], gaps);
  const apart =
    a.rect.right + 0.01 <= b.rect.left ||
    b.rect.right + 0.01 <= a.rect.left ||
    a.rect.bottom + 0.01 <= b.rect.top ||
    b.rect.bottom + 0.01 <= a.rect.top;
  assert.ok(apart);
});

test("most moves first puts the busiest step first, ties in time order", () => {
  const steps = moveSteps([
    moved("cup", 0, 1),
    moved("cup", 1, 2),
    moved("fork", 1, 2),
    moved("cup", 2, 3),
    moved("fork", 2, 3),
  ]);
  assert.deepEqual(
    mostMovesFirst(steps).map((step) => [step.afterIndex, step.moves.length]),
    [
      [2, 2],
      [3, 2],
      [1, 1],
    ],
  );
});

test("the mark may cover a badge before a tag is left out", () => {
  const gaps = { gapY: 0.02, insideY: 0.01 };
  const box = { left: 0.4, top: 0.4, right: 0.5, bottom: 0.6 };
  // A badge over everything: only covering spots exist, and only the mark
  // is small enough to fit inside the photo.
  const [spot] = layoutTags(
    [box],
    [{ width: 1.2, height: 0.04 }],
    gaps,
    [{ width: 1.1, height: 0.04 }],
    [{ left: 0, top: 0, right: 1, bottom: 1 }],
    { width: 0.04, height: 0.04 },
  );
  assert.equal(spot.hidden, false);
  assert.equal(spot.markOnly, true);
});

test("the move caption names each box by its badge number", () => {
  const cup = moved("cup", 3, 4);
  const text = moveCaption([cup], [], false) ?? "";
  assert.ok(text.includes(`the cup in box ${cup.after.box + 1}, from the `));
});
