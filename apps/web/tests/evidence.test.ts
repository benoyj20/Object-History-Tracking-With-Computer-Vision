import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  citedEvidence,
  classPhotos,
  describeEvidence,
  evidencePhotos,
  MAX_EVIDENCE_PHOTOS,
} from "../lib/evidence";
import {
  askResponseSchema,
  type AnswerCheck,
  type Evidence,
} from "../lib/schemas";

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

// "How many cups were there at 4:04 pm?": the lookups returned every cup
// change of the session, but the answer rests on two photos only.
const VIDEO = "video-2026-12-09-160330-r2";
const at = (clock: string) => `2026-12-09T16:${clock}-05:00`;
const cupChange = (kind: string, after: string, by: string) => ({
  session_id: VIDEO,
  class_name: "cup",
  change: kind,
  count_before: kind === "added" ? 1 : 2,
  count_after: kind === "added" ? 2 : 1,
  happened_after: at(after),
  happened_by: at(by),
});
const cupLookups: Evidence[] = [
  {
    tool: "counts_at",
    arguments: { at: at("04:00") },
    result: {
      requested_at: at("04:00"),
      as_of_photo: { session_id: VIDEO, photo_at: at("03:57") },
      next_photo_at: at("04:04"),
      counts: { cup: 1 },
    },
    is_error: false,
  },
  {
    tool: "class_events",
    arguments: { class_name: "cup", session_id: VIDEO },
    result: {
      events: [
        cupChange("added", "03:57", "04:04"),
        cupChange("removed", "04:16", "04:21"),
        cupChange("added", "04:28", "04:33"),
        cupChange("removed", "04:36", "04:40"),
        cupChange("added", "04:42", "04:45"),
      ],
      truncated: false,
    },
    is_error: false,
  },
];
const claim = (
  kind: "time" | "interval" | "count",
  text: string,
  index: number | null,
  field: string | null,
  status: "supported" | "unsupported" = "supported",
) => ({ kind, text, status, evidence_index: index, field });
const cupCheck: AnswerCheck = {
  status: "verified",
  claims: [
    claim("time", "4:04 pm", 0, "result.requested_at"),
    claim("time", "4:03:57 pm", 0, "result.as_of_photo.photo_at"),
    claim("count", "1 cup", 0, "result.counts.cup"),
    claim(
      "interval",
      "between 4:03:57 pm and 4:04:04 pm",
      1,
      "result.events[0]",
    ),
    claim("count", "2", 1, "result.events[0].count_after"),
  ],
};

test("the photos row shows only the photos the answer's statements rest on", () => {
  const cited = citedEvidence(cupLookups, cupCheck);
  const { photos } = evidencePhotos(cupLookups, Number.MAX_SAFE_INTEGER, cited);
  assert.deepEqual(
    photos.map((photo) => photo.at),
    [at("03:57"), at("04:04")],
  );
  assert.match(photos[0].title, /^Counts at 4:04/);
  assert.equal(photos[1].title, "cup put down");
  // The word "cup" opens the change the answer is about, not the newest one.
  assert.equal(classPhotos(cupLookups, cited).get("cup")?.at, at("04:04"));
});

test("an unmatched statement adds no photo", () => {
  const check: AnswerCheck = {
    status: "unverified",
    claims: [
      claim(
        "interval",
        "between 4:03:57 pm and 4:04:04 pm",
        1,
        "result.events[0]",
      ),
      claim("time", "4:45 pm", null, null, "unsupported"),
    ],
  };
  const cited = citedEvidence(cupLookups, check);
  assert.deepEqual(
    evidencePhotos(cupLookups, 10, cited).photos.map((photo) => photo.at),
    // An interval rests on both its photos; the 4:45 pm one was never matched.
    [at("03:57"), at("04:04")],
  );
});

test("an answer the check read nothing from keeps every photo the lookups found", () => {
  const none: AnswerCheck = { status: "no_claims", claims: [] };
  assert.equal(citedEvidence(cupLookups, none), null);
  assert.equal(evidencePhotos(cupLookups, 10, null).photos.length, 6);
  // A field that is not in the lookup is no evidence either.
  const stray: AnswerCheck = {
    status: "verified",
    claims: [claim("count", "3 cups", 1, "result.events[9].count_after")],
  };
  assert.equal(citedEvidence(cupLookups, stray), null);
});

