import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  OUTSIDE_VIEW,
  blur,
  classDensity,
  clusterLabels,
  labelSize,
  classesIn,
  describeLeftOut,
  describePlacement,
  framePhotos,
  framedMoves,
  gridFor,
  placementSummary,
  regionOf,
  type Framing,
} from "../lib/heatmap";
import { sessionMovesSchema, type Move } from "../lib/moves";
import { sessionBoxesSchema, type SessionBoxes } from "../lib/session-boxes";

const fixture = sessionBoxesSchema.parse(
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, "fixtures", "session-boxes.json"),
      "utf8",
    ),
  ),
);

/** A synthetic framing: one entry per photo, boxes as [class, l, t, r, b]. */
function framing(
  photos: [string, number, number, number, number][][],
  extra: Partial<Framing> = {},
): Framing {
  return {
    photos: photos.map((boxes, photoIndex) => ({
      photoIndex,
      boxes: boxes.map(([className, left, top, right, bottom]) => ({
        className,
        left,
        top,
        right,
        bottom,
      })),
    })),
    notAligned: [],
    sizeUnknown: [],
    aligned: true,
    photoCount: photos.length,
    ...extra,
  };
}

test("the demo's still camera keeps every photo, and cups sit at middle left", () => {
  const framed = framePhotos(fixture);
  assert.equal(framed.aligned, true);
  assert.equal(framed.photos.length, 10);
  assert.deepEqual(framed.notAligned, []);
  assert.deepEqual(classesIn(framed, fixture).slice(0, 4), [
    "cup",
    "fork",
    "glass",
    "plate",
  ]);
  assert.equal(
    describePlacement(placementSummary(framed, "cup")),
    "Cups were seen at middle left in 10 of 10 photos and top centre in 3. A photo with cups in more than one place counts for each.",
  );
  assert.equal(
    describePlacement(placementSummary(framed, "spoon")),
    "Spoons were seen in 4 of 10 photos: at bottom right in 4.",
  );
  assert.deepEqual(describeLeftOut(framed), []);
});

test("aligned photos use the mapped boxes; unaligned ones are left out and counted", () => {
  const [first, second, third] = fixture.photos;
  const moved: SessionBoxes = {
    ...fixture,
    photos: [
      first,
      {
        ...second,
        reference_boxes: second.objects.map(() => ({
          left: 0.9,
          top: 0.9,
          right: 0.95,
          bottom: 0.95,
        })),
      },
      {
        ...third,
        aligned: false,
        alignment_inliers: null,
        reference_boxes: null,
      },
    ],
  };
  const framed = framePhotos(moved);
  assert.deepEqual(
    framed.photos.map((p) => p.photoIndex),
    [0, 1],
  );
  assert.deepEqual(framed.notAligned, [2]);
  assert.equal(framed.photos[1].boxes[0].left, 0.9);
  assert.deepEqual(describeLeftOut(framed), [
    "1 photo of 3 could not be aligned with the first photo and is left out (photo 3).",
  ]);
});

test("the class order stays put when camera correction leaves photos out", () => {
  const unaligned: SessionBoxes = {
    ...fixture,
    aligned: false,
    alignment: null,
    photos: fixture.photos.map((p) => ({
      ...p,
      aligned: null,
      alignment_inliers: null,
      reference_boxes: null,
    })),
  };
  const someLeftOut: SessionBoxes = {
    ...fixture,
    photos: fixture.photos.map((p, i) =>
      i < 7
        ? {
            ...p,
            aligned: false,
            alignment_inliers: null,
            reference_boxes: null,
          }
        : p,
    ),
  };
  const corrected = framePhotos(someLeftOut);
  assert.equal(corrected.photos.length, 3);
  const correctedOrder = classesIn(corrected, someLeftOut);
  const plainOrder = classesIn(framePhotos(unaligned), unaligned);
  assert.deepEqual(
    correctedOrder,
    plainOrder.filter((name) => correctedOrder.includes(name)),
  );
});

