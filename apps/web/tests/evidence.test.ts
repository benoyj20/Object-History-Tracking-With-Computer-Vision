import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  classPhotos,
  describeEvidence,
  evidencePhotos,
  MAX_EVIDENCE_PHOTOS,
} from "../lib/evidence";
import { askResponseSchema, type Evidence } from "../lib/schemas";

const answer = askResponseSchema.parse(
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, "fixtures", "ask-answered.json"),
      "utf8",
    ),
  ),
);

const SESSION = "2026-12-01-0900";

function latest(at: string, session: string = SESSION): Evidence {
  return {
    tool: "latest_snapshot",
    arguments: {},
    result: { session_id: session, photo_at: at },
    is_error: false,
  };
}

test("a counts lookup names its photo with the lookup's title", () => {
  const { photos, more } = evidencePhotos(answer.evidence);
  assert.equal(more, 0);
  assert.equal(photos.length, 1);
  assert.equal(photos[0].session, SESSION);
  assert.equal(photos[0].at, "2026-12-01T09:18:00-05:00");
  assert.match(photos[0].title, /^Counts at 9:20/);
});

test("photos are de-duplicated by session and instant, in lookup order", () => {
  const { photos } = evidencePhotos([
    latest("2026-12-01T09:24:00-05:00"),
    ...answer.evidence,
    // The same instant written in UTC is the same photo.
    latest("2026-12-01T14:24:00Z"),
    // The same clock time in another session is another photo.
    latest("2026-12-01T09:24:00-05:00", "2026-12-01-0901"),
  ]);
  assert.deepEqual(
    photos.map((photo) => [photo.session, photo.at, photo.title]),
    [
      [SESSION, "2026-12-01T09:24:00-05:00", "Latest photo"],
      [SESSION, "2026-12-01T09:18:00-05:00", photos[1].title],
      ["2026-12-01-0901", "2026-12-01T09:24:00-05:00", "Latest photo"],
    ],
  );
  assert.match(photos[1].title, /^Counts at/);
});

test("rejected lookups and lookups without a photo are left out", () => {
  const { photos, more } = evidencePhotos([
    {
      tool: "latest_snapshot",
      arguments: {},
      // Looks like a photo, but the service refused the lookup.
      result: { session_id: SESSION, photo_at: "2026-12-01T09:30:00-05:00" },
      is_error: true,
    },
    {
      tool: "list_sessions",
      arguments: {},
      result: { sessions: [] },
      is_error: false,
    },
    {
      tool: "counts_at",
      arguments: { at: null },
      result: { as_of_photo: null, counts: {} },
      is_error: false,
    },
    // An unsafe session ID is never offered as a photo.
    latest("2026-12-01T09:30:00-05:00", "../etc"),
  ]);
  assert.deepEqual(photos, []);
  assert.equal(more, 0);
  assert.deepEqual(evidencePhotos([]), { photos: [], more: 0 });
});

test("the row is capped, counting the distinct photos left out", () => {
  const evidence = [0, 6, 12, 18, 24, 30, 30].map((minute) =>
    latest(`2026-12-01T09:${String(minute).padStart(2, "0")}:00-05:00`),
  );
  const { photos, more } = evidencePhotos(evidence);
  assert.equal(photos.length, MAX_EVIDENCE_PHOTOS);
  assert.equal(MAX_EVIDENCE_PHOTOS, 4);
  assert.deepEqual(
    photos.map((photo) => photo.at.slice(11, 16)),
    ["09:00", "09:06", "09:12", "09:18"],
  );
  // Six distinct photos (the last two lookups share one), four shown.
  assert.equal(more, 2);
  assert.equal(evidencePhotos(evidence, 6).more, 0);
});

test("a changes lookup gives one photo per change, newest first", () => {
  const change = (kind: string, after: string, by: string) => ({
    session_id: SESSION,
    class_name: "cup",
    change: kind,
    count_before: 1,
    count_after: 2,
    happened_after: after,
    happened_by: by,
  });
  const { photos } = evidencePhotos([
    {
      tool: "class_events",
      arguments: { class_name: "cup", session_id: null },
      result: {
        events: [
          { ...change("present_at_first_photo", "", ""), happened_after: null },
          change(
            "removed",
            "2026-12-01T09:12:00-05:00",
            "2026-12-01T09:18:00-05:00",
          ),
          change(
            "added",
            "2026-12-01T18:40:00-05:00",
            "2026-12-01T18:45:00-05:00",
          ),
        ],
        truncated: false,
      },
      is_error: false,
    },
  ]);
  // The answer may be about the removal, not the newest change, so both show.
  assert.deepEqual(
    photos.map((photo) => [photo.at, photo.title]),
    [
      ["2026-12-01T18:45:00-05:00", "cup put down"],
      ["2026-12-01T09:18:00-05:00", "cup taken away"],
    ],
  );
  // Each names the class its change was about, so the photo can point at it.
  assert.deepEqual(
    photos.map((photo) => photo.className),
    ["cup", "cup"],
  );
});

