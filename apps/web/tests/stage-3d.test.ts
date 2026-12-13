import assert from "node:assert/strict";
import test from "node:test";
import {
  ARRIVAL,
  arrivalAt,
  arrivalMs,
  planeTransform,
  turnLabel,
  turnText,
  wallOpacity,
} from "../lib/stage-3d";

function apply(
  [a, b, c, d, e, f]: number[],
  u: number,
  v: number,
): [number, number] {
  return [a * u + c * v + e, b * u + d * v + f];
}

test("a plane transform puts the source's corners on the parallelogram's", () => {
  const p0 = { x: 10, y: 20 };
  const p1 = { x: 110, y: 40 };
  const p2 = { x: -10, y: 80 };
  const m = planeTransform(p0, p1, p2, 200, 50);
  assert.deepEqual(apply(m, 0, 0), [10, 20]);
  assert.deepEqual(apply(m, 200, 0), [110, 40]);
  assert.deepEqual(apply(m, 0, 50), [-10, 80]);
  // The fourth corner follows: p1 + p2 - p0.
  assert.deepEqual(apply(m, 200, 50), [90, 100]);
});

test("the back wall shows from the photo's side and never from behind", () => {
  assert.equal(wallOpacity(0), 1);
  assert.equal(wallOpacity(360), 1);
  assert.equal(wallOpacity(180), 0);
  assert.equal(wallOpacity(90), 0);
  assert.equal(wallOpacity(-90), 0);
  const half = wallOpacity(60);
  assert.ok(half > 0 && half < 1, "it fades, rather than popping, at a side");
  assert.equal(wallOpacity(30), wallOpacity(-30));
});

test("objects arrive in order, fall, then turn solid", () => {
  const first = arrivalAt(0, 0);
  assert.equal(first.shown, false);
  const landing = arrivalAt(ARRIVAL.firstMs + ARRIVAL.dropMs * 0.5, 0);
  assert.ok(landing.shown && landing.drop > 0.5 && landing.drop < 1);
  assert.equal(landing.solid, 0, "still a hologram while it falls");
  // The second starts a stagger later than the first.
  assert.equal(arrivalAt(ARRIVAL.firstMs + 10, 1).shown, false);
  assert.equal(arrivalAt(ARRIVAL.firstMs + ARRIVAL.staggerMs, 1).shown, true);
  const done = arrivalAt(arrivalMs(3), 2);
  assert.deepEqual(done, { shown: true, drop: 1, solid: 1 });
});

test("the arrival lasts until the last object is solid", () => {
  assert.equal(arrivalMs(0), 0);
  assert.ok(arrivalMs(6) > arrivalMs(1));
  const lastStill = arrivalAt(arrivalMs(6) - 1, 5);
  assert.ok(lastStill.solid < 1);
  assert.equal(arrivalAt(arrivalMs(6), 5).solid, 1);
});

test("the 3D view's turn is said the way it was turned", () => {
  assert.equal(turnText(0), "From the front, as the photo was taken");
  assert.equal(turnText(45), "Turned 45° right of the photo's view");
  assert.equal(turnText(315), "Turned 45° left of the photo's view");
  assert.equal(turnText(180), "Turned 180°, looking from the back");
  assert.equal(turnLabel(-45), "45° left");
  assert.equal(turnLabel(0), "photo's view");
});
