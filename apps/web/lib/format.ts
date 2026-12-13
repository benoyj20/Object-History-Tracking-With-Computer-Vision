/*
 * Times are shown in the offset the photo was taken in, read straight from the
 * ISO string the service sent ("2026-12-01T09:12:00-05:00"). Nothing here uses
 * the browser's or server's time zone, so server and client render the same
 * text, and a photo time is never shifted into another zone.
 */

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const ISO_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export interface LocalTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** "Z" or "+hh:mm" / "-hh:mm". */
  offset: string;
}

export function parseLocal(iso: string): LocalTime {
  const match = ISO_PATTERN.exec(iso);
  if (!match) {
    throw new Error(`not an ISO 8601 time with an offset: ${iso}`);
  }
  const [, y, mo, d, h, mi, s, offset] = match;
  return {
    year: Number(y),
    month: Number(mo),
    day: Number(d),
    hour: Number(h),
    minute: Number(mi),
    second: Number(s ?? "0"),
    offset,
  };
}

/** "UTC−5", "UTC+5:30", or "UTC". Uses a real minus sign. */
export function formatOffset(offset: string): string {
  if (offset === "Z" || offset === "+00:00" || offset === "-00:00") {
    return "UTC";
  }
  const sign = offset.startsWith("-") ? "−" : "+";
  const [hours, minutes] = offset.slice(1).split(":");
  const h = String(Number(hours));
  return minutes === "00" ? `UTC${sign}${h}` : `UTC${sign}${h}:${minutes}`;
}

/**
 * "9:12 am"; with `seconds`, "9:12:30 am" when the seconds are not zero;
 * with "always", "9:12:00 am" too (see `clockPair`).
 */
export function formatClock(
  iso: string,
  seconds: boolean | "always" = false,
): string {
  const t = parseLocal(iso);
  const suffix = t.hour < 12 ? "am" : "pm";
  const hour12 = t.hour % 12 === 0 ? 12 : t.hour % 12;
  const mm = String(t.minute).padStart(2, "0");
  const ss =
    seconds === "always" || (seconds && t.second !== 0)
      ? `:${String(t.second).padStart(2, "0")}`
      : "";
  return `${hour12}:${mm}${ss} ${suffix}`;
}

/** "Dec 1". */
export function formatDay(iso: string): string {
  const t = parseLocal(iso);
  return `${MONTHS[t.month - 1]} ${t.day}`;
}

/** Seconds for times shown together, or one after another (a session's
 * photos): on all when any has them, so a time on the whole minute
 * ("4:05:00") never reads as rounded beside "4:04:57". */
export function secondsForAll(isos: readonly string[]): true | "always" {
  return isos.some((iso) => parseLocal(iso).second !== 0) ? "always" : true;
}

/** Two times with seconds on both or on neither. */
export function clockPair(a: string, b: string): [string, string] {
  const seconds = secondsForAll([a, b]);
  return [formatClock(a, seconds), formatClock(b, seconds)];
}

/** "9:12 am, Dec 1 (UTC−5)". */
export function formatMoment(
  iso: string,
  seconds: boolean | "always" = false,
): string {
  return `${formatClock(iso, seconds)}, ${formatDay(iso)} (${formatOffset(parseLocal(iso).offset)})`;
}

function sameDay(a: string, b: string): boolean {
  const x = parseLocal(a);
  const y = parseLocal(b);
  return x.year === y.year && x.month === y.month && x.day === y.day;
}

/**
 * An interval between two photos: "between 9:12 and 9:18 am, Dec 1 (UTC−5)".
 * With no earlier photo the start is unknown: "before 9:00 am, Dec 1 (UTC−5)".
 */