/** A class_moves result as the assistant's tool gives it. */
function movesLookup(
  moves: object[],
  recorded = true,
  perClass: Record<string, number> = {},
  truncated = false,
  unrecorded: string[] = [],
): Evidence {
  return {
    tool: "class_moves",
    arguments: {
      class_name: "glass",
      session_id: null,
      start: null,
      end: null,
    },
    result: recorded
      ? {
          moves_recorded: true,
          moves,
          truncated,
          moved_counts: perClass,
          ...(unrecorded.length ? { sessions_without_moves: unrecorded } : {}),
        }
      : { moves_recorded: false, moves: [], empty_reason: "not recorded" },
    is_error: false,
  };
}

const move = (
  after: string,
  by: string,
  from = "top left",
  to = "bottom right",
) => ({
  session_id: SESSION,
  class_name: "glass",
  from_region: from,
  to_region: to,
  distance: 0.4,
  happened_after: after,
  happened_by: by,
});

test("a moves lookup gives one photo per move, newest first, where it arrived", () => {
  const { photos } = evidencePhotos([
    movesLookup(
      [
        move("2026-12-01T09:12:00-05:00", "2026-12-01T09:18:00-05:00"),
        move("2026-12-01T18:40:00-05:00", "2026-12-01T18:45:00-05:00"),
      ],
      true,
      { glass: 2 },
    ),
  ]);
  assert.deepEqual(
    photos.map((photo) => [photo.at, photo.title, photo.className]),
    [
      ["2026-12-01T18:45:00-05:00", "glass moved", "glass"],
      ["2026-12-01T09:18:00-05:00", "glass moved", "glass"],
    ],
  );
});

test("a moves lookup says how many moved and where the latest went", () => {
  const view = describeEvidence(
    movesLookup(
      [move("2026-12-01T09:12:00-05:00", "2026-12-01T09:18:00-05:00")],
      true,
      { glass: 1 },
    ),
  );
  assert.equal(view.title, "Moves (glass)");
  assert.match(
    view.detail ?? "",
    /^1 move found; latest: glass, top left → bottom right, between 9:12/,
  );
  assert.deepEqual(view.jump, {
    session: SESSION,
    at: "2026-12-01T09:18:00-05:00",
    className: "glass",
  });
});

test("a moves lookup on data without moves says whether anything moved is unknown", () => {
  const view = describeEvidence(movesLookup([], false));
  assert.equal(
    view.detail,
    "Moves were not recorded here, so whether anything moved is unknown.",
  );
  assert.equal(view.jump, null);
});

test("a moves lookup names how many sessions it could not see moves in", () => {
  assert.equal(
    describeEvidence(movesLookup([], true, {}, false, ["s1"])).detail,
    "No move recorded. Moves were not recorded for 1 session, so whether anything moved in it is unknown.",
  );
  assert.equal(
    describeEvidence(movesLookup([], true, {}, false, ["s1", "s2"])).detail,
    "No move recorded. Moves were not recorded for 2 sessions, so whether anything moved in them is unknown.",
  );
});

test("a moves lookup that found none says no move was recorded", () => {
  assert.equal(describeEvidence(movesLookup([])).detail, "No move recorded.");
});

test("every class a lookup found gets a photo, even when it shares one", () => {
  const glass = move("2026-12-01T09:12:00-05:00", "2026-12-01T09:18:00-05:00");
  const spoon = { ...glass, class_name: "spoon" };
  const pointers = classPhotos([
    movesLookup([spoon, glass], true, { glass: 1, spoon: 1 }),
  ]);
  // One photo shows both arrivals; the photo row lists it once, but both
  // classes named in the answer can still point at it.
  assert.deepEqual(
    [...pointers].map(([name, photo]) => [name, photo.at]),
    [
      ["spoon", "2026-12-01T09:18:00-05:00"],
      ["glass", "2026-12-01T09:18:00-05:00"],
    ],
  );
});

test("a cut-off moves lookup does not call its newest listed move the latest", () => {
  const view = describeEvidence(
    movesLookup(
      [move("2026-12-01T09:12:00-05:00", "2026-12-01T09:18:00-05:00")],
      true,
      { glass: 150 },
      true,
    ),
  );
  assert.match(
    view.detail ?? "",
    /^150 moves found; oldest 1 listed, the newest of them: glass, top left/,
  );
  assert.doesNotMatch(view.detail ?? "", /latest/);
});

test("a photo where several things happened names them all", () => {
  const glass = move("2026-12-01T09:12:00-05:00", "2026-12-01T09:18:00-05:00");
  const { photos } = evidencePhotos([
    movesLookup(
      [
        glass,
        { ...glass, class_name: "spoon" },
        { ...glass, class_name: "spoon" },
      ],
      true,
      { glass: 1, spoon: 2 },
    ),
  ]);
  assert.equal(photos.length, 1);
  assert.equal(photos[0].title, "glass and spoon moved");
  // It names two classes, so opening it singles out neither.
  assert.equal(photos[0].className, null);

  // A change at the same photo keeps its own verb.
  const mixed = evidencePhotos([
    movesLookup([glass, { ...glass, class_name: "spoon" }]),
    {
      tool: "class_events",
      arguments: { class_name: "cup", session_id: null },
      result: {
        events: [
          {
            session_id: SESSION,
            class_name: "cup",
            change: "added",
            count_before: 0,
            count_after: 1,
            happened_after: glass.happened_after,
            happened_by: glass.happened_by,
          },
        ],
        truncated: false,
      },
      is_error: false,
    },
  ]);
  assert.equal(mixed.photos[0].title, "glass and spoon moved; cup put down");
});
