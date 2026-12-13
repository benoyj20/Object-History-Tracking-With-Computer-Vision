import assert from "node:assert/strict";
import test from "node:test";
import { csvCell, historyCsv, HISTORY_CSV_COLUMNS } from "../lib/history-csv";
import type { Move, SessionMoves } from "../lib/moves";
import type { CountChange, PhotoRef } from "../lib/schemas";

const SESSION = "2026-12-01-0900";
const photo = (n: number, at: string): PhotoRef => ({
  photo_id: `${SESSION}/p${n}.jpg`,
  session_id: SESSION,
  captured_at: at,
});
const PHOTOS = [
  photo(0, "2026-12-01T09:00:00-05:00"),
  photo(1, "2026-12-01T09:06:00-05:00"),
  photo(2, "2026-12-01T09:12:00-05:00"),
];

const CHANGES: CountChange[] = [
  {
    session_id: SESSION,
    class_name: "cup",
    change: "removed",
    count_before: 2,
    count_after: 1,
    happened_after: PHOTOS[1],
    happened_by: PHOTOS[2],
  },
  {
    session_id: SESSION,
    class_name: "cup",
    change: "present_at_first_photo",
    count_before: 0,
    count_after: 2,
    happened_after: null,
    happened_by: PHOTOS[0],
  },
];

const MOVE: Move = {
  class_name: "glass",
  before: {
    photo: PHOTOS[0],
    photo_index: 0,
    box: 0,
    label: "glass 1",
    position: { left: 0.05, top: 0.05, right: 0.15, bottom: 0.2 },
  },
  after: {
    photo: PHOTOS[1],
    photo_index: 1,
    box: 2,
    label: "glass 1",
    position: { left: 0.8, top: 0.75, right: 0.9, bottom: 0.95 },
  },
  distance_long_sides: 0.75,
};

const recorded = (moves: Move[]): SessionMoves => ({
  session_id: SESSION,
  status: "recorded",
  tracker_run_id: 7,
  min_move_distance: 0.08,
  camera: "fixed",
  moves,
});

function rows(csv: string): string[][] {
  assert.ok(csv.endsWith("\r\n"), "RFC 4180 rows end with CRLF");
  return csv
    .slice(0, -2)
    .split("\r\n")
    .map((line) => line.split(","));
}

test("one row per change and move, by when it happened, with its interval", () => {
  const [header, ...body] = rows(
    historyCsv(SESSION, CHANGES, recorded([MOVE]), PHOTOS),
  );
  assert.deepEqual(header, [...HISTORY_CSV_COLUMNS]);
  assert.deepEqual(body, [
    // Already there: placed at an unknown time, so no "after" photo.
    // Its count before is unknown, not 0.
    [
      SESSION,
      "present_at_first_photo",
      "cup",
      "",
      "2",
      "",
      "2026-12-01 09:00:00",
      "UTC-05:00",
      "",
      "1",
      "",
      "",
      "",
    ],
    [
      SESSION,
      "moved",
      "glass",
      "",
      "",
      "2026-12-01 09:00:00",
      "2026-12-01 09:06:00",
      "UTC-05:00",
      "1",
      "2",
      "top left",
      "bottom right",
      "75",
    ],
    [
      SESSION,
      "removed",
      "cup",
      "2",
      "1",
      "2026-12-01 09:06:00",
      "2026-12-01 09:12:00",
      "UTC-05:00",
      "2",
      "3",
      "",
      "",
      "",
    ],
  ]);
});

test("moves that were not recorded are marked, never left out silently", () => {
  for (const moves of [
    {
      session_id: SESSION,
      status: "not_recorded",
      tracker_run_id: null,
      min_move_distance: null,
      camera: null,
      moves: [],
    } satisfies SessionMoves,
    null,
  ]) {
    const body = rows(historyCsv(SESSION, [], moves, PHOTOS)).slice(1);
    assert.deepEqual(
      body.map((row) => row[1]),
      [moves === null ? "moves_not_loaded" : "moves_not_recorded"],
    );
  }
  // Recorded with none: no marker, since no move was recorded.
  assert.equal(rows(historyCsv(SESSION, [], recorded([]), PHOTOS)).length, 1);
});

test("cells are quoted when needed and cannot start a spreadsheet formula", () => {
  assert.equal(csvCell("cup"), "cup");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(2), "2");
  assert.equal(csvCell('a "b", c'), '"a ""b"", c"');
  assert.equal(csvCell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assert.equal(csvCell("@sum"), "'@sum");
});

test("a cut-off list of changes is marked, so the file never looks complete", () => {
  const body = rows(
    historyCsv(SESSION, CHANGES, recorded([]), PHOTOS, {
      changesTruncated: true,
    }),
  ).slice(1);
  assert.deepEqual(body.at(-1)?.slice(0, 2), [SESSION, "changes_truncated"]);
});

test("times are plain local times a spreadsheet reads, with their offset", () => {
  const dst: PhotoRef[] = [
    photo(0, "2026-11-01T01:58:00.722000-04:00"),
    photo(1, "2026-11-01T01:04:00-05:00"),
  ];
  const move: Move = {
    ...MOVE,
    before: { ...MOVE.before, photo: dst[0] },
    after: { ...MOVE.after, photo: dst[1] },
    distance_long_sides: 0.3184,
  };
  const [, row] = rows(historyCsv(SESSION, [], recorded([move]), dst));
  const cell = (name: string) =>
    row[
      HISTORY_CSV_COLUMNS.indexOf(name as (typeof HISTORY_CSV_COLUMNS)[number])
    ];
  // Fractions are kept, without trailing zeros; nothing is rounded.
  assert.equal(cell("earliest_time"), "2026-11-01 01:58:00.722");
  assert.equal(cell("latest_time"), "2026-11-01 01:04:00");
  // Across a clock change each end keeps its own offset.
  assert.equal(cell("utc_offset"), "UTC-04:00 to UTC-05:00");
  assert.equal(cell("distance_pct_of_long_side"), "31.8");
});
