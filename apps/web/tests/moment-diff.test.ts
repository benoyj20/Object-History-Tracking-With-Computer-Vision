import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { detectorSawAllText } from "../lib/compare";
import {
  classDiffText,
  deltaText,
  momentDiff,
  momentRange,
  partlyNote,
  photoOptionLabel,
  unchangedText,
} from "../lib/moment-diff";
import {
  eventsSchema,
  sessionPhotosSchema,
  type CountChange,
  type PhotoRef,
} from "../lib/schemas";
import { buildLanes } from "../lib/timeline";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const photos = sessionPhotosSchema.parse(fixture("session-photos.json")).photos;
const events = eventsSchema.parse(fixture("events-session.json")).events;
const lanes = buildLanes(photos, events);

/*
 * Synthetic changes over the fixture's photos, for intervals the fixture does
 * not have (spanning several photos, or with an unknown start). Test-only.
 */
function change(
  className: string,
  kind: CountChange["change"],
  before: number,
  after: number,
  afterIndex: number | null,
  byIndex: number,
): CountChange {
  return {
    session_id: photos[0].session_id,
    class_name: className,
    change: kind,
    count_before: before,
    count_after: after,
    happened_after: afterIndex === null ? null : photos[afterIndex],
    happened_by: photos[byIndex],
  };
}

const titles = (diff: ReturnType<typeof momentDiff>) =>
  diff.changes.map((c) => c.entry.title);

test("whole session: net differences, unchanged classes, changes oldest first", () => {
  const diff = momentDiff(photos, lanes, 0, 9);
  assert.equal(diff.same, false);
  assert.equal(diff.reversed, false);
  assert.deepEqual(diff.changed.map(classDiffText), [
    "Cups: 2 → 1 (−1)",
    "Knives: 1 → 0 (−1)",
    "Spoons: 0 → 1 (+1)",
  ]);
  assert.equal(
    unchangedText(diff.unchanged),
    "Unchanged: 1 fork, 1 glass, 1 plate",
  );
  assert.deepEqual(titles(diff), [
    "A cup was taken away",
    "A spoon was put down",
    "A knife was taken away",
  ]);
  assert.ok(diff.changes.every((c) => c.fit === "within"));
  assert.deepEqual(
    diff.changes.map((c) => c.entry.change.byIndex),
    [3, 6, 8],
  );
});

test("the same photo has no changes and no differences", () => {
  const diff = momentDiff(photos, lanes, 4, 4);
  assert.equal(diff.same, true);
  assert.deepEqual(diff.changes, []);
  assert.deepEqual(diff.changed, []);
  assert.equal(
    unchangedText(diff.unchanged),
    "Unchanged: 1 cup, 1 fork, 1 glass, 1 knife, 1 plate",
  );
});

test("a reversed pair is compared in time order and marked", () => {
  const reversed = momentDiff(photos, lanes, 7, 3);
  const forward = momentDiff(photos, lanes, 3, 7);
  assert.equal(reversed.reversed, true);
  assert.equal(forward.reversed, false);
  assert.deepEqual([reversed.earlier, reversed.later], [3, 7]);
  assert.deepEqual(
    { ...reversed, reversed: false },
    forward,
    "only the reversed flag differs",
  );
  assert.deepEqual(reversed.changed.map(classDiffText), ["Spoons: 0 → 1 (+1)"]);
  assert.deepEqual(momentRange(2, 2), {
    earlier: 2,
    later: 2,
    reversed: false,
    same: true,
  });
});

test("range edges: a change confirmed at From is outside, at To is inside", () => {
  // The cup was taken away between photo 3 (index 2) and photo 4 (index 3).
  assert.deepEqual(titles(momentDiff(photos, lanes, 3, 6)), [
    "A spoon was put down",
  ]);
  assert.deepEqual(titles(momentDiff(photos, lanes, 2, 3)), [
    "A cup was taken away",
  ]);
  // Ending on the photo before the change leaves it out.
  assert.deepEqual(titles(momentDiff(photos, lanes, 0, 2)), []);
  assert.deepEqual(momentDiff(photos, lanes, 0, 2).changed, []);
  // The starting state is never listed as a change.
  assert.deepEqual(titles(momentDiff(photos, lanes, 0, 1)), []);
});

test("indexes outside the session are clamped to it", () => {
  const diff = momentDiff(photos, lanes, -3, 99);
  assert.deepEqual([diff.earlier, diff.later], [0, 9]);
});

