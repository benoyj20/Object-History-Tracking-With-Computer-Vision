import assert from "node:assert/strict";
import test from "node:test";
import {
  BASE_DWELL_MS,
  dwellMs,
  nextIndex,
  planStep,
  playStartIndex,
  preloadIndexes,
  speedLabel,
} from "../lib/timelapse";

const playing = {
  playing: true,
  loading: false,
  index: 3,
  photoCount: 10,
  loop: false,
  speed: 1,
} as const;

test("faster speeds show each photo for less time", () => {
  assert.equal(dwellMs(1), BASE_DWELL_MS);
  assert.equal(dwellMs(2), BASE_DWELL_MS / 2);
  assert.equal(dwellMs(0.5), BASE_DWELL_MS * 2);
  assert.equal(speedLabel(0.5), "0.5×");
});

test("the next photo stops at the end unless looping", () => {
  assert.equal(nextIndex(3, 10, false), 4);
  assert.equal(nextIndex(9, 10, false), null);
  assert.equal(nextIndex(9, 10, true), 0);
  assert.equal(nextIndex(0, 1, true), null);
  assert.equal(nextIndex(0, 0, true), null);
});

test("never advances while the current photo is loading", () => {
  assert.deepEqual(planStep({ ...playing, loading: true }), { kind: "wait" });
  assert.deepEqual(planStep({ ...playing, playing: false }), { kind: "wait" });
});

test("advances after the dwell time once the photo has loaded", () => {
  assert.deepEqual(planStep(playing), {
    kind: "advance",
    to: 4,
    afterMs: BASE_DWELL_MS,
  });
  assert.deepEqual(planStep({ ...playing, speed: 4 }), {
    kind: "advance",
    to: 4,
    afterMs: BASE_DWELL_MS / 4,
  });
});

test("the last photo is shown its full time, then playback stops or loops", () => {
  assert.deepEqual(planStep({ ...playing, index: 9 }), {
    kind: "stop",
    afterMs: BASE_DWELL_MS,
  });
  assert.deepEqual(planStep({ ...playing, index: 9, loop: true }), {
    kind: "advance",
    to: 0,
    afterMs: BASE_DWELL_MS,
  });
});

test("Play on the last photo starts again from the first, unless looping", () => {
  assert.equal(playStartIndex(9, 10, false), 0);
  assert.equal(playStartIndex(9, 10, true), 9);
  assert.equal(playStartIndex(4, 10, false), 4);
});

test("preloads the next two photos, wrapping only when looping", () => {
  assert.deepEqual(preloadIndexes(3, 10, false), [4, 5]);
  assert.deepEqual(preloadIndexes(8, 10, false), [9]);
  assert.deepEqual(preloadIndexes(9, 10, false), []);
  assert.deepEqual(preloadIndexes(9, 10, true), [0, 1]);
  // Two photos: the only other photo, never the one on screen.
  assert.deepEqual(preloadIndexes(0, 2, true), [1]);
  assert.deepEqual(preloadIndexes(0, 1, true), []);
});
