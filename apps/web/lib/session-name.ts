/*
 * Session display names ("Breakfast clean-up"). The history service stores
 * them in its own file and is the authority on what it accepts
 * (packages/service/src/objhist_service/session_names.py); these checks give
 * the same answer in the browser first, so a mistake is shown before a round
 * trip. A name only labels a session: its time stays beside it, because the
 * time is what identifies the session honestly.
 */

/** The service's MAX_SESSION_NAME_CHARACTERS, counted in characters (code points). */
export const MAX_SESSION_NAME_CHARACTERS = 60;
/** What the relays accept before trimming (the service's input limit). */
export const MAX_SESSION_NAME_INPUT_CHARACTERS =
  4 * MAX_SESSION_NAME_CHARACTERS;

/** Control characters and lone surrogates, which the service refuses. */
const FORBIDDEN = /[\p{Cc}\p{Cs}]/u;

export type SessionNameCheck =
  { ok: true; name: string | null } | { ok: false; message: string };

/**
 * The name to send, trimmed, or null when empty (which clears a name); or a
 * message saying what to change.
 */
export function checkSessionName(raw: string): SessionNameCheck {
  const name = raw.trim();
  if (name === "") return { ok: true, name: null };
  if ([...name].length > MAX_SESSION_NAME_CHARACTERS) {
    return {
      ok: false,
      message: `A session name can be at most ${MAX_SESSION_NAME_CHARACTERS} characters.`,
    };
  }
  if (FORBIDDEN.test(name)) {
    return {
      ok: false,
      message:
        "A session name cannot contain control characters such as line breaks.",
    };
  }
  return { ok: true, name };
}

/**
 * How to show a session: its name first with the time as secondary text, or
 * the time alone when it has no name.
 */
export function sessionHeading(session: {
  name: string | null;
  title: string;
}): { primary: string; secondary: string | null } {
  return session.name
    ? { primary: session.name, secondary: session.title }
    : { primary: session.title, secondary: null };
}

/** One line for links and tooltips: "Breakfast clean-up (Dec 1, 9:00 am)". */
export function sessionLabel(session: {
  name: string | null;
  title: string;
}): string {
  return session.name ? `${session.name} (${session.title})` : session.title;
}

/**
 * Runs of sessions on the same day ("Oct 24"), in the order given, for a list
 * with one heading per day.
 */
export function groupByDay<T extends { day: string }>(
  sessions: readonly T[],
): { day: string; sessions: T[] }[] {
  const groups: { day: string; sessions: T[] }[] = [];
  for (const session of sessions) {
    const last = groups.at(-1);
    if (last && last.day === session.day) last.sessions.push(session);
    else groups.push({ day: session.day, sessions: [session] });
  }
  return groups;
}

/** What separates the words of a session's name, day or time. */
const WORD_BREAKS = /[\s\-–—,·/]+/g;

/**
 * Whether a session matches what was typed to find it: every typed word, in
 * any case, starts a word of its name, day or time, as the menu shows them
 * ("oct 1" finds Oct 12 and Oct 18, not a time with a 1 in it). An empty
 * query matches all.
 */
export function sessionMatches(
  session: { name: string | null; day: string; time: string },
  query: string,
): boolean {
  const words = [session.name ?? "", session.day, session.time]
    .join(" ")
    .toLowerCase()
    .split(WORD_BREAKS)
    .filter(Boolean);
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((typed) => words.some((word) => word.startsWith(typed)));
}

const MONTH_ABBREVIATIONS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const MONTH_NAMES = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/**
 * Dates typed the way they are written elsewhere ("2026-10-24", as in the
 * address and the CSV; "10/24", "10/24/2026", "2026/10/24"; "October 24",
 * "Oct 24, 2026") rewritten the way the menu shows them ("oct 24"), so they
 * find the same sessions. The menu shows no year, so a typed one is dropped.
 */
function datesAsShown(query: string): string {
  const monthDay = (month: number, day: number, whole: string) =>
    month >= 1 && month <= 12 && day >= 1 && day <= 31
      ? `${MONTH_ABBREVIATIONS[month - 1]} ${day}`
      : whole;
  return query
    .toLowerCase()
    .replace(
      /\b\d{4}[-/](\d{1,2})[-/](\d{1,2})\b/g,
      (whole, m: string, d: string) => monthDay(Number(m), Number(d), whole),
    )
    .replace(
      /\b(\d{1,2})\/(\d{1,2})(?:\/(?:\d{4}|\d{2}))?\b/g,
      (whole, m: string, d: string) => monthDay(Number(m), Number(d), whole),
    )
    .replace(/\b[a-z]+\b/g, (word) => {
      const month = MONTH_NAMES.indexOf(word);
      if (month >= 0) return MONTH_ABBREVIATIONS[month];
      return word === "sept" ? "sep" : word;
    })
    .replace(
      new RegExp(
        `\\b(${MONTH_ABBREVIATIONS.join("|")}) (\\d{1,2}),? \\d{4}\\b`,
        "g",
      ),
      "$1 $2",
    );
}

type Findable = { name: string | null; day: string; time: string };

/** Whether the typed text, as one phrase, starts a word of the name, day or time. */
function phraseMatches(session: Findable, phrase: string): boolean {
  return [session.name ?? "", session.day, session.time].some((field) => {
    const text = field.toLowerCase().replace(WORD_BREAKS, " ");
    return text.startsWith(phrase) || text.includes(` ${phrase}`);
  });
}

/**
 * The sessions to list for what was typed. When it reads as a phrase in
 * some sessions ("oct 12", a day), only those; otherwise every session
 * whose words it starts (`sessionMatches`), so "oct 12" does not also list
 * Oct 24's sessions at 12:07 am.
 */
export function findSessions<T extends Findable>(
  sessions: readonly T[],
  query: string,
): T[] {
  query = datesAsShown(query);
  const phrase = query.toLowerCase().replace(WORD_BREAKS, " ").trim();
  if (phrase === "") return [...sessions];
  const exact = sessions.filter((session) => phraseMatches(session, phrase));
  return exact.length > 0
    ? exact
    : sessions.filter((session) => sessionMatches(session, query));
}
