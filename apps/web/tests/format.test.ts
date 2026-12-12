import assert from "node:assert/strict";
import test from "node:test";
import {
  capitalise,
  classPlural,
  countOf,
  formatClock,
  formatInterval,
  formatMoment,
  formatOffset,
  photoValueText,
  dayAndZone,
} from "../lib/format";

const NBSP = " ";

test("times keep the photo's own offset", () => {
  assert.equal(formatClock("2026-12-01T09:12:00-05:00"), `9:12${NBSP}am`);
  assert.equal(
    formatClock("2026-12-01T00:05:30-05:00", true),
    `12:05:30${NBSP}am`,
  );
  assert.equal(formatClock("2026-12-01T18:30:00+05:30"), `6:30${NBSP}pm`);
  assert.equal(formatOffset("-05:00"), "UTC−5");
  assert.equal(formatOffset("+05:30"), "UTC+5:30");
  assert.equal(formatOffset("Z"), "UTC");
  assert.equal(
    formatMoment("2026-12-01T09:12:00-05:00"),
    `9:12${NBSP}am, Dec${NBSP}1 (UTC−5)`,
  );
});

test("intervals are never collapsed to one time", () => {
  assert.equal(
    formatInterval("2026-12-01T09:12:00-05:00", "2026-12-01T09:18:00-05:00"),
    `between 9:12 and 9:18${NBSP}am, Dec${NBSP}1 (UTC−5)`,
  );
  assert.equal(
    formatInterval("2026-12-01T11:58:00-05:00", "2026-12-01T12:04:00-05:00"),
    `between 11:58${NBSP}am and 12:04${NBSP}pm, Dec${NBSP}1 (UTC−5)`,
  );
  assert.equal(
    formatInterval(null, "2026-12-01T09:00:00-05:00"),
    `before 9:00${NBSP}am, Dec${NBSP}1 (UTC−5)`,
  );
  assert.match(
    formatInterval("2026-11-30T23:58:00-05:00", "2026-12-01T00:04:00-05:00"),
    /^between 11:58.pm, Nov.30 \(UTC−5\) and 12:04.am, Dec.1 \(UTC−5\)$/,
  );
});

test("rejects times without an offset", () => {
  assert.throws(() => formatClock("2026-12-01T09:12:00"));
});

test("plurals and slider text", () => {
  assert.equal(classPlural("knife"), "knives");
  assert.equal(classPlural("glass"), "glasses");
  assert.equal(countOf(1, "cup"), "1 cup");
  assert.equal(countOf(2, "cup"), "2 cups");
  assert.equal(
    photoValueText(6, 10, "2026-12-01T09:36:00-05:00", 1),
    `Photo 7 of 10, 9:36${NBSP}am, Dec${NBSP}1 (UTC−5), 1 change`,
  );
  assert.equal(
    photoValueText(6, 10, "2026-12-01T09:36:00-05:00", 0, 2),
    `Photo 7 of 10, 9:36${NBSP}am, Dec${NBSP}1 (UTC−5), no changes, 2 moves`,
  );
  // Filtered to one class, the count says which.
  assert.equal(
    photoValueText(6, 10, "2026-12-01T09:36:00-05:00", 0, 1, "cup"),
    `Photo 7 of 10, 9:36${NBSP}am, Dec${NBSP}1 (UTC−5), no changes, 1 cup move`,
  );
});

test("an interval's day and zone names both zones across a clock change", () => {
  assert.equal(
    dayAndZone("2026-12-01T09:30:00-05:00", "2026-12-01T09:36:00-05:00"),
    `Dec${NBSP}1 (UTC−5)`,
  );
  assert.equal(
    dayAndZone(null, "2026-12-01T09:36:00-05:00"),
    `Dec${NBSP}1 (UTC−5)`,
  );
  assert.equal(
    dayAndZone("2026-12-01T23:58:00-05:00", "2026-12-02T00:04:00-05:00"),
    `Dec${NBSP}1 – Dec${NBSP}2 (UTC−5)`,
  );
  assert.equal(
    dayAndZone("2026-11-01T01:58:00-04:00", "2026-11-01T01:04:00-05:00"),
    `Nov${NBSP}1 (UTC−4) – Nov${NBSP}1 (UTC−5)`,
  );
  // Both the day and the zone change between the two photos.
  assert.equal(
    dayAndZone("2026-10-31T23:50:00-04:00", "2026-11-01T01:10:00-05:00"),
    `Oct${NBSP}31 (UTC−4) – Nov${NBSP}1 (UTC−5)`,
  );
});

test("capitalise raises only the first letter", () => {
  assert.equal(
    capitalise("between 2:10 and 2:25 pm"),
    "Between 2:10 and 2:25 pm",
  );
  assert.equal(capitalise("Cup"), "Cup");
  assert.equal(capitalise("é"), "É");
  assert.equal(capitalise(""), "");
});
