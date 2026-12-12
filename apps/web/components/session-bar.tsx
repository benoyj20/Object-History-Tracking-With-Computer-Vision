"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  announceNavigation,
  useShownView,
} from "@/components/use-console-address";
import { selectionHref } from "@/lib/params";
import { problemSchema, sessionSchema } from "@/lib/schemas";
import {
  checkSessionName,
  MAX_SESSION_NAME_CHARACTERS,
  groupByDay,
  sessionHeading,
  findSessions,
  sessionLabel,
} from "@/lib/session-name";
import { cn } from "@/lib/utils";

/*
 * The console's top line: which session is open (the page's h1), a step to the
 * earlier and later session, and every session in a menu, so twenty sessions
 * take one button rather than a row of tabs. The menu is a popover (light
 * dismiss, Escape) anchored under its button where the browser supports
 * anchor positioning, and centred otherwise (app/renders.css). `actions` holds
 * "Add a video". A session people named shows its name, with its time beside
 * it (the time is what identifies it); the pencil renames it in place.
 */

export interface SessionChoice {
  id: string;
  /** The first photo's time ("Dec 1, 9:00 am"). */
  title: string;
  /** The first photo's day ("Dec 1") and clock time ("9:00 am"), for the menu. */
  day: string;
  time: string;
  /** The name people gave the session, or null. */
  name: string | null;
  photos: string;
  changes: string;
  /** "2 moves", or null when moves were not recorded for the session. */
  moves: string | null;
}

const stepClass =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-[3px] border border-rule-strong bg-surface text-lg text-ink hover:bg-sunken";