test("a count read from a photo's boxes cites that photo", () => {
  const detections: Evidence[] = [
    {
      tool: "photo_detections",
      arguments: { at: at("04:45") },
      result: {
        photo: { session_id: VIDEO, photo_at: at("04:45") },
        objects: [{ class_name: "cup" }, { class_name: "cup" }],
      },
      is_error: false,
    },
  ];
  const check: AnswerCheck = {
    status: "verified",
    claims: [claim("count", "2 cups", 0, "result.objects")],
  };
  assert.deepEqual(
    [...(citedEvidence(detections, check)?.instants ?? [])],
    [Date.parse(at("04:45"))],
  );
});

// The same question answered from the counts lookup alone: its 4:04:04 pm
// photo is only the next photo and the confirming photo of changes under way.
const countsOnly: Evidence[] = [
  {
    tool: "counts_at",
    arguments: { at: at("04:00") },
    result: {
      requested_at: at("04:00"),
      as_of_photo: { session_id: VIDEO, photo_at: at("03:57") },
      counts: { cup: 1 },
      changes_in_progress: [
        cupChange("added", "03:57", "04:04"),
        { ...cupChange("added", "03:57", "04:04"), class_name: "fork" },
      ],
      next_photo_at: at("04:04"),
    },
    is_error: false,
  },
];

test("an interval's later photo shows even when only a counts lookup names it", () => {
  const check: AnswerCheck = {
    status: "verified",
    claims: [
      claim("time", "4:04 pm on December 9", 0, "result.as_of_photo.photo_at"),
      claim("count", "1 cup", 0, "result.counts.cup"),
      claim("interval", "between 4:03:57 and 4:04:04 pm", 0, "result"),
    ],
  };
  const cited = citedEvidence(countsOnly, check);
  const { photos } = evidencePhotos(countsOnly, 10, cited);
  assert.deepEqual(
    photos.map((photo) => photo.at),
    [at("03:57"), at("04:04")],
  );
  // Titled by the change of the class the answer is about; the fork put down
  // in the same photo is not what the question was about.
  assert.equal(photos[1].title, "cup put down");
  assert.equal(classPhotos(countsOnly, cited).get("cup")?.at, at("04:04"));
  assert.equal(classPhotos(countsOnly, cited).has("fork"), false);
});

test("a cited next photo with no change of a named class is just the next photo", () => {
  const check: AnswerCheck = {
    status: "verified",
    claims: [claim("interval", "between 4:03:57 and 4:04:04 pm", 0, "result")],
  };
  const { photos } = evidencePhotos(
    countsOnly,
    10,
    citedEvidence(countsOnly, check),
  );
  assert.deepEqual(
    photos.map((photo) => [photo.at, photo.title]),
    [
      [at("03:57"), photos[0].title],
      [at("04:04"), "Next photo"],
    ],
  );
});

// "What was the knife close to?" over a whole session.
const knifeNeighbours: Evidence = {
  tool: "class_neighbours",
  arguments: { class_name: "knife", session_id: VIDEO, start: null, end: null },
  result: {
    class_name: "knife",
    session_id: VIDEO,
    photos_checked: 36,
    photos_with_class: 28,
    truncated: false,
    nearest_neighbours: [
      {
        class_name: "glass",
        nearest_in_photos: 10,
        photos_together: 20,
        first_photo: { session_id: VIDEO, photo_at: at("03:31") },
        last_photo: { session_id: VIDEO, photo_at: at("03:49") },
        positions: [{ position: "below glass in the photo", photos: 10 }],
      },
      {
        class_name: "plate",
        nearest_in_photos: 5,
        photos_together: 26,
        first_photo: { session_id: VIDEO, photo_at: at("04:25") },
        last_photo: { session_id: VIDEO, photo_at: at("05:02") },
        positions: [{ position: "right of plate", photos: 5 }],
      },
    ],
  },
  is_error: false,
};

test("a neighbours lookup says how often each class's box was nearest", () => {
  const view = describeEvidence(knifeNeighbours);
  assert.equal(view.title, "What was nearest the knife (36 photos)");
  assert.equal(
    view.detail,
    "Of 28 photos with the knife, nearest: glass in 10 and plate in 5.",
  );
  assert.equal(view.jump, null);
});

test("the photos a neighbours answer names are shown, and only those", () => {
  const check: AnswerCheck = {
    status: "verified",
    claims: [
      claim(
        "interval",
        "between 4:03:31 and 4:03:49 pm",
        0,
        "result.nearest_neighbours[0]",
      ),
      claim(
        "time",
        "4:05:02 pm",
        0,
        "result.nearest_neighbours[1].last_photo.photo_at",
      ),
    ],
  };
  const { photos } = evidencePhotos(
    [knifeNeighbours],
    10,
    citedEvidence([knifeNeighbours], check),
  );
  assert.deepEqual(
    photos.map((photo) => [photo.at, photo.title, photo.className]),
    [
      [at("03:31"), "glass nearest the knife", "knife"],
      [at("03:49"), "glass nearest the knife", "knife"],
      [at("05:02"), "plate nearest the knife", "knife"],
    ],
  );
});

