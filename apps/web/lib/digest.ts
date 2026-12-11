import { changeLog, type LogEntry } from "./change-log";
import { classPlural, countOf, formatClock, formatInterval } from "./format";
import { oneDay } from "./moment-diff";
import { movesPerClass, type SessionMoves } from "./moves";
import type { PhotoRef } from "./schemas";
import type { Lane } from "./timeline";

/*
 * A short, template-written summary of one session (no language model):
 *
 *   "10 photos, taken between 9:00 and 9:54 am, Dec 1 (UTC−5). Started with
 *    2 cups, a fork, a glass, a knife and a plate. 3 changes: a cup taken away
 *    (9:12–9:18 am), a spoon put down (9:30–9:36 am), a knife taken away
 *    (9:42–9:48 am). Ended with a cup, a fork, a glass, a plate and a spoon."
 *
 * Every number comes from the lanes (confirmed counts) and the change log.
 * Each change is given as its interval, never a single time. The day and time
 * zone are stated once, in the first sentence; when the session spans more
 * than one day or offset, each interval is written out in full instead.
 */

/** How many changes the digest names before saying "and N more". */
export const DIGEST_MAX_LISTED_CHANGES = 5;
/** How many classes the moves sentence names before saying "and N more classes". */
export const DIGEST_MAX_LISTED_MOVE_CLASSES = 3;

/** "a cup", "an egg", "2 cups". */
function amountOf(count: number, className: string): string {
  if (count !== 1) return countOf(count, className);
  return `${/^[aeiou]/i.test(className) ? "an" : "a"} ${className}`;
}

/** "a, b and c". */
function joinAnd(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The confirmed counts at one photo, as "2 cups, a fork and a plate". */
export function countsInWords(lanes: Lane[], index: number): string {
  const present = lanes
    .filter((lane) => (lane.counts[index] ?? 0) > 0)
    .map((lane) => amountOf(lane.counts[index], lane.className));
  return present.length ? joinAnd(present) : "nothing confirmed";
}

/** "a cup taken away", "2 cups put down". */
function changePhrase(entry: LogEntry): string {
  const { class_name: name, count_before, count_after } = entry.change.change;
  const amount = Math.abs(count_after - count_before);
  const verb =
    entry.change.change.change === "added" ? "put down" : "taken away";
  return `${amount === 1 ? amountOf(1, name) : `${amount} ${classPlural(name)}`} ${verb}`;
}

/**
 * A change's interval in short form, "9:12–9:18 am", for sessions on one day
 * in one offset (stated once at the top). Otherwise the full interval.
 */
function spanText(entry: LogEntry, short: boolean): string {
  const after = entry.change.change.happened_after?.captured_at ?? null;
  const by = entry.change.change.happened_by.captured_at;
  if (!short) return formatInterval(after, by);
  const end = formatClock(by, true);
  if (after === null) return `before ${end}`;
  const start = formatClock(after, true);
  const sameHalf = start.slice(-2) === end.slice(-2);
  return `${sameHalf ? start.slice(0, -3) : start}–${end}`;
}

function photosSentence(photos: PhotoRef[]): string {
  const first = photos[0];
  const last = photos[photos.length - 1];
  if (photos.length === 1) {
    return `1 photo, taken ${formatInterval(null, first.captured_at).replace(/^before /, "at ")}.`;
  }
  return `${photos.length} photos, taken ${formatInterval(first.captured_at, last.captured_at)}.`;
}

function changesSentence(
  entries: LogEntry[],
  short: boolean,
  maxListed: number,
): string {
  if (entries.length === 0)
    return "No confirmed count changed after the first photo.";
  const listed = entries
    .slice(0, maxListed)
    .map((entry) => `${changePhrase(entry)} (${spanText(entry, short)})`);
  const rest = entries.length - listed.length;
  const items = rest > 0 ? [...listed, `${rest} more`] : listed;
  const count = entries.length === 1 ? "1 change" : `${entries.length} changes`;
  return `${count}: ${joinAnd(items)}.`;
}

/**
 * The session digest as sentences, in reading order. `photos` must be the
 * session's photos (at least one) and `lanes` built from them.
 */
export function sessionDigest(
  photos: PhotoRef[],
  lanes: Lane[],
  maxListed: number = DIGEST_MAX_LISTED_CHANGES,
): string[] {
  if (photos.length === 0) return ["No photos in this session."];
  const entries = changeLog(lanes, photos);
  const sentences = [
    photosSentence(photos),
    `${photos.length === 1 ? "It shows" : "Started with"} ${countsInWords(lanes, 0)}.`,
  ];
  if (photos.length > 1) {
    sentences.push(changesSentence(entries, oneDay(photos), maxListed));
    if (entries.length > 0) {
      sentences.push(`Ended with ${countsInWords(lanes, photos.length - 1)}.`);
    }
  }
  return sentences;
}

/**
 * The session's moves in one sentence, by class ("spoons 11 times"), never
 * as one object's travels. Null when the moves could not be loaded: the
 * digest then says nothing about them rather than guess.
 */
export function movesSentence(
  moves: SessionMoves | null,
  maxClasses: number = DIGEST_MAX_LISTED_MOVE_CLASSES,
): string | null {
  if (moves === null) return null;
  if (moves.status === "not_recorded") return "Moves were not recorded.";
  if (moves.moves.length === 0)
    return "No move was recorded between photos that could be lined up.";
  const perClass = movesPerClass(moves.moves);
  const listed = perClass
    .slice(0, maxClasses)
    .map(({ className, count }) =>
      count === 1
        ? amountOf(1, className) + (moves.moves.length === 1 ? "" : " once")
        : `${classPlural(className)} ${count} times`,
    );
  const rest = perClass.length - listed.length;
  const items =
    rest > 0
      ? [...listed, rest === 1 ? "1 more class" : `${rest} more classes`]
      : listed;
  const total =
    moves.moves.length === 1 ? "1 move" : `${moves.moves.length} moves`;
  return `${total} recorded: ${joinAnd(items)}.`;
}