test("without alignment every photo's own boxes are used", () => {
  const unaligned: SessionBoxes = {
    ...fixture,
    aligned: false,
    alignment: null,
    photos: fixture.photos.map((p) => ({
      ...p,
      aligned: null,
      alignment_inliers: null,
      reference_boxes: null,
    })),
  };
  const framed = framePhotos(unaligned);
  assert.equal(framed.photos.length, 10);
  assert.deepEqual(framed.photos[6].boxes[0], {
    className: fixture.photos[6].objects[0].class_name,
    ...fixture.photos[6].objects[0].box,
  });
});

test("a photo without a recorded size is left out, not treated as empty", () => {
  const sizeless: SessionBoxes = {
    ...fixture,
    photos: [
      fixture.photos[0],
      { ...fixture.photos[1], width_px: 0, height_px: 0, objects: [] },
    ],
  };
  const framed = framePhotos(sizeless);
  assert.deepEqual(framed.sizeUnknown, [1]);
  assert.equal(framed.photos.length, 1);
  assert.match(describeLeftOut(framed)[0], /no recorded size/);
});

test("regions are thirds, named like the service's", () => {
  assert.equal(regionOf(0.1, 0.5), "middle left");
  assert.equal(regionOf(1 / 3, 0), "top centre");
  assert.equal(regionOf(1, 1), "bottom right");
  assert.equal(regionOf(1.2, 0.5), null);
});

test("a box outside the first photo's view is named as such", () => {
  const framed = framing([
    [["cup", 0.1, 0.4, 0.2, 0.5]],
    [["cup", 1.1, 0.4, 1.2, 0.5]],
  ]);
  const summary = placementSummary(framed, "cup");
  assert.deepEqual(summary.regions, [
    { region: "middle left", photos: 1 },
    { region: OUTSIDE_VIEW, photos: 1 },
  ]);
  const density = classDensity(framed, "cup", { columns: 10, rows: 10 });
  assert.equal(density.drawnBoxes, 1);
  assert.equal(density.outsideBoxes, 1);
  // Not a place on the counter, so said after the places, never among them.
  assert.equal(
    describePlacement(summary),
    "Cups were seen at middle left in 1 of 2 photos. In 1 of 2 photos they were outside what the first photo shows.",
  );
  assert.equal(
    describePlacement(
      placementSummary(framing([[["cup", 1.1, 0.4, 1.2, 0.5]]]), "cup"),
    ),
    "Cups were seen only outside what the first photo shows, in 1 of 1 photo.",
  );
});

test("two cups in one region of a photo count that photo once", () => {
  const framed = framing([
    [
      ["cup", 0.05, 0.4, 0.1, 0.5],
      ["cup", 0.2, 0.4, 0.25, 0.5],
    ],
  ]);
  assert.deepEqual(placementSummary(framed, "cup").regions, [
    { region: "middle left", photos: 1 },
  ]);
});

test("ties between regions go in reading order", () => {
  const framed = framing([
    [["cup", 0.8, 0.8, 0.9, 0.9]],
    [["cup", 0.1, 0.1, 0.2, 0.2]],
  ]);
  assert.equal(
    describePlacement(placementSummary(framed, "cup")),
    "Cups were seen at top left in 1 of 2 photos and bottom right in 1.",
  );
});

test("more than three regions are summed up", () => {
  const framed = framing([
    [["fork", 0.1, 0.1, 0.12, 0.2]],
    [["fork", 0.5, 0.1, 0.52, 0.2]],
    [["fork", 0.9, 0.1, 0.92, 0.2]],
    [["fork", 0.1, 0.8, 0.12, 0.9]],
    [["fork", 0.9, 0.8, 0.92, 0.9]],
  ]);
  assert.equal(
    describePlacement(placementSummary(framed, "fork")),
    "Forks were seen at top left in 1 of 5 photos, top centre in 1, top right in 1 and 2 other places.",
  );
});