export function formatInterval(after: string | null, by: string): string {
  const zone = formatOffset(parseLocal(by).offset);
  if (after === null) {
    return `before ${formatClock(by, true)}, ${formatDay(by)} (${zone})`;
  }
  if (
    sameDay(after, by) &&
    parseLocal(after).offset === parseLocal(by).offset
  ) {
    const [start, end] = clockPair(after, by);
    const startSuffix = start.slice(-2);
    const endSuffix = end.slice(-2);
    const startText = startSuffix === endSuffix ? start.slice(0, -3) : start;
    return `between ${startText} and ${end}, ${formatDay(by)} (${zone})`;
  }
  const seconds = secondsForAll([after, by]);
  return `between ${formatMoment(after, seconds)} and ${formatMoment(by, seconds)}`;
}

/**
 * When a run of photos was taken, with its zone: "10:55 am – 11:24 am
 * (UTC−4)"; the day joins each end when they differ ("11:55 pm, Dec 1 –
 * 12:30 am, Dec 2 (UTC−5)"), and each end keeps its own zone when a clock
 * change falls between them.
 */
export function formatSpan(first: string, last: string): string {
  const zone = parseLocal(first).offset;
  if (zone !== parseLocal(last).offset)
    return `${formatMoment(first)} – ${formatMoment(last)}`;
  const ends = sameDay(first, last)
    ? [formatClock(first), formatClock(last)]
    : [
        `${formatClock(first)}, ${formatDay(first)}`,
        `${formatClock(last)}, ${formatDay(last)}`,
      ];
  return `${ends[0]} – ${ends[1]} (${formatOffset(zone)})`;
}

/** The text with its first letter in upper case ("between …" → "Between …"). */
export function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function plural(
  count: number,
  singular: string,
  pluralForm?: string,
): string {
  return `${count} ${count === 1 ? singular : (pluralForm ?? `${singular}s`)}`;
}

/** "cup" -> "cups", "glass" -> "glasses", "knife" -> "knives". */
export function classPlural(name: string): string {
  if (name === "knife") return "knives";
  if (/(s|sh|ch|x)$/.test(name)) return `${name}es`;
  return `${name}s`;
}

export function countOf(count: number, className: string): string {
  return `${count} ${count === 1 ? className : classPlural(className)}`;
}

/** Text for the scrubber's aria-valuetext. */
export function photoValueText(
  index: number,
  total: number,
  iso: string,
  changes: number,
  /** Moves that arrived at this photo; left unsaid when there are none. */
  moves = 0,
  /** The one class `moves` counts, when the moves are filtered to it. */
  moveClass: string | null = null,
  /** The session's `secondsForAll`, so every photo's time has the same form. */
  seconds: boolean | "always" = true,
): string {
  const changeText = changes === 0 ? "no changes" : plural(changes, "change");
  const moveText =
    moves === 0
      ? ""
      : `, ${plural(moves, moveClass === null ? "move" : `${moveClass} move`)}`;
  return `Photo ${index + 1} of ${total}, ${formatMoment(iso, seconds)}, ${changeText}${moveText}`;
}

/** "a, b and c". */
export function joinAnd(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * A region of the photo's 3x3 grid as the page says it: the middle square is
 * just "centre" ("moved within the centre"). Data (the CSV, the service's
 * answers) keeps the regular "middle centre".
 */
export function regionLabel(region: string): string {
  return region === "middle centre" ? "centre" : region;
}

/**
 * The day and time zone an interval's clock times are in: "Dec 1 (UTC−5)",
 * "Dec 1 – Dec 2 (UTC−5)", or, when a clock change lies between the two
 * ends, each end's own: "Nov 1 (UTC−4) – Nov 1 (UTC−5)".
 */
export function dayAndZone(after: string | null, by: string): string {
  const zone = formatOffset(parseLocal(by).offset);
  const day = formatDay(by);
  if (after === null) return `${day} (${zone})`;
  const startZone = formatOffset(parseLocal(after).offset);
  const startDay = formatDay(after);
  if (startZone !== zone)
    return `${startDay} (${startZone}) – ${day} (${zone})`;
  return `${startDay === day ? day : `${startDay} – ${day}`} (${zone})`;
}
