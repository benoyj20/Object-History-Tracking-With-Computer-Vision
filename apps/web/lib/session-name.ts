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