test("a single place beyond the named ones is named, not summed up", () => {
  const framed = framing([
    [["fork", 0.1, 0.1, 0.12, 0.2]],
    [["fork", 0.5, 0.1, 0.52, 0.2]],
    [["fork", 0.9, 0.1, 0.92, 0.2]],
    [["fork", 0.1, 0.8, 0.12, 0.9]],
  ]);
  assert.equal(
    describePlacement(placementSummary(framed, "fork")),
    "Forks were seen at top left in 1 of 4 photos, top centre in 1, top right in 1 and bottom left in 1.",
  );
});

test("a class never detected, and no photos at all, are said plainly", () => {
  const framed = framing([[["cup", 0.1, 0.1, 0.2, 0.2]]]);
  assert.equal(
    describePlacement(placementSummary(framed, "knife")),
    "Knives were not detected in any of the 1 photo.",
  );
  assert.equal(
    describePlacement(placementSummary(framing([]), "cup")),
    "No photos to place cups in.",
  );
});

test("area density counts how many boxes covered each cell", () => {
  const framed = framing([
    [["plate", 0, 0, 0.5, 0.5]],
    [["plate", 0, 0, 0.5, 0.5]],
    [["plate", 0.5, 0.5, 1, 1]],
  ]);
  const density = classDensity(
    framed,
    "plate",
    { columns: 2, rows: 2 },
    "areas",
    0,
  );
  assert.deepEqual(density.values, [1, 0, 0, 0.5]);
  assert.equal(density.drawnBoxes, 3);
});

test("centre density puts each box at its centre cell", () => {
  const framed = framing([[["cup", 0, 0, 1, 0.5]]]);
  const density = classDensity(
    framed,
    "cup",
    { columns: 2, rows: 2 },
    "centres",
    0,
  );
  // The centre (0.5, 0.25) falls in the top-right cell by the floor rule.
  assert.deepEqual(density.values, [0, 1, 0, 0]);
});

test("nothing drawn gives an all-zero grid, not NaN", () => {
  const density = classDensity(framing([[]]), "cup", gridFor(4 / 3));
  assert.ok(density.values.every((value) => value === 0));
  assert.deepEqual(density.grid, { columns: 48, rows: 36 });
});

test("the blur spreads a point symmetrically and keeps its total away from edges", () => {
  const grid = { columns: 9, rows: 9 };
  const values = new Array<number>(81).fill(0);
  values[4 * 9 + 4] = 1;
  const blurred = blur(values, grid, 1);
  const total = blurred.reduce((sum, value) => sum + value, 0);
  assert.ok(Math.abs(total - 1) < 0.01);
  assert.ok(Math.abs(blurred[4 * 9 + 3] - blurred[4 * 9 + 5]) < 1e-12);
  assert.ok(blurred[4 * 9 + 4] > blurred[4 * 9 + 3]);
});

test("odd aspect ratios still give a usable grid", () => {
  assert.deepEqual(gridFor(3 / 4), { columns: 48, rows: 64 });
  assert.deepEqual(gridFor(Number.NaN), { columns: 48, rows: 36 });
});

const [glassMove] = sessionMovesSchema.parse(
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, "fixtures", "session-moves.json"),
      "utf8",
    ),
  ),
).moves;

/** A synthetic move of `className` from box `fromBox` of photo `from` to box `toBox` of photo `to`. */
function move(
  className: string,
  [from, fromBox]: [number, number],
  [to, toBox]: [number, number],
): Move {
  return {
    ...glassMove,
    class_name: className,
    before: { ...glassMove.before, photo_index: from, box: fromBox },
    after: { ...glassMove.after, photo_index: to, box: toBox },
  };
}

