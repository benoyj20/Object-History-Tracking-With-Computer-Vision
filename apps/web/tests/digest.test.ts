import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { countsInWords, movesSentence, sessionDigest } from "../lib/digest";
import { sessionMovesSchema, type SessionMoves } from "../lib/moves";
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

/** Times use a no-break space before am/pm; compare them as plain text. */
const plain = (text: string) => text.replaceAll(" ", " ");

/** A synthetic change between two of the given photos. Test-only. */
function change(
  on: PhotoRef[],
  className: string,
  kind: CountChange["change"],
  before: number,
  after: number,
  afterIndex: number | null,
  byIndex: number,
): CountChange {
  return {
    session_id: on[0].session_id,
    class_name: className,
    change: kind,
    count_before: before,
    count_after: after,
    happened_after: afterIndex === null ? null : on[afterIndex],
    happened_by: on[byIndex],
  };
}

/** Synthetic photos at the given times. Test-only. */
function photosAt(times: string[]): PhotoRef[] {
  return times.map((captured_at, i) => ({
    photo_id: `synthetic/${i}.jpg`,
    session_id: "synthetic",
    captured_at,
  }));
}

const sentences = (on: PhotoRef[], changes: CountChange[], max?: number) =>
  sessionDigest(on, buildLanes(on, changes), max).map(plain);
const digestText = (on: PhotoRef[], changes: CountChange[], max?: number) =>
  sentences(on, changes, max).join(" ");

const startOnly = events.filter((e) => e.change === "present_at_first_photo");

test("the fixture session reads as one short paragraph", () => {
  assert.equal(
    digestText(photos, events),
    "10 photos, taken between 9:00 and 9:54 am, Dec 1 (UTC−5). " +
      "Started with 2 cups, a fork, a glass, a knife and a plate. " +
      "3 changes: a cup taken away (9:12–9:18 am), a spoon put down (9:30–9:36 am) and a knife taken away (9:42–9:48 am). " +
      "Ended with a cup, a fork, a glass, a plate and a spoon.",
  );
});

test("times keep the no-break space so '9:18 am' never wraps", () => {
  const [first] = sessionDigest(photos, buildLanes(photos, events));
  assert.ok(first.includes("9:54 am"));
});

test("no changes after the first photo says so and does not repeat the counts", () => {
  assert.deepEqual(sentences(photos, startOnly), [
    "10 photos, taken between 9:00 and 9:54 am, Dec 1 (UTC−5).",
    "Started with 2 cups, a fork, a glass, a knife and a plate.",
    "No confirmed count changed after the first photo.",
  ]);
});

test("one change is singular, and several items are counted", () => {
  const one = [...startOnly, change(photos, "cup", "removed", 2, 0, 3, 4)];
  assert.deepEqual(sentences(photos, one).slice(2), [
    "1 change: 2 cups taken away (9:18–9:24 am).",
    "Ended with a fork, a glass, a knife and a plate.",
  ]);
});

test("many changes are capped with a count of the rest", () => {
  // A cup put down and taken away again, 12 times over 13 photos.
  const many = photosAt(
    Array.from(
      { length: 13 },
      (_, i) => `2026-12-01T10:${String(i * 4).padStart(2, "0")}:00-05:00`,
    ),
  );
  const changes = Array.from({ length: 12 }, (_, i) =>
    i % 2 === 0
      ? change(many, "cup", "added", 0, 1, i, i + 1)
      : change(many, "cup", "removed", 1, 0, i, i + 1),
  );
  assert.deepEqual(sentences(many, changes), [
    "13 photos, taken between 10:00 and 10:48 am, Dec 1 (UTC−5).",
    "Started with nothing confirmed.",
    "12 changes: a cup put down (10:00–10:04 am), a cup taken away (10:04–10:08 am), " +
      "a cup put down (10:08–10:12 am), a cup taken away (10:12–10:16 am), " +
      "a cup put down (10:16–10:20 am) and 7 more.",
    "Ended with nothing confirmed.",
  ]);
  assert.equal(
    sentences(many, changes, 2)[2],
    "12 changes: a cup put down (10:00–10:04 am), a cup taken away (10:04–10:08 am) and 10 more.",
  );
  // Exactly the cap: every change is named, with no "more".
  assert.doesNotMatch(sentences(many, changes.slice(0, 5))[2], /more/);
});

