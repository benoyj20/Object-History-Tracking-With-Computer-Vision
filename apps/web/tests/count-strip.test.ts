import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  countChanges,
  countStrip,
  photoList,
  photoSlipNotes,
  sharedSlipReason,
  slipText,
  stripSlips,
  stripVerdict,
  type StripRow,
} from "../lib/count-strip";
import {
  eventsSchema,
  sessionDetectedCountsSchema,
  sessionPhotosSchema,
} from "../lib/schemas";
import { buildLanes } from "../lib/timeline";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const photos = sessionPhotosSchema.parse(fixture("session-photos.json")).photos;
const events = eventsSchema.parse(fixture("events-session.json")).events;
const detected = sessionDetectedCountsSchema.parse(
  fixture("session-detected-counts.json"),
).photos;

test("the demo detector agrees with the confirmed counts in every photo", () => {
  const rows = countStrip(photos, buildLanes(photos, events), detected);
  assert.deepEqual(
    rows.map((row) => row.className),
    ["cup", "fork", "glass", "knife", "plate", "spoon"],
  );
  const cup = rows.find((row) => row.className === "cup");
  assert.ok(cup);
  assert.deepEqual(cup.detected, [2, 2, 2, 1, 1, 1, 1, 1, 1, 1]);
  assert.equal(cup.max, 2);
  // The drawn photos are counted exactly, so nothing disagrees.
  for (const row of rows) assert.deepEqual(row.disagreements, []);
});

test("a missed detection shows as a disagreement, not a change", () => {
  const lanes = buildLanes(photos, events);
  const missed = detected.map((entry, i) =>
    i === 1 ? { ...entry, counts: { ...entry.counts, plate: 0 } } : entry,
  );
  const plate = countStrip(photos, lanes, missed).find(
    (row) => row.className === "plate",
  );
  assert.deepEqual(plate?.disagreements, [1]);
  assert.equal(plate?.confirmed[1], 1);
});

test("without detected counts, rows still show the confirmed counts", () => {
  const rows = countStrip(photos, buildLanes(photos, events), null);
  const cup = rows.find((row) => row.className === "cup");
  assert.equal(cup?.detected[0], null);
  assert.deepEqual(cup?.disagreements, []);
});

test("photo lists read naturally and count from 1", () => {
  assert.equal(photoList([2]), "photo 3");
  assert.equal(photoList([2, 3, 8]), "photos 3, 4 and 9");
});

const row = (detected: (number | null)[], confirmed: number[]): StripRow => {
  const disagreements = detected.flatMap((n, i) =>
    n !== null && n !== confirmed[i] ? [i] : [],
  );
  return { className: "fork", detected, confirmed, disagreements, max: 2 };
};

test("a one-photo miss is an ignored slip, said in plain words", () => {
  const slips = stripSlips(row([1, 1, 0, 1, 1], [1, 1, 1, 1, 1]));
  assert.equal(slips.length, 1);
  assert.deepEqual(slips[0], {
    className: "fork",
    first: 2,
    last: 2,
    seen: [0],
    kept: 1,
    outcome: "ignored",
  });
  assert.equal(
    slipText(slips[0]!),
    "Photo 3: the detector saw 0 forks; the history kept 1. Ignored: the new number did not hold for 2 photos in a row.",
  );
});

test("wandering counts in neighbouring photos make one slip", () => {
  const [slip] = stripSlips(row([1, 0, 2, 1], [1, 1, 1, 1]));
  assert.equal(slip?.first, 1);
  assert.equal(slip?.last, 2);
  assert.match(
    slipText(slip!),
    /^Photos 2–3: the detector saw 0 forks, then 2;/,
  );
});

test("a slip in the last photo is unconfirmed, not ignored", () => {
  const [slip] = stripSlips(row([1, 1, 1, 2], [1, 1, 1, 1]));
  assert.equal(slip?.outcome, "unconfirmed");
  assert.match(slipText(slip!), /session ended before a second photo/);
});

