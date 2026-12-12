import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GHOST_BELOW_CONFIDENCE,
  drawOrder,
  fitView,
  liesAcross,
  placeObjects,
  project,
  spriteIndex,
} from "../lib/reconstruction";
import type { SnapshotObject } from "../lib/schemas";

const IMAGE = { width: 1600, height: 1200 };
const SLAB = { wM: 1, dM: 0.62 };
const FOOTPRINTS = {
  cup: { w: 0.12, d: 0.09, h: 0.1 },
  fork: { w: 0.03, d: 0.2, h: 0.02 },
};

function detection(
  className: string,
  box: [number, number, number, number],
  confidence = 0.9,
): SnapshotObject {
  const [left, top, right, bottom] = box;
  return {
    label: `${className} 1`,
    class_name: className,
    confidence,
    box: { left, top, right, bottom },
    region: "middle",
    nearest: [],
  };
}

const FRONT = { azimuthDeg: 0, elevationDeg: 32 };
const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;

test("the counter's centre projects to the centre at every turn", () => {
  for (const azimuthDeg of [0, 45, 180, 300]) {
    const p = project({ x: 0, y: 0, z: 0 }, { azimuthDeg, elevationDeg: 32 });
    assert.ok(close(p.sx, 0) && close(p.sy, 0) && close(p.depth, 0));
  }
});

test("from the front, right is right, back is up and farther, up is up", () => {
  const right = project({ x: 0.2, y: 0, z: 0 }, FRONT);
  assert.ok(close(right.sx, 0.2) && close(right.sy, 0));
  const back = project({ x: 0, y: 0.2, z: 0 }, FRONT);
  assert.ok(back.sy < 0, "the back of the counter is higher on screen");
  assert.ok(back.depth < 0, "and farther from the camera");
  const up = project({ x: 0, y: 0, z: 0.1 }, FRONT);
  assert.ok(up.sy < 0 && close(up.sx, 0));
});

test("turned a quarter, the counter's right end comes toward the camera", () => {
  const p = project(
    { x: 0.3, y: 0, z: 0 },
    { azimuthDeg: 90, elevationDeg: 32 },
  );
  assert.ok(close(p.sx, 0));
  assert.ok(p.depth > 0);
});

test("a sprite frame turns against the object's own turn", () => {
  assert.equal(spriteIndex(48, 0, 0), 0);
  assert.equal(spriteIndex(48, 7.5, 0), 1);
  assert.equal(spriteIndex(48, 0, 90), 36, "a quarter turn back");
  assert.equal(spriteIndex(48, 359, 0), 0, "rounds to the nearest, wrapping");
  assert.equal(spriteIndex(1, 123, 45), 0, "round things have one frame");
});

test("a box's centre and bottom edge place the object", () => {
  const [left, right] = placeObjects(
    [
      detection("cup", [0.05, 0.2, 0.2, 0.35]),
      detection("cup", [0.7, 0.6, 0.85, 0.85]),
    ],
    IMAGE,
    SLAB,
    FOOTPRINTS,
  );
  assert.ok(left.x < 0 && right.x > 0, "left of the photo is left");
  assert.ok(left.y > right.y, "higher in the photo stands farther back");
});

test("objects stay on the counter however far out their box is", () => {
  const [placed] = placeObjects(
    [detection("cup", [0.98, 0.0, 1.0, 0.01])],
    IMAGE,
    SLAB,
    FOOTPRINTS,
  );
  assert.ok(placed.x + FOOTPRINTS.cup.w / 2 <= SLAB.wM / 2 + 1e-9);
  assert.ok(placed.y + FOOTPRINTS.cup.d / 2 <= SLAB.dM / 2 + 1e-9);
});

test("cutlery lies across when its box is wide, along when tall", () => {
  const wide = detection("fork", [0.3, 0.5, 0.5, 0.55]);
  const tall = detection("fork", [0.3, 0.4, 0.33, 0.7]);
  assert.equal(liesAcross(wide, IMAGE), true);
  assert.equal(liesAcross(tall, IMAGE), false);
  assert.equal(
    liesAcross(detection("cup", [0.1, 0.5, 0.4, 0.55]), IMAGE),
    false,
    "only cutlery has a long axis to follow",
  );
  const [placed] = placeObjects([wide], IMAGE, SLAB, FOOTPRINTS);
  assert.equal(placed.yawDeg, 90);
});

test("only detections under the threshold are ghosts", () => {
  const placed = placeObjects(
    [
      detection("cup", [0.1, 0.1, 0.2, 0.2], GHOST_BELOW_CONFIDENCE - 0.01),
      detection("cup", [0.3, 0.1, 0.4, 0.2], GHOST_BELOW_CONFIDENCE),
    ],
    IMAGE,
    SLAB,
    FOOTPRINTS,
  );
  assert.deepEqual(
    placed.map((p) => p.ghost),
    [true, false],
  );
});

test("farther objects are drawn first, and the order turns with the view", () => {
  const placed = placeObjects(
    [
      detection("cup", [0.4, 0.6, 0.5, 0.9]),
      detection("cup", [0.4, 0.1, 0.5, 0.3]),
    ],
    IMAGE,
    SLAB,
    FOOTPRINTS,
  );
  assert.deepEqual(
    drawOrder(placed, FRONT).map((p) => p.index),
    [1, 0],
  );
  assert.deepEqual(
    drawOrder(placed, { azimuthDeg: 180, elevationDeg: 32 }).map(
      (p) => p.index,
    ),
    [0, 1],
  );
});

test("one scale fits the counter at every turn", () => {
  const fit = fitView(800, 450, SLAB, 32);
  const corners = [-1, 1].flatMap((sx) =>
    [-1, 1].map((sy) => ({ x: (sx * SLAB.wM) / 2, y: (sy * SLAB.dM) / 2 })),
  );
  for (let az = 0; az < 360; az += 15) {
    for (const c of corners) {
      const p = project({ ...c, z: 0 }, { azimuthDeg: az, elevationDeg: 32 });
      const x = fit.originX + p.sx * fit.scale;
      const y = fit.originY + p.sy * fit.scale;
      assert.ok(x >= 0 && x <= 800 && y >= 0 && y <= 450, `turn ${az}`);
    }
  }
});
