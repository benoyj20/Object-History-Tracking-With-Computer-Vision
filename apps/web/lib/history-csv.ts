import { regionOf, type SessionMoves } from "./moves";
import type { CountChange, PhotoRef } from "./schemas";

/*
 * One session's history as CSV (RFC 4180), for a spreadsheet or a notebook:
 * every count change and every recorded move, one row each, oldest first.
 *
 * The rows keep what the page keeps. A change or move happened after one
 * photo and by the next, so each row has both times (ISO 8601 with the
 * photo's UTC offset) and both photo numbers, never one exact time; items
 * already there at the first photo have no "after" time. Moves are per class
 * and each region is in its own photo. When the history has no moves for the
 * session (or the page could not load them) a marker row says so, so an
 * absence of "moved" rows never reads as "nothing moved"; another marks a
 * list of changes the service cut short.
 */

export const HISTORY_CSV_COLUMNS = [
  "kind",
  "class_name",
  "count_before",
  "count_after",
  "happened_after",
  "happened_by",
  "photo_before",
  "photo_after",
  "from_region",
  "to_region",
  "distance_long_sides",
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

export function historyCsv(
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
        count_before: change.count_before,
        count_after: change.count_after,
        happened_after: change.happened_after?.captured_at ?? null,
        happened_by: change.happened_by.captured_at,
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
        happened_after: move.before.photo.captured_at,
        happened_by: move.after.photo.captured_at,
        photo_before: move.before.photo_index + 1,
        photo_after: move.after.photo_index + 1,
        from_region: regionOf(move.before.position),
        to_region: regionOf(move.after.position),
        distance_long_sides: move.distance_long_sides,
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
      .map((row) => line(HISTORY_CSV_COLUMNS.map((c) => row[c] ?? null)))
      .join("")
  );
}
