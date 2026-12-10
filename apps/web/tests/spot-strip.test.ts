import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  spotSchema,
  type Spot,
  type SpotPhoto,
  type SpotSide,
} from "../lib/spot";
import { spotStrip, stripIndexAt } from "../lib/spot-strip";

/*
 * The "How long here?" strip says only what the spot answer says. The base answer is
 * the recorded fixture (a cup through the demo morning session's 10 photos); each test
 * changes only what it needs.
 */

const fixture = spotSchema.parse(
  JSON.parse(
    readFileSync(join(import.meta.dirname, "fixtures", "spot.json"), "utf8"),
  ),
);

function photo(index: number): SpotPhoto {
  const minutes = String(index * 6).padStart(2, "0");
  return {
    photo: {
      photo_id: `2026-12-01-0900/${String(index + 1).padStart(6, "0")}.jpg`,
      session_id: "2026-12-01-0900",
      captured_at: `2026-12-01T09:${minutes}:00-05:00`,
    },
    photo_index: index,
  };
}

function side(
  stop: SpotSide["stop"],
  checked: number,
  notDetected: number[] = [],
  lostAt: number | null = null,
): SpotSide {
  return {
    stop,
    checked_through: photo(checked),
    not_detected: notDetected.map(photo),
    lost_at: lostAt === null ? null : photo(lostAt),
  };
}

function spot(changes: Partial<Spot>): Spot {
  return spotSchema.parse({ ...fixture, ...changes });
}

test("a cup here for the whole session fills the strip, with no placement or leaving", () => {
  const strip = spotStrip(fixture);
  assert.equal(strip.cells.length, fixture.session_photo_count);
  assert.ok(strip.cells.every((cell) => cell === "here"));
  assert.equal(strip.placed, null);
  assert.equal(strip.left, null);
  assert.equal(strip.current, fixture.photo.photo_index);
});

test("put down and taken away: empty photos either side, and both intervals", () => {
  const strip = spotStrip(
    spot({
      photo: photo(4),
      first_seen: photo(3),
      before_first: photo(2),
      last_seen: photo(6),
      after_last: photo(7),
      missed: [photo(5)],
      earlier: side("absent", 1, [2, 1]),
      later: side("absent", 8, [7, 8]),
    }),
  );
  assert.deepEqual(strip.cells, [
    "unchecked",
    "empty",
    "empty",
    "here",
    "here",
    "missed",
    "here",
    "empty",
    "empty",
    "unchecked",
  ]);
  assert.deepEqual(strip.placed, { after: 2, by: 3 });
  assert.deepEqual(strip.left, { after: 6, by: 7 });
  assert.equal(strip.current, 4);
});

test("not detected at the session's edge is not empty, and claims no interval", () => {
  const strip = spotStrip(
    spot({
      first_seen: photo(1),
      before_first: photo(0),
      earlier: side("session_edge", 0, [0]),
    }),
  );
  assert.equal(strip.cells[0], "not-detected");
  assert.equal(strip.placed, null);
});

test("a spot that could not be followed marks the photo it was lost at, nothing past it", () => {
  const strip = spotStrip(
    spot({
      last_seen: photo(5),
      after_last: photo(6),
      later: side("out_of_view", 5, [], 6),
    }),
  );
  assert.deepEqual(strip.cells.slice(5), [
    "here",
    "lost",
    "unchecked",
    "unchecked",
    "unchecked",
  ]);
  assert.equal(strip.left, null);
});

test("a point along the strip picks its photo, clamped to the ends", () => {
  assert.equal(stripIndexAt(0, 10), 0);
  assert.equal(stripIndexAt(0.55, 10), 5);
  assert.equal(stripIndexAt(1, 10), 9);
  assert.equal(stripIndexAt(-0.2, 10), 0);
  assert.equal(stripIndexAt(0.5, 0), 0);
});
