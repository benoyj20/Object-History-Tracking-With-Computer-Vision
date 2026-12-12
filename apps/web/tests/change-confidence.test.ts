import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  LIKELY_DETECTOR_ERROR_BELOW,
  changeConfidenceSchema,
  confidenceByChange,
  confidenceKey,
  confidenceLevel,
  confidencePhrase,
  detectorErrorLabel,
  isLikelyDetectorError,
  isNearCertain,
  leastSureFirst,
  percentText,
  type ChangeConfidenceEntry,
} from "../lib/change-confidence";
import { eventsSchema } from "../lib/schemas";

const FIXTURES = join(import.meta.dirname, "fixtures");

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
}

const confidence = changeConfidenceSchema.parse(
  fixture("change-confidence.json"),
);
const events = eventsSchema.parse(fixture("events-session.json"));

function withProbability(
  entry: ChangeConfidenceEntry,
  probability_real: number,
): ChangeConfidenceEntry {
  return { ...entry, probability_real };
}

test("every recorded change finds its estimate, and only those", () => {
  const byKey = confidenceByChange(confidence.changes);
  const changes = events.events.filter(
    (e) => e.change !== "present_at_first_photo",
  );
  assert.equal(byKey.size, changes.length);
  for (const change of changes) {
    assert.ok(byKey.has(confidenceKey(change)), confidenceKey(change));
  }
  const atStart = events.events.find(
    (e) => e.change === "present_at_first_photo",
  );
  assert.ok(atStart);
  assert.equal(byKey.has(confidenceKey(atStart)), false);
});

test("the demo's clean changes read as confident estimates", () => {
  for (const entry of confidence.changes) {
    assert.equal(isLikelyDetectorError(entry), false);
    assert.match(
      confidencePhrase(entry),
      /likely it really happened \(estimate\)$/,
    );
  }
});

test("percentages are rounded and never claim certainty", () => {
  assert.equal(percentText(0.9712), "about 97%");
  assert.equal(percentText(0.2), "about 20%");
  assert.equal(percentText(0.9999), "over 99%");
  assert.equal(percentText(1), "over 99%");
  assert.equal(percentText(0.004), "under 1%");
  assert.equal(percentText(0), "under 1%");
});

test("a low estimate is worded as a likely detector error", () => {
  const removed = confidence.changes.find((e) => e.change === "removed");
  const added = confidence.changes.find((e) => e.change === "added");
  assert.ok(removed && added);

  const lowRemoved = withProbability(removed, 0.2);
  assert.equal(isLikelyDetectorError(lowRemoved), true);
  assert.equal(
    confidencePhrase(lowRemoved),
    "About 20% likely it really happened (estimate)",
  );
  assert.equal(detectorErrorLabel(lowRemoved), "Possibly a missed detection");

  const lowAdded = withProbability(added, 0.05);
  assert.equal(
    detectorErrorLabel(lowAdded),
    "Possibly a missed or doubled detection",
  );
  assert.match(confidencePhrase(lowAdded), /^About 5% likely/);

  assert.equal(
    confidencePhrase(withProbability(removed, 0.97)),
    "About 97% likely it really happened (estimate)",
  );
});

test("the threshold itself counts as more likely real than not", () => {
  const entry = withProbability(
    confidence.changes[0],
    LIKELY_DETECTOR_ERROR_BELOW,
  );
  assert.equal(isLikelyDetectorError(entry), false);
});

test("an estimate outside 0..1 is a contract mismatch", () => {
  const broken = structuredClone(fixture("change-confidence.json")) as {
    changes: { probability_real: number }[];
  };
  broken.changes[0].probability_real = 1.2;
  assert.equal(changeConfidenceSchema.safeParse(broken).success, false);
});

test("the confidence bar is the estimate, amber below the error line", () => {
  const entry = confidence.changes[0];
  assert.ok(entry, "the fixture has changes");
  assert.equal(confidenceLevel(null), null);

  const sure = confidenceLevel(withProbability(entry, 0.973));
  assert.deepEqual(sure, { share: 0.97, low: false });

  const doubtful = confidenceLevel(
    withProbability(entry, LIKELY_DETECTOR_ERROR_BELOW - 0.01),
  );
  assert.equal(doubtful?.low, true);

  // Never drawn as empty or full: the model is never certain.
  assert.equal(confidenceLevel(withProbability(entry, 0))?.share, 0.01);
  assert.equal(confidenceLevel(withProbability(entry, 1))?.share, 0.99);
});

test("near certain is what reads as 99% or more, so worded ones read 98% or less", () => {
  const at = (probability_real: number) =>
    ({ probability_real }) as ChangeConfidenceEntry;
  assert.equal(isNearCertain(at(0.9999)), true);
  assert.equal(percentText(0.9999), "over 99%");
  assert.equal(isNearCertain(at(0.99)), true);
  assert.equal(percentText(0.99), "about 99%");
  assert.equal(isNearCertain(at(0.985)), true);
  assert.equal(isNearCertain(at(0.984)), false);
  assert.equal(percentText(0.984), "about 98%");
  assert.equal(isNearCertain(at(0.2)), false);
});

test("least sure first: lowest estimate first, ties by time, unknown last", () => {
  const at = (probability_real: number) =>
    ({ probability_real }) as ChangeConfidenceEntry;
  const estimates = new Map([
    ["a", at(0.9)],
    ["b", at(0.02)],
    ["d", at(0.9)],
    ["e", at(0.4)],
  ]);
  assert.deepEqual(
    leastSureFirst(["a", "b", "c", "d", "e"], (id) => estimates.get(id)),
    ["b", "e", "a", "d", "c"],
  );
});