test("framedMoves draws a class's moves between standing points in the frame", () => {
  const framed = framing([
    [
      ["cup", 0.1, 0.1, 0.2, 0.2],
      ["glass", 0.6, 0.2, 0.8, 0.4],
    ],
    [
      ["glass", 0.1, 0.5, 0.3, 0.7],
      ["cup", 0.1, 0.1, 0.2, 0.2],
    ],
  ]);

  const { paths, leftOut } = framedMoves(
    framed,
    [move("glass", [0, 1], [1, 0]), move("cup", [0, 0], [1, 1])],
    "glass",
  );

  assert.equal(leftOut, 0);
  assert.equal(paths.length, 1);
  assert.deepEqual(paths[0].from, { x: 0.7, y: 0.4 });
  assert.deepEqual(paths[0].to, { x: 0.2, y: 0.7 });
});

test("framedMoves leaves out moves whose photo is not drawn, and counts them", () => {
  const framed = framing(
    [[["glass", 0.6, 0.2, 0.8, 0.4]], [["glass", 0.1, 0.5, 0.3, 0.7]]],
    { notAligned: [2] },
  );

  const { paths, leftOut } = framedMoves(
    framed,
    [move("glass", [0, 0], [1, 0]), move("glass", [1, 0], [2, 0])],
    "glass",
  );

  assert.equal(paths.length, 1);
  assert.equal(leftOut, 1);
});

test("framedMoves numbers a class's moves oldest first, each with its move", () => {
  const framed = framing([
    [["glass", 0.6, 0.2, 0.8, 0.4]],
    [["glass", 0.1, 0.5, 0.3, 0.7]],
    [["glass", 0.5, 0.5, 0.7, 0.7]],
  ]);
  const later = move("glass", [1, 0], [2, 0]);
  const earlier = move("glass", [0, 0], [1, 0]);
  const { paths } = framedMoves(framed, [later, earlier], "glass");
  assert.deepEqual(
    paths.map((path) => path.move),
    [earlier, later],
  );
});

test("framedMoves refuses a box index the photo does not have", () => {
  const framed = framing([[["glass", 0.6, 0.2, 0.8, 0.4]], []]);

  assert.deepEqual(
    framedMoves(framed, [move("glass", [0, 0], [1, 0])], "glass"),
    { paths: [], leftOut: 1 },
  );
});

test("labels whose badges would touch share one badge, in order", () => {
  const frame = { width: 400, height: 300 };
  const clusters = clusterLabels(
    [
      { x: 0.1, y: 0.1 },
      { x: 0.8, y: 0.8 },
      { x: 0.12, y: 0.11 },
      { x: 0.81, y: 0.79 },
      { x: 0.5, y: 0.5 },
    ],
    frame,
  );
  assert.deepEqual(
    clusters.map((cluster) => cluster.members),
    [[0, 2], [1, 3], [4]],
  );
  // A badge sits where its first label would have.
  assert.deepEqual({ x: clusters[0].x, y: clusters[0].y }, { x: 0.1, y: 0.1 });
});

test("a badge that grows by merging takes in the neighbours it now covers", () => {
  // 30 px apart: two single badges (22 px wide) clear each other, but the
  // first, once it holds two numbers (40 px), reaches the third.
  const clusters = clusterLabels(
    [
      { x: 0.5, y: 0.5 },
      { x: 0.5, y: 0.51 },
      { x: 0.575, y: 0.5 },
    ],
    { width: 400, height: 300 },
  );
  assert.deepEqual(
    clusters.map((cluster) => cluster.members),
    [[0, 1, 2]],
  );
});

test("labels far enough apart in pixels keep their own badges", () => {
  const points = [
    { x: 0.1, y: 0.5 },
    { x: 0.13, y: 0.5 },
  ];
  // 12 px apart on a 400 px map; 36 px apart on a 1200 px one.
  assert.equal(clusterLabels(points, { width: 400, height: 300 }).length, 1);
  assert.equal(clusterLabels(points, { width: 1200, height: 900 }).length, 2);
  assert.deepEqual(clusterLabels([], { width: 400, height: 300 }), []);
});

test("badges wrap after four numbers", () => {
  assert.deepEqual(labelSize(1), { width: 22, height: 20 });
  assert.deepEqual(labelSize(4), { width: 76, height: 20 });
  assert.deepEqual(labelSize(6), { width: 76, height: 36 });
});