test("photos without detector counts never count as slips", () => {
  assert.deepEqual(stripSlips(row([1, null, 1], [1, 1, 1])), []);
});

test("the verdict says how many photos slipped and what happened", () => {
  const clean = row([1, 1, 1], [1, 1, 1]);
  assert.equal(
    stripVerdict([clean], 3, true),
    "The detector's count matched the history in all 3 photos.",
  );
  assert.equal(
    stripVerdict([row([1, 0, 1, 1], [1, 1, 1, 1])], 4, true),
    "The detector's count slipped in 1 of 4 photos. The history ignored it, so none became a change.",
  );
  assert.equal(
    stripVerdict([row([1, 0, 1, 2], [1, 1, 1, 1])], 4, true),
    "The detector's count slipped in 2 of 4 photos. The history ignored one, and one at the end of the session could not be confirmed yet.",
  );
  assert.equal(
    stripVerdict([row([1, 1, 2], [1, 1, 1])], 3, true),
    "The detector's count slipped in 1 of 3 photos. The session ended before a second photo could confirm it, so the history has not counted it.",
  );
  assert.match(stripVerdict([clean], 3, false), /could not be loaded/);
});

test("count changes mark where the history's count moved", () => {
  assert.deepEqual(
    countChanges(row([2, 2, 1, 1], [2, 2, 1, 1])),
    [0, 0, -1, 0],
  );
});

test("the photo on screen says which slips it is part of", () => {
  const fork = row([1, 0, 0, 1, 2], [1, 1, 1, 1, 1]);
  const cup: StripRow = {
    ...row([1, 1, 1, 1, 1], [1, 1, 1, 1, 1]),
    className: "cup",
  };
  // Photo 3 is the second photo of a two-photo miss.
  assert.deepEqual(photoSlipNotes([cup, fork], 2), [
    "The detector saw 0 forks in this photo; the history kept 1, because the new number did not hold for 2 photos in a row.",
  ]);
  // The last photo's slip has had no photo to confirm it.
  assert.deepEqual(photoSlipNotes([fork], 4), [
    "The detector saw 2 forks in this photo; the history kept 1, because no later photo could confirm the new number.",
  ]);
  assert.deepEqual(photoSlipNotes([cup, fork], 0), []);
  // No detector counts for a photo: nothing to say, not a slip.
  assert.deepEqual(photoSlipNotes([row([null, 1], [0, 1])], 0), []);
});

test("a slip that reaches the end gives each photo its own reason", () => {
  // Photo 3 saw 0, photo 4 (the last) saw 2: photo 3's number was not held.
  const fork = row([1, 1, 0, 2], [1, 1, 1, 1]);
  assert.deepEqual(photoSlipNotes([fork], 2), [
    "The detector saw 0 forks in this photo; the history kept 1, because the new number did not hold for 2 photos in a row.",
  ]);
  assert.deepEqual(photoSlipNotes([fork], 3), [
    "The detector saw 2 forks in this photo; the history kept 1, because no later photo could confirm the new number.",
  ]);
});

test("a reason every slip shares is said once, not on each", () => {
  const ignored = stripSlips(row([1, 0, 1, 1, 0, 1, 1], [1, 1, 1, 1, 1, 1, 1]));
  assert.equal(ignored.length, 2);
  assert.match(
    sharedSlipReason(ignored) ?? "",
    /^In each, the new number did not hold/,
  );
  assert.equal(
    slipText(ignored[0]!, false),
    "Photo 2: the detector saw 0 forks; the history kept 1.",
  );
  // One slip, or reasons that differ, keep the reason on the slip.
  assert.equal(sharedSlipReason(ignored.slice(0, 1)), null);
  const mixed = stripSlips(row([1, 0, 1, 1, 2], [1, 1, 1, 1, 1]));
  assert.equal(sharedSlipReason(mixed), null);
});