test("a single photo is described without a start and an end", () => {
  assert.deepEqual(sentences(photos.slice(0, 1), startOnly), [
    "1 photo, taken at 9:00 am, Dec 1 (UTC−5).",
    "It shows 2 cups, a fork, a glass, a knife and a plate.",
  ]);
});

test("a session across midnight writes each interval in full", () => {
  const overnight = photosAt([
    "2026-12-01T23:50:00-05:00",
    "2026-12-01T23:58:00-05:00",
    "2026-12-02T00:06:00-05:00",
  ]);
  assert.equal(
    digestText(overnight, [change(overnight, "egg", "added", 0, 1, 1, 2)]),
    "3 photos, taken between 11:50 pm, Dec 1 (UTC−5) and 12:06 am, Dec 2 (UTC−5). " +
      "Started with nothing confirmed. " +
      "1 change: an egg put down (between 11:58 pm, Dec 1 (UTC−5) and 12:06 am, Dec 2 (UTC−5)). " +
      "Ended with an egg.",
  );
});

test("a change with an unknown start is given only its end", () => {
  assert.equal(
    sentences(photos, [change(photos, "spoon", "added", 0, 1, null, 3)])[2],
    "1 change: a spoon put down (before 9:18 am).",
  );
});

test("an interval crossing noon keeps both halves of the day", () => {
  const noon = photosAt([
    "2026-12-01T11:58:00-05:00",
    "2026-12-01T12:04:00-05:00",
  ]);
  assert.equal(
    sentences(noon, [change(noon, "glass", "added", 0, 1, 0, 1)])[2],
    "1 change: a glass put down (11:58 am–12:04 pm).",
  );
});

test("counts in words use articles, plurals and 'and'", () => {
  const lanes = buildLanes(photos, events);
  assert.equal(
    countsInWords(lanes, 0),
    "2 cups, a fork, a glass, a knife and a plate",
  );
  assert.equal(countsInWords(lanes, 99), "nothing confirmed");
  assert.equal(countsInWords(buildLanes(photos, []), 0), "nothing confirmed");
});

test("no photos at all is stated, not summarised", () => {
  assert.deepEqual(sessionDigest([], []), ["No photos in this session."]);
});

const recordedMoves = sessionMovesSchema.parse(fixture("session-moves.json"));

/** The fixture's glass move relabelled as other classes. Test-only. */
function movesOf(...classes: string[]): SessionMoves {
  const [glass] = recordedMoves.moves;
  return {
    ...recordedMoves,
    moves: classes.map((class_name) => ({ ...glass, class_name })),
  };
}

test("one recorded move is named by its class", () => {
  assert.equal(movesSentence(recordedMoves), "1 move recorded: a glass.");
});

test("moves are counted per class, most first, then shortened", () => {
  assert.equal(
    movesSentence(
      movesOf("spoon", "knife", "spoon", "cup", "egg", "bowl", "fork", "plate"),
      3,
    ),
    "8 moves recorded: spoons 2 times, a bowl once, a cup once and 4 more classes.",
  );
});

test("one class left over is singular", () => {
  assert.equal(
    movesSentence(movesOf("spoon", "spoon", "knife", "cup", "fork"), 3),
    "5 moves recorded: spoons 2 times, a cup once, a fork once and 1 more class.",
  );
});

test("no recorded move says what it covers", () => {
  assert.equal(movesSentence(movesOf()), "No move was recorded.");
  // A run that lined photos up never compared those it could not line up.
  assert.equal(
    movesSentence({ ...movesOf(), camera: "lined_up" }),
    "No move was recorded between photos that could be lined up.",
  );
});

test("moves that were not recorded or not loaded say so or stay out", () => {
  assert.equal(
    movesSentence({
      ...recordedMoves,
      status: "not_recorded",
      tracker_run_id: null,
      min_move_distance: null,
      camera: null,
      moves: [],
    }),
    "Moves were not recorded.",
  );
  assert.equal(movesSentence(null), null);
});
