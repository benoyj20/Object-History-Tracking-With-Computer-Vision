import assert from "node:assert/strict";
import test from "node:test";
import { ASSEMBLY } from "../lib/counter-scenes";
import {
  assemblyReadout,
  frameAt,
  playProgress,
  videoFrameAt,
} from "../lib/journey";

test("a timed play runs 0 to 1 over its duration and clamps", () => {
  assert.equal(playProgress(-40, 1000), 0);
  assert.equal(playProgress(250, 1000), 0.25);
  assert.equal(playProgress(1600, 1000), 1);
  // A play of no length (nothing to wait for) is already over.
  assert.equal(playProgress(0, 0), 1);
});

test("frames spread evenly over progress, first and last exact", () => {
  assert.equal(frameAt(0, 48), 0);
  assert.equal(frameAt(1, 48), 47);
  assert.equal(frameAt(0.5, 48), 24);
  assert.equal(frameAt(2, 48), 47);
  assert.equal(frameAt(-1, 48), 0);
  assert.equal(frameAt(0.5, 0), -1);
});

test("a video's time maps to the frame on screen, clamped to the video", () => {
  assert.equal(videoFrameAt(0, 30, 195), 0);
  // Frame n starts at n / fps, even when floating point lands just short.
  assert.equal(videoFrameAt(7 / 30, 30, 195), 7);
  assert.equal(videoFrameAt(7.5 / 30, 30, 195), 7);
  // Past the end (a player can report a little more) is the last frame.
  assert.equal(videoFrameAt(9, 30, 195), 194);
  assert.equal(videoFrameAt(-1, 30, 195), 0);
  assert.equal(videoFrameAt(1, 30, 0), -1);
  assert.equal(videoFrameAt(1, 0, 10), -1);
});

test("the assembly readout reports the render camera and landed objects", () => {
  const readout = assemblyReadout(
    { elevationDeg: 14.04, azimuthDeg: 31.96, distanceCm: 162, landed: 3 },
    6,
    55,
    2.8,
  );
  assert.deepEqual(readout, {
    objects: "3/6",
    optics: "55 mm · f/2.8",
    distanceM: "1.62",
    elevation: "14.0°",
    azimuth: "32.0°",
  });
});

test("the assembly ends with every object solid", () => {
  assert.ok(ASSEMBLY.cameras.length >= 2);
  assert.ok(ASSEMBLY.fps > 0);
  assert.equal(ASSEMBLY.cameras[0]?.landed, 0);
  assert.equal(ASSEMBLY.cameras.at(-1)?.landed, ASSEMBLY.objects.length);
  const landed = ASSEMBLY.cameras.map((c) => c.landed);
  assert.deepEqual(
    landed,
    [...landed].sort((a, b) => a - b),
    "objects never un-land",
  );
  assert.match(ASSEMBLY.voidColor, /^#[0-9a-f]{6}$/);
});
