import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chooseStills,
  illustrativeTrace,
  KEEP_EVERY_SECONDS,
  READS_PER_SECOND,
  STILL_MOTION_SHARE,
} from "../lib/video-story";

const STILL = STILL_MOTION_SHARE / 4;
const MOVING = 0.2;

/** Readings for `seconds` of video, moving where `moving(at)` says. */
function readings(seconds: number, moving: (at: number) => boolean) {
  return Array.from({ length: seconds * READS_PER_SECOND + 1 }, (_, i) =>
    moving(i / READS_PER_SECOND) ? MOVING : STILL,
  );
}

const kept = (seconds: number, moving: (at: number) => boolean) =>
  chooseStills(readings(seconds, moving))
    .filter((c) => c.kept)
    .map((c) => c.atSeconds);

test("nothing is kept until a full still second has passed", () => {
  assert.deepEqual(kept(4, () => false)[0], 1);
  // Motion up to 2 s: the first settled candidate is a second later.
  assert.deepEqual(kept(5, (at) => at <= 2)[0], 3);
});

test("a still run keeps its first frame, one every ten seconds, and its last", () => {
  assert.deepEqual(
    kept(25, () => false),
    [1, 1 + KEEP_EVERY_SECONDS, 1 + 2 * KEEP_EVERY_SECONDS, 25],
  );
});

test("a short still moment between two motions keeps its first and last frame", () => {
  // Still from 3 s to 5 s: settled from 4 s, and its last still candidate is 5 s.
  const frames = kept(8, (at) => at < 3 || at > 5);
  assert.deepEqual(frames, [4, 5]);
});

test("motion inside a run ends it, and the next run starts afresh", () => {
  const frames = kept(12, (at) => at > 4 && at < 6);
  assert.deepEqual(frames, [1, 4, 7, 12]);
});

test("the illustration keeps frames only where the picture is still", () => {
  // Including each run's last frame, just before the hands arrive.
  const trace = illustrativeTrace();
  const chosen = chooseStills(trace);
  const keptFrames = chosen.filter((c) => c.kept);
  assert.ok(keptFrames.length >= 8);
  for (const frame of keptFrames) {
    const reading = Math.round(frame.atSeconds * READS_PER_SECOND);
    assert.ok((trace[reading] ?? 1) < STILL_MOTION_SHARE);
  }
  // Every still stretch between the hands keeps a before and an after.
  for (const [from, to] of [
    [3.5, 13.9],
    [19.5, 29.9],
    [34.4, 46.4],
  ] as const) {
    const inside = keptFrames.filter(
      (c) => c.atSeconds >= from && c.atSeconds <= to,
    );
    assert.ok(inside.length >= 2, `${from}–${to}: ${inside.length}`);
  }
});