test("an interval straddling From or To is only partly in the range", () => {
  // A cup taken away after photo 3 (index 2) and confirmed by photo 6 (index 5).
  const wide = buildLanes(photos, [
    change("cup", "present_at_first_photo", 0, 1, null, 0),
    change("cup", "removed", 1, 0, 2, 5),
  ]);

  const startsBefore = momentDiff(photos, wide, 3, 7);
  assert.equal(startsBefore.changes.length, 1);
  const [early] = startsBefore.changes;
  assert.deepEqual(
    [early.fit, early.mayStartBefore, early.confirmedAfter],
    ["partly", true, false],
  );
  // Confirmed inside the range, so it is in the counts.
  assert.deepEqual(startsBefore.changed.map(classDiffText), [
    "Cups: 1 → 0 (−1)",
  ]);
  assert.equal(
    partlyNote(early, startsBefore),
    "Partly in this range: it may have happened before photo 4.",
  );

  const endsAfter = momentDiff(photos, wide, 1, 4);
  const [late] = endsAfter.changes;
  assert.deepEqual(
    [late.fit, late.mayStartBefore, late.confirmedAfter],
    ["partly", false, true],
  );
  // Not confirmed by To, so To's count does not include it, and the list says so.
  assert.deepEqual(endsAfter.changed, []);
  assert.equal(unchangedText(endsAfter.unchanged), "Unchanged: 1 cup");
  assert.equal(
    partlyNote(late, endsAfter),
    "Partly in this range: it may have happened after photo 5; it was confirmed only at photo 6, so photo 5's count does not include it.",
  );

  const both = momentDiff(photos, wide, 3, 4);
  assert.deepEqual(
    [both.changes[0].mayStartBefore, both.changes[0].confirmedAfter],
    [true, true],
  );
  assert.match(
    partlyNote(both.changes[0], both) ?? "",
    /before photo 4, and it may have happened after photo 5/,
  );

  // Touching the interval's ends is not overlapping it.
  assert.deepEqual(titles(momentDiff(photos, wide, 5, 9)), []);
  assert.deepEqual(titles(momentDiff(photos, wide, 0, 2)), []);
  // Fully inside.
  const inside = momentDiff(photos, wide, 2, 5);
  assert.equal(inside.changes[0].fit, "within");
  assert.equal(partlyNote(inside.changes[0], inside), null);
});

test("a change with an unknown start may have happened before From", () => {
  const unknown = buildLanes(photos, [change("spoon", "added", 0, 1, null, 4)]);
  const diff = momentDiff(photos, unknown, 1, 6);
  assert.equal(diff.changes[0].fit, "partly");
  assert.equal(
    partlyNote(diff.changes[0], diff),
    "Partly in this range: its start is unknown, so it may have happened before photo 2.",
  );
  assert.deepEqual(diff.changed.map(classDiffText), ["Spoons: 0 → 1 (+1)"]);
});

test("a class that changed and changed back is shown, not called unchanged", () => {
  const roundTrip = buildLanes(photos, [
    change("plate", "present_at_first_photo", 0, 1, null, 0),
    change("spoon", "added", 0, 1, 2, 3),
    change("spoon", "removed", 1, 0, 5, 6),
  ]);
  const diff = momentDiff(photos, roundTrip, 0, 9);
  assert.deepEqual(diff.changed, [
    { className: "spoon", from: 0, to: 0, delta: 0, countedChanges: 2 },
  ]);
  assert.equal(classDiffText(diff.changed[0]), "Spoons: 0 → 0 (no net change)");
  assert.equal(unchangedText(diff.unchanged), "Unchanged: 1 plate");
  // A class absent at both photos with nothing between is not mentioned.
  const quiet = momentDiff(photos, roundTrip, 0, 1);
  assert.deepEqual(quiet.changed, []);
  assert.deepEqual(
    quiet.unchanged.map((d) => d.className),
    ["plate"],
  );
});

test("a session with no confirmed objects compares to nothing", () => {
  const diff = momentDiff(photos, buildLanes(photos, []), 0, 9);
  assert.deepEqual([diff.changed, diff.unchanged, diff.changes], [[], [], []]);
  assert.equal(unchangedText(diff.unchanged), null);
});

test("delta and class wording", () => {
  assert.equal(deltaText(2), "+2");
  assert.equal(deltaText(-3), "−3");
  assert.equal(deltaText(0), "no net change");
  assert.equal(
    classDiffText({
      className: "glass",
      from: 1,
      to: 3,
      delta: 2,
      countedChanges: 1,
    }),
    "Glasses: 1 → 3 (+2)",
  );
});

/** Times use a no-break space before am/pm; compare them as plain text. */
const plain = (text: string) => text.replaceAll(" ", " ");

test("picker labels name the photo and its time, with the day across days", () => {
  assert.equal(plain(photoOptionLabel(photos, 2)), "Photo 3 · 9:12 am");
  assert.equal(photoOptionLabel(photos, 42), "Photo 43");
  const overnight: PhotoRef[] = [
    { ...photos[0], captured_at: "2026-12-01T23:55:00-05:00" },
    { ...photos[1], captured_at: "2026-12-02T00:01:30-05:00" },
  ];
  // Another photo has seconds, so this one shows its :00 rather than
  // reading as rounded to the minute.
  assert.equal(
    plain(photoOptionLabel(overnight, 0)),
    "Photo 1 · 11:55:00 pm, Dec 1",
  );
  assert.equal(
    plain(photoOptionLabel(overnight, 1)),
    "Photo 2 · 12:01:30 am, Dec 2",
  );
});

test("the two-photo dialog describes every class's boxes when unfocused", () => {
  const box = { left: 0.1, top: 0.1, right: 0.2, bottom: 0.2 };
  const seen = (label: string, class_name: string) => ({
    label,
    class_name,
    confidence: 0.9,
    box,
    region: "middle",
    nearest: [],
  });
  assert.equal(
    detectorSawAllText([
      seen("fork 1", "fork"),
      seen("cup 1", "cup"),
      seen("cup 2", "cup"),
    ]),
    "Detector saw 2 cups, 1 fork",
  );
  assert.equal(detectorSawAllText([]), "Detector saw nothing");
});
