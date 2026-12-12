"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import {
  addressSession,
  addressWithView,
  sameView,
  savedView,
  viewState,
  type ConsoleView,
} from "@/lib/params";

/*
 * Keeps the console's view (open tab, chosen class) in the address bar and in
 * the history entry, so a reload or a shared link opens the same view and
 * Back or Forward brings back the view that entry had.
 *
 * Writes use `history.replaceState`, which Next's router treats as a
 * navigation of its own: one made while a link is still loading would cancel
 * that link. So while a link the user followed is loading, nothing is
 * written; the write happens once the new page arrives.
 */

/** How long a followed link may load before writes resume anyway. */
const LINK_LOAD_LIMIT_MS = 15_000;

/** How often to look again for the router's state on a just-loaded page. */
const ROUTER_WAIT_MS = 100;
/** Then give up: about five seconds, far past the router's first commit. */
const ROUTER_WAIT_TRIES = 50;

function currentHref(): string {
  return `${window.location.pathname}${window.location.search}`;
}

/** Whether a click follows a link to another address on this site, in this tab. */
function followsLink(event: MouseEvent): boolean {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    !(event.target instanceof Element)
  )
    return false;
  const link = event.target.closest("a[href]");
  if (!(link instanceof HTMLAnchorElement)) return false;
  if ((link.target && link.target !== "_self") || link.hasAttribute("download"))
    return false;
  const url = new URL(link.href, window.location.href);
  return (
    url.origin === window.location.origin &&
    `${url.pathname}${url.search}` !== currentHref()
  );
}

const NAVIGATION_EVENT = "console-navigation";

/**
 * Says a navigation not made by a link (`router.push`) has started, so the
 * console holds its address writes until the new page arrives.
 */
export function announceNavigation() {
  window.dispatchEvent(new Event(NAVIGATION_EVENT));
}

/*
 * The view on screen, for links outside the console (the session bar's steps
 * and menu) that should open another session in the same tab, class and
 * stage view (not the Compare tab's photos, which are this session's).
 * Null while no console is mounted.
 */
let shownView: ConsoleView | null = null;
const viewListeners = new Set<() => void>();

function publishView(view: ConsoleView | null) {
  if (sameView(shownView, view)) return;
  shownView = view;
  for (const listener of viewListeners) listener();
}

function subscribeView(listener: () => void) {
  viewListeners.add(listener);
  return () => viewListeners.delete(listener);
}

/** The console's open tab and chosen class; null on the server and without a console. */
export function useShownView(): ConsoleView | null {
  return useSyncExternalStore(
    subscribeView,
    () => shownView,
    () => null,
  );
}

/** Whether Next's router has marked the current history entry as its own. */
function routerOwnsEntry(state: unknown): boolean {
  return typeof state === "object" && state !== null && "__NA" in state;
}

export function useConsoleAddress({
  sessionId,
  replacedSession = null,
  page,
  view,
  linked,
  adopt,
}: {
  sessionId: string;
  /** A session the address names but the page could not show; see `addressWithView`. */
  replacedSession?: string | null;
  /**
   * Any value that is new with each server render of the page (a link, Back
   * or Forward, a refresh): the sign that the view may need to change.
   */
  page: unknown;
  /** What the console shows now. */
  view: ConsoleView;
  /** What the page's address named when it was rendered; null where it named nothing. */
  linked: {
    tab: ConsoleView["tab"] | null;
    moveClass: string | null;
    compare: ConsoleView["compare"];
    stage: ConsoleView["stage"] | null;
  };
  /** Shows a view the address or history entry asks for. */
  adopt: (next: ConsoleView) => void;
}) {
  const latest = useRef({ sessionId, replacedSession, view, linked, adopt });
  useEffect(() => {
    latest.current = { sessionId, replacedSession, view, linked, adopt };
  });

  const linkLoadingSince = useRef<number | null>(null);
  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (followsLink(event)) linkLoadingSince.current = Date.now();
    }
    function onNavigation() {
      linkLoadingSince.current = Date.now();
    }
    // Capture, so the time is noted before the router starts the navigation.
    document.addEventListener("click", onClick, true);
    window.addEventListener(NAVIGATION_EVENT, onNavigation);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener(NAVIGATION_EVENT, onNavigation);
    };
  }, []);

  // A view taken on a new page, written by the effect below in the same
  // commit, before the state that shows it has rendered.
  const adopted = useRef<ConsoleView | null>(null);
  const seenPage = useRef(page);
  useEffect(() => {
    if (seenPage.current === page) return;
    seenPage.current = page;
    linkLoadingSince.current = null;
    const { sessionId: id, view: shown, linked: asked } = latest.current;
    // Back or Forward: the entry's own view. Otherwise a link: what it names,
    // keeping the open tab when it names none; a class and the Compare
    // photos belong to their session (the view has none after a new one).
    const saved =
      addressSession(currentHref()) === id
        ? savedView(window.history.state)
        : null;
    const next: ConsoleView = saved ?? {
      tab: asked.tab ?? shown.tab,
      moveClass: asked.moveClass ?? shown.moveClass,
      compare: asked.compare ?? shown.compare,
      stage: asked.stage ?? shown.stage,
    };
    adopted.current = next;
    latest.current.adopt(next);
  }, [page]);

  /**
   * Writes `base` (a path and query; the current address when null) with the
   * view, unless a followed link is loading or nothing would change.
   */
  /** Returns false when the write must wait for the router (see below). */
  const write = useCallback(
    (base: string | null, wanted?: ConsoleView): boolean => {
      const since = linkLoadingSince.current;
      if (since !== null && Date.now() - since < LINK_LOAD_LIMIT_MS)
        return true;
      // Until the router has put its own state on the entry (just after the
      // page first loads), a write would go round it and leave the entry
      // without that state.
      if (!routerOwnsEntry(window.history.state)) return false;
      const {
        sessionId: id,
        replacedSession: replaced,
        view: shown,
      } = latest.current;
      const show = wanted ?? shown;
      const href = currentHref();
      const next = addressWithView(base ?? href, id, show, replaced);
      if (next === null) return true;
      const saved = savedView(window.history.state);
      if (next === href && sameView(saved, show)) return true;
      window.history.replaceState(viewState(show), "", next);
      return true;
    },
    [],
  );

  const { tab, moveClass, stage } = view;
  const compareFrom = view.compare?.from ?? null;
  const compareTo = view.compare?.to ?? null;
  useEffect(() => {
    publishView({
      tab,
      moveClass,
      compare:
        compareFrom === null ? null : { from: compareFrom, to: compareTo },
      stage,
    });
  }, [tab, moveClass, compareFrom, compareTo, stage]);
  useEffect(() => () => publishView(null), []);

  // After every render: write the view if the address or entry does not say
  // it (a tab or class chosen, a new page, an address that dropped them).
  // A write that had to wait for the router is tried again shortly, with the
  // view as it is by then.
  useEffect(() => {
    const wanted = adopted.current ?? view;
    adopted.current = null;
    if (write(null, wanted)) return;
    let timer = 0;
    let tries = 0;
    const retry = () => {
      tries += 1;
      if (!write(null) && tries < ROUTER_WAIT_TRIES)
        timer = window.setTimeout(retry, ROUTER_WAIT_MS);
    };
    timer = window.setTimeout(retry, ROUTER_WAIT_MS);
    return () => window.clearTimeout(timer);
  });

  return write;
}