// "What was missing the longest?" on Dec 9.
const glassGone = {
  session_id: VIDEO,
  class_name: "glass",
  kind: "gone",
  started: { ...cupChange("removed", "04:08", "04:17"), class_name: "glass" },
  ended: { ...cupChange("added", "04:34", "04:37"), class_name: "glass" },
  shortest_text: "17 seconds",
  longest_text: "28.5 seconds",
  could_be_longest: true,
  could_be_shortest: false,
  paired_in_order: false,
};
const durationsLookup: Evidence = {
  tool: "class_durations",
  arguments: {
    class_name: null,
    session_id: VIDEO,
    kind: "gone",
    start: null,
    end: null,
  },
  result: {
    spans: [
      glassGone,
      {
        ...glassGone,
        class_name: "spoon",
        started: {
          ...cupChange("removed", "04:21", "04:25"),
          class_name: "spoon",
        },
        ended: null,
        could_be_longest: false,
        still_at_last_photo_at: at("05:02"),
      },
      { ...glassGone, kind: "on_counter", could_be_longest: true },
    ],
    truncated: false,
  },
  is_error: false,
};

test("a durations lookup says how often things were gone and what could be longest", () => {
  const view = describeEvidence(durationsLookup);
  assert.equal(view.title, `How long things lasted (session ${VIDEO})`);
  assert.equal(
    view.detail,
    "Gone 2 times; on the counter 1 time. Gone longest could be: glass.",
  );
});

test("the photos a durations answer names are the changes that began and ended it", () => {
  const check: AnswerCheck = {
    status: "verified",
    claims: [
      claim(
        "interval",
        "between 4:04:08 and 4:04:17 pm",
        0,
        "result.spans[0].started",
      ),
      claim(
        "interval",
        "between 4:04:34 and 4:04:37 pm",
        0,
        "result.spans[0].ended",
      ),
      claim("time", "4:05:02 pm", 0, "result.spans[1].still_at_last_photo_at"),
    ],
  };
  const { photos } = evidencePhotos(
    [durationsLookup],
    10,
    citedEvidence([durationsLookup], check),
  );
  assert.deepEqual(
    photos.map((photo) => [photo.at, photo.title]),
    [
      [at("04:17"), "glass taken away"],
      [at("04:37"), "glass put down"],
      [at("05:02"), "Last photo"],
    ],
  );
});

const summaryLookup: Evidence = {
  tool: "session_summary",
  arguments: { session_id: VIDEO },
  result: {
    session_id: VIDEO,
    photo_count: 36,
    first_photo: {
      session_id: VIDEO,
      photo_at: at("03:31"),
      counts: { cup: 2 },
    },
    last_photo: {
      session_id: VIDEO,
      photo_at: at("05:02"),
      counts: { cup: 2 },
    },
    changes: 22,
    added_counts: { cup: 3 },
    removed_counts: { cup: 3 },
    most_changed: ["cup"],
    moves_recorded: true,
    moves: 0,
    moved_counts: {},
    classes_seen: ["cup"],
  },
  is_error: false,
};

test("a session summary reads as the session at a glance", () => {
  const view = describeEvidence(summaryLookup);
  assert.equal(view.title, "Session summary");
  assert.match(
    view.detail ?? "",
    /^36 photos from 4:03:31.pm.* to 4:05:02.pm.*; 22 changes; 0 moves\.$/,
  );
  assert.equal(view.jump?.at, at("05:02"));
  const unrecorded = describeEvidence({
    ...summaryLookup,
    result: {
      ...(summaryLookup.result as object),
      moves_recorded: false,
      moves: null,
    },
  });
  assert.match(unrecorded.detail ?? "", /; moves not recorded\.$/);
});

test("the first and last photo of a summary show when the answer names them", () => {
  const check: AnswerCheck = {
    status: "verified",
    claims: [
      claim("interval", "between 4:03:31 and 4:05:02 pm", 0, "result"),
      claim("count", "3 cups", 0, "result.added_counts.cup"),
    ],
  };
  const cited = citedEvidence([summaryLookup], check);
  assert.deepEqual(
    evidencePhotos([summaryLookup], 10, cited).photos.map((photo) => [
      photo.at,
      photo.title,
    ]),
    [
      [at("03:31"), "First photo"],
      [at("05:02"), "Last photo"],
    ],
  );
  assert.ok(cited?.classes.has("cup"));
});
