import { regionOf, type SessionMoves } from "./moves";
import type { CountChange, PhotoRef } from "./schemas";

/*
 * One session's history as CSV (RFC 4180), for a spreadsheet or a notebook:
 * every count change and every recorded move, one row each, oldest first.
 *
 * The rows keep what the page keeps. A change or move happened after one
 * photo and by the next, so each row has both times and both photo numbers,
 * never one exact time: `earliest_time` and `latest_time` are the two photos'
 * local clock times, written so a spreadsheet reads them as dates, with their
 * UTC offset in `utc_offset`. Items already there at the first photo have no
 * earliest time and no count before. Moves are per class, each region is in
 * its own photo, and the distance is a percentage of the photo's long side. When the history has no moves for the
 * session (or the page could not load them) a marker row says so, so an
 * absence of "moved" rows never reads as "nothing moved"; another marks a
 * list of changes the service cut short.
 */

export const HISTORY_CSV_COLUMNS = [
  "session_id",
  "kind",
  "class_name",
  "count_before",
  "count_after",
  "earliest_time",
  "latest_time",
  "utc_offset",
  "photo_before",
  "photo_after",
  "from_region",
  "to_region",
  "distance_pct_of_long_side",
] as const;

type Column = (typeof HISTORY_CSV_COLUMNS)[number];
type Cell = string | number | null;
type Row = Partial<Record<Column, Cell>>;

/**
 * One cell: quoted when it holds a comma, quote or line break, and a text
 * starting with = + - @ (which a spreadsheet would run as a formula)
 * prefixed with an apostrophe.
 */
export function csvCell(value: Cell): string {
  if (value === null) return "";
  let text = String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const ISO_LOCAL =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * An ISO 8601 time from the service as its local clock time
 * ("2026-10-12 16:18:50.722", the fraction kept without trailing zeros) and
 * its offset ("UTC-04:00"). A time in another shape is kept as it came.
 */
function localTime(iso: string): { local: string; offset: string | null } {
  const match = ISO_LOCAL.exec(iso);
  if (match === null) return { local: iso, offset: null };
  const [, day, clock, fraction = "", zone] = match;
  const kept = fraction.replace(/\.?0+$/, "");
  return {
    local: `${day} ${clock}${kept}`,
    offset: zone === "Z" ? "UTC+00:00" : `UTC${zone}`,
  };
}

/** The interval's times and offset; both offsets when a clock change lies between. */
function interval(
  after: string | null,
  by: string,
): Pick<Row, "earliest_time" | "latest_time" | "utc_offset"> {
  const end = localTime(by);
  const start = after === null ? null : localTime(after);
  return {
    earliest_time: start?.local ?? null,
    latest_time: end.local,
    utc_offset:
      start !== null && start.offset !== end.offset
        ? `${start.offset ?? "unknown"} to ${end.offset ?? "unknown"}`
        : end.offset,
  };
}

export function historyCsv(
  sessionId: string,
  changes: readonly CountChange[],
  /** Null when the page could not load the moves. */
  moves: SessionMoves | null,
  photos: readonly PhotoRef[],
  { changesTruncated = false }: { changesTruncated?: boolean } = {},
): string {
  const number = new Map(photos.map((p, i) => [p.photo_id, i + 1]));
  const numberOf = (photo: PhotoRef | null) =>
    photo === null ? null : (number.get(photo.photo_id) ?? null);

  const timed: { at: number; order: number; row: Row }[] = [];
  changes.forEach((change, order) =>
    timed.push({
      at: Date.parse(change.happened_by.captured_at),
      order,
      row: {
        kind: change.change,
        class_name: change.class_name,
        // Before the first photo the count is unknown, not 0.
        count_before:
          change.change === "present_at_first_photo"
            ? null
            : change.count_before,
        count_after: change.count_after,
        ...interval(
          change.happened_after?.captured_at ?? null,
          change.happened_by.captured_at,
        ),
        photo_before: numberOf(change.happened_after),
        photo_after: numberOf(change.happened_by),
      },
    }),
  );
  (moves?.status === "recorded" ? moves.moves : []).forEach((move, order) =>
    timed.push({
      at: Date.parse(move.after.photo.captured_at),
      order: changes.length + order,
      row: {
        kind: "moved",
        class_name: move.class_name,
        ...interval(
          move.before.photo.captured_at,
          move.after.photo.captured_at,
        ),
        photo_before: move.before.photo_index + 1,
        photo_after: move.after.photo_index + 1,
        from_region: regionOf(move.before.position),
        to_region: regionOf(move.after.position),
        distance_pct_of_long_side:
          Math.round(move.distance_long_sides * 1000) / 10,
      },
    }),
  );
  timed.sort((a, b) => a.at - b.at || a.order - b.order);

  const rows: Row[] = timed.map((entry) => entry.row);
  if (moves === null) rows.push({ kind: "moves_not_loaded" });
  else if (moves.status === "not_recorded")
    rows.push({ kind: "moves_not_recorded" });
  if (changesTruncated) rows.push({ kind: "changes_truncated" });

  const line = (cells: Cell[]) => `${cells.map(csvCell).join(",")}\r\n`;
  return (
    line([...HISTORY_CSV_COLUMNS]) +
    rows
      .map((row) =>
        line(
          HISTORY_CSV_COLUMNS.map((c) =>
            c === "session_id" ? sessionId : (row[c] ?? null),
          ),
        ),
      )
      .join("")
  );
}