export function SessionBar({
  sessions,
  currentId,
  summary,
  notCounted,
  actions,
}: {
  /** Oldest first, as the service lists them. */
  sessions: SessionChoice[];
  currentId: string;
  /** "33 photos · 5 changes · latest: …". */
  summary: string;
  /** Sessions the history has not counted yet, so not listed. */
  notCounted: string[];
  actions?: React.ReactNode;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const findBox = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const findId = useId();
  // Typed into the menu's search box; cleared each time the menu opens.
  const [query, setQuery] = useState("");
  const newestFirst = [...sessions].reverse();
  const found = findSessions(newestFirst, query);
  // Opening the menu puts the cursor in the search box, so typing finds.
  useEffect(() => {
    const popover = menu.current;
    if (!popover) return;
    const onToggle = (event: Event) => {
      if (!(event instanceof ToggleEvent) || event.newState !== "open") return;
      setQuery("");
      findBox.current?.focus();
    };
    popover.addEventListener("toggle", onToggle);
    return () => popover.removeEventListener("toggle", onToggle);
  }, []);
  // Another session opens in the tab, class and stage view on screen, so stepping
  // through sessions compares like with like.
  const view = useShownView();
  const sessionHref = (id: string) =>
    selectionHref({
      session: id,
      tab: view?.tab ?? null,
      moveClass: view?.moveClass ?? null,
      stage: view?.stage ?? null,
    });
  const at = sessions.findIndex((session) => session.id === currentId);
  const current = sessions[at] ?? sessions[sessions.length - 1];
  const earlier = at > 0 ? sessions[at - 1] : null;
  const later = at >= 0 && at < sessions.length - 1 ? sessions[at + 1] : null;

  return (
    <section
      aria-labelledby="session-heading"
      className="flex flex-wrap items-center gap-x-4 gap-y-2"
    >
      {/* Keyed by session, so moving to another session ends a rename. */}
      <SessionTitle key={current.id} session={current} />
      <nav aria-label="Sessions" className="flex items-center gap-1">
        {earlier ? (
          <Link
            href={sessionHref(earlier.id)}
            className={stepClass}
            title={`Earlier session: ${sessionLabel(earlier)}`}
          >
            <span aria-hidden="true">‹</span>
            <span className="sr-only">
              Earlier session: {sessionLabel(earlier)}
            </span>
          </Link>
        ) : null}
        <button
          type="button"
          popoverTarget="session-menu"
          className="session-menu-button inline-flex min-h-11 items-center gap-2 rounded-[3px] border border-rule-strong bg-surface px-3 text-sm font-medium text-ink hover:bg-sunken"
        >
          All sessions
          <span className="text-graphite tabular">{sessions.length}</span>
          <span aria-hidden="true" className="text-graphite">
            ▾
          </span>
        </button>
        {later ? (
          <Link
            href={sessionHref(later.id)}
            className={stepClass}
            title={`Later session: ${sessionLabel(later)}`}
          >
            <span aria-hidden="true">›</span>
            <span className="sr-only">
              Later session: {sessionLabel(later)}
            </span>
          </Link>
        ) : null}
        <div
          ref={menu}
          id="session-menu"
          popover="auto"
          className="session-menu console-frame bg-surface p-1.5 text-ink"
          // Up and Down move between the search box and the sessions, as
          // in a list of search results; Tab still works too.
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            const items = [
              findBox.current,
              ...(menu.current?.querySelectorAll<HTMLElement>("a[href]") ?? []),
            ].filter((item): item is HTMLElement => item !== null);
            const at = items.findIndex(
              (item) => item === document.activeElement,
            );
            if (at < 0) return;
            event.preventDefault();
            const next =
              event.key === "ArrowDown"
                ? Math.min(at + 1, items.length - 1)
                : Math.max(at - 1, 0);
            items[next].focus();
          }}
          // Choosing a session closes the menu; the page then shows it.
          onClick={(event) => {
            const target = event.target;
            if (target instanceof Element && target.closest("a"))
              menu.current?.hidePopover();
          }}
        >
          <p className="console-label px-2.5 pt-1.5 pb-2 text-graphite">
            Sessions, newest first
          </p>
          {/* A search box, then the list; Enter opens the first match. */}
          <div className="px-1 pb-2">
            <label htmlFor={findId} className="sr-only">
              Find a session by name, day or time
            </label>
            <input
              ref={findBox}
              id={findId}
              type="search"
              autoComplete="off"
              placeholder="Find by name, day or time…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || found.length === 0) return;
                event.preventDefault();
                menu.current?.hidePopover();
                if (found[0].id === current.id) return;
                // Hold the console's address writes until the page arrives.
                announceNavigation();
                router.push(sessionHref(found[0].id));
              }}
              aria-describedby={`${findId}-count`}
              className="min-h-11 w-full rounded-[3px] border border-rule-strong bg-surface px-3 text-sm text-ink placeholder:text-graphite"
            />
            <p id={`${findId}-count`} aria-live="polite" className="sr-only">
              {query.trim() === ""
                ? ""
                : found.length === 0
                  ? "No session matches."
                  : `${found.length === 1 ? "1 session matches" : `${found.length} sessions match`}; Enter opens the first.`}
            </p>
          </div>
          {found.length === 0 ? (
            <p className="px-2.5 pb-2 text-sm text-graphite">
              No session matches “{query.trim()}”.
            </p>
          ) : null}
          <ul className="flex flex-col">
            {groupByDay(found).map((group) => (
              <li key={group.day} className="flex flex-col">
                {/* A heading per day, so each row needs only its time. */}
                <p
                  aria-hidden="true"
                  className="console-label sticky top-0 z-[1] border-t border-rule bg-surface px-2.5 pt-2 pb-1 text-graphite"
                >
                  {group.day}
                </p>
                <ul className="flex flex-col">
                  {group.sessions.map((session) => {
                    const active = session.id === current.id;
                    const primary = session.name ?? session.time;
                    return (
                      <li key={session.id}>
                        <Link
                          href={sessionHref(session.id)}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            // Wraps the counts under the time when both do not fit on one line.
                            "flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-0.5 rounded-[2px] px-2.5 py-1.5 text-sm",
                            active
                              ? "session-menu-current text-ink"
                              : "text-ink hover:bg-sunken",
                          )}
                        >
                          <span className="flex max-w-full min-w-0 flex-col">
                            <span className="font-semibold break-words">
                              {session.name ? null : (
                                <span className="sr-only">{session.day}, </span>
                              )}
                              {primary}
                            </span>
                            {session.name ? (
                              <span className="text-xs text-graphite tabular">
                                <span className="sr-only">{session.day}, </span>
                                {session.time}
                              </span>
                            ) : null}
                          </span>
                          <span className="text-xs text-graphite tabular">
                            {session.photos} · {session.changes}
                            {session.moves === null
                              ? ""
                              : ` · ${session.moves}`}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
          {notCounted.length > 0 ? (
            <p className="border-t border-rule px-2.5 pt-2 pb-1 text-xs text-graphite">
              Not counted yet, so not shown: {notCounted.join(", ")}.
            </p>
          ) : null}
        </div>
      </nav>
      {/* Shown whole: a third line costs the photo a little height, but a
          cut summary would hide history from touch and keyboard users (the
          title only shows on hover). Below 15rem of room it takes a line of
          its own rather than a sliver. From xl it always has the row under
          the title, so it reads as one line instead of a column of three
          or four beside the title; it stays before the actions in reading
          order, and holds nothing focusable. */}
      <p
        className="min-w-0 text-sm text-graphite lg:flex-1 lg:basis-60 xl:order-last xl:basis-full"
        title={summary}
      >
        {summary}
      </p>
      {actions ? <div className="ml-auto shrink-0">{actions}</div> : null}
    </section>
  );
}

/**
 * The page's h1 (the session's name, or its time) and the pencil that turns
 * it into a text field. Enter saves, Escape cancels, and focus goes back to
 * the pencil. A saved name is shown once the page data is fetched again, so
 * the heading never shows a name the service has not stored.
 */
function SessionTitle({ session }: { session: SessionChoice }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const returnFocus = useRef(false);
  const ids = useId();
  const heading = sessionHeading(session);
  const busy = saving || refreshing;

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (returnFocus.current) {
      returnFocus.current = false;
      buttonRef.current?.focus();
    }
  }, [editing]);

  function open() {
    setDraft(session.name ?? "");
    setError(null);
    setEditing(true);
  }

  function close() {
    returnFocus.current = true;
    setError(null);
    setEditing(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const checked = checkSessionName(draft);
    if (!checked.ok) {
      setError(checked.message);
      return;
    }
    if (checked.name === session.name) {
      close();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/sessions/${encodeURIComponent(session.id)}/name`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: checked.name ?? "" }),
        },
      );
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const problem = problemSchema.safeParse(body);
        setError(
          problem.success
            ? problem.data.detail
            : `The name was not saved (HTTP ${response.status}).`,
        );
        return;
      }
      if (!sessionSchema.safeParse(body).success) {
        setError(
          "The service sent an unexpected reply; reload the page to see whether the name was saved.",
        );
        return;
      }
      // Close the field together with the refreshed page data, so the old
      // name never flashes back.
      returnFocus.current = true;
      startRefresh(() => {
        router.refresh();
        setEditing(false);
      });
    } catch {
      setError(
        "The name was not saved: the page's server could not be reached. Try again.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    // The rename button stays beside the title; on a narrow screen the
    // title wraps under its label instead of pushing the button to a new row.
    <div className="flex min-w-0 items-end gap-x-2 sm:items-center">
      <h1
        id="session-heading"
        className={cn(
          "flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 font-display text-[1.75rem] leading-none font-extrabold text-ink sm:text-[2rem]",
          editing && "sr-only",
        )}
      >
        <span className="console-label font-sans font-normal text-graphite">
          Session
        </span>
        <span className="min-w-0 break-words">{heading.primary}</span>
        {heading.secondary ? (
          <span className="font-sans text-sm font-normal text-graphite tabular">
            {heading.secondary}
          </span>
        ) : null}
      </h1>
      {editing ? (
        <form
          onSubmit={save}
          onKeyDown={onKeyDown}
          noValidate
          className="flex min-w-0 flex-col gap-1"
        >
          <label
            htmlFor={`${ids}-name`}
            className="console-label text-graphite"
          >
            Name of the session from {session.title}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={inputRef}
              id={`${ids}-name`}
              type="text"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              disabled={busy}
              placeholder="Breakfast clean-up"
              autoComplete="off"
              spellCheck
              aria-invalid={error !== null}
              aria-describedby={
                error ? `${ids}-hint ${ids}-error` : `${ids}-hint`
              }
              className="min-h-11 w-[min(22rem,80vw)] rounded-[3px] border border-rule-strong bg-surface px-3 text-base text-ink"
            />
            <button
              type="submit"
              disabled={busy}
              className="inline-flex min-h-11 items-center rounded-[3px] bg-ink px-4 text-sm font-medium text-stone disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              onClick={close}
              className="inline-flex min-h-11 items-center rounded-[3px] border border-rule-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-sunken"
            >
              Cancel
            </button>
          </div>
          <p id={`${ids}-hint`} className="text-xs text-graphite">
            Up to {MAX_SESSION_NAME_CHARACTERS} characters. Leave it empty to
            show only the time. The time always stays beside the name.
          </p>
          {error ? (
            <p
              id={`${ids}-error`}
              role="alert"
              className="text-sm font-medium text-danger"
            >
              {error}
            </p>
          ) : null}
        </form>
      ) : (
        <button
          ref={buttonRef}
          type="button"
          onClick={open}
          aria-label="Rename this session"
          title="Rename this session"
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[3px] text-graphite hover:bg-sunken hover:text-ink"
        >
          <PencilMark />
        </button>
      )}
    </div>
  );
}

function PencilMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M10.5 2.5l3 3L5 14H2v-3z" />
      <path d="M9 4l3 3" />
    </svg>
  );
}
