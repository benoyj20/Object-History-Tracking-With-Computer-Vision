/*
 * Validation of values that come from the URL or the browser before they are
 * forwarded to the history service. The relay routes only ever build fixed
 * paths from these, so a request can never choose where the server connects.
 */

import { isPanelTab, type PanelTab } from "@/lib/console-panel";

/** Session folder names the dataset tools allow (counter_labels/sessions.py). */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
export const PHOTO_FILE_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}\.(?:jpe?g|png)$/i;
const ISO_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Longest edge in pixels, or `full` for the photo's own size (still without metadata). */
export const THUMBNAIL_SIZES = [640, 1280, "full"] as const;
export type ThumbnailSize = (typeof THUMBNAIL_SIZES)[number];

export function isSessionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    SESSION_ID_PATTERN.test(value) &&
    !value.includes("..")
  );
}

export function isPhotoFile(value: unknown): value is string {
  return (
    typeof value === "string" &&
    PHOTO_FILE_PATTERN.test(value) &&
    !value.includes("..")
  );
}

export function isPhotoId(value: unknown): value is string {
  return splitPhotoId(value) !== null;
}

/** A frame ID is `<session_id>/<file>`. */
export function splitPhotoId(
  value: unknown,
): { session: string; file: string } | null {
  if (typeof value !== "string") return null;
  const slash = value.indexOf("/");
  if (slash < 0) return null;
  const session = value.slice(0, slash);
  const file = value.slice(slash + 1);
  return isSessionId(session) && isPhotoFile(file) ? { session, file } : null;
}

export function isIsoWithOffset(value: unknown): value is string {
  return typeof value === "string" && ISO_WITH_OFFSET.test(value);
}

export function thumbnailSize(value: string | null): ThumbnailSize | null {
  if (value === null) return 1280;
  return THUMBNAIL_SIZES.find((allowed) => String(allowed) === value) ?? null;
}

/** The browser-facing photo URL (served by the Next relay, never the service directly). */
export function photoUrl(
  photoId: string,
  size: ThumbnailSize = 1280,
): string | null {
  const parts = splitPhotoId(photoId);
  if (!parts) return null;
  return `/api/photos/${encodeURIComponent(parts.session)}/${encodeURIComponent(parts.file)}?size=${size}`;
}

export interface PageSelection {
  session: string | null;
  photo: string | null;
  at: string | null;
  /** A class to point at in the photo, from an assistant answer ("cup"). */
  focus: string | null;
  /** The side panel's open tab; null means the default, Ask. */
  tab: PanelTab | null;
  /** The class chosen in the Moves and Where tabs (`class` in the URL). */
  moveClass: string | null;
  /** The Compare tab's two photos (`from` and `to`); null for its defaults. */
  compare: CompareChoice | null;
  /** How the photo stage draws the photo (`stage`); null where not named. */
  stage: StageMode | null;
}

/** The photo stage's view: the photo with its boxes, or the 3D counter. */
export type StageMode = "detections" | "3d";

function isStageMode(value: unknown): value is StageMode {
  return value === "detections" || value === "3d";
}

/**
 * The two photos the Compare tab compares, as indexes into the session's
 * photos (the address counts from 1). `to` null follows the photo on screen.
 */
export interface CompareChoice {
  from: number;
  to: number | null;
}

/**
 * The choice within a session of `photoCount` photos: an index past the end
 * becomes the last photo, and the defaults (photo 1, "To" following) become
 * null, so the address never names a photo the session does not have.
 */
export function clampCompare(
  choice: CompareChoice | null,
  photoCount: number,
): CompareChoice | null {
  if (choice === null || photoCount < 1) return null;
  const last = photoCount - 1;
  const from = Math.min(choice.from, last);
  const to = choice.to === null ? null : Math.min(choice.to, last);
  return from === 0 && to === null ? null : { from, to };
}

/** Photo numbers in an address: 1 to 99999, no sign, no leading zero. */
const PHOTO_NUMBER = /^[1-9][0-9]{0,4}$/;

function photoIndex(value: string | undefined): number | null {
  return value !== undefined && PHOTO_NUMBER.test(value)
    ? Number(value) - 1
    : null;
}

/** The choice from `from` and `to`; null when neither is given or both are malformed. */
function readCompare(
  from: string | undefined,
  to: string | undefined,
): CompareChoice | null {
  const fromIndex = photoIndex(from);
  const toIndex = photoIndex(to);
  if (fromIndex === null && toIndex === null) return null;
  return { from: fromIndex ?? 0, to: toIndex };
}

function isCompareChoice(value: unknown): value is CompareChoice {
  if (typeof value !== "object" || value === null) return false;
  if (!("from" in value) || !("to" in value)) return false;
  const index = (n: unknown) =>
    typeof n === "number" && Number.isInteger(n) && n >= 0 && n < 99_999;
  return index(value.from) && (value.to === null || index(value.to));
}

/** Class names are short lowercase words ("cup", "wine glass"). */
const CLASS_NAME = /^[a-z][a-z0-9 _-]{0,39}$/;

export function isClassName(value: string | undefined): value is string {
  return value !== undefined && CLASS_NAME.test(value);
}

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Reads the page's URL state, dropping anything malformed rather than forwarding it. */
export function readSelection(params: SearchParams): PageSelection {
  const session = first(params.session);
  const photo = first(params.photo);
  const at = first(params.at);
  const focus = first(params.focus);
  const tab = first(params.tab);
  const moveClass = first(params.class);
  const compare = readCompare(first(params.from), first(params.to));
  const stage = first(params.stage);
  return {
    session: isSessionId(session) ? session : null,
    photo: isPhotoId(photo) ? photo : null,
    at: isIsoWithOffset(at) ? at : null,
    focus: isClassName(focus) ? focus : null,
    tab: tab !== undefined && isPanelTab(tab) ? tab : null,
    moveClass: isClassName(moveClass) ? moveClass : null,
    compare,
    stage: isStageMode(stage) ? stage : null,
  };
}

/** Where the product lives; the site's landing page is `/`. */
export const APP_PATH = "/app";

export function selectionHref(selection: Partial<PageSelection>): string {
  const search = new URLSearchParams();
  if (selection.session) search.set("session", selection.session);
  if (selection.photo) search.set("photo", selection.photo);
  if (selection.at) search.set("at", selection.at);
  if (selection.focus) search.set("focus", selection.focus);
  // Ask is where the console opens anyway, so its links stay short.
  if (selection.tab && selection.tab !== "ask")
    search.set("tab", selection.tab);
  if (selection.moveClass) search.set("class", selection.moveClass);
  for (const [key, value] of compareParams(selection.compare ?? null))
    if (value !== null) search.set(key, value);
  // The photo with its boxes is the default, so only 3D is written.
  if (selection.stage === "3d") search.set("stage", "3d");
  const text = search.toString();
  return text ? `${APP_PATH}?${text}` : APP_PATH;
}

/** `from` and `to` for an address, 1-based; null where left out. */
function compareParams(
  compare: CompareChoice | null,
): [string, string | null][] {
  return [
    ["from", compare == null ? null : String(compare.from + 1)],
    ["to", compare?.to == null ? null : String(compare.to + 1)],
  ];
}

/**
 * What the console shows that its address keeps: the open tab, the chosen
 * class, the Compare tab's photos, and the photo stage's view.
 */
export interface ConsoleView {
  tab: PanelTab;
  moveClass: string | null;
  compare: CompareChoice | null;
  stage: StageMode;
}

/** Whether two views show the same thing. */
export function sameView(
  a: ConsoleView | null,
  b: ConsoleView | null,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.tab === b.tab &&
    a.moveClass === b.moveClass &&
    a.compare?.from === b.compare?.from &&
    a.compare?.to === b.compare?.to &&
    a.stage === b.stage
  );
}

/** The session an address is about, from `session` or else `photo`; null for the bare console. */
export function addressSession(href: string): string | null {
  const params = new URL(href, "http://localhost").searchParams;
  const session = params.get("session");
  if (session !== null) return isSessionId(session) ? session : null;
  const photo = params.get("photo");
  return photo === null ? null : (splitPhotoId(photo)?.session ?? null);
}

/**
 * `href` (a path and query) with the console's view written in, its other
 * parameters kept, and the session named so the address says whose tab and
 * class these are. Ask and no class are the defaults and are left out. Null
 * when the address is another session's (a link to it is still loading), which
 * must not be rewritten, unless it is `replaced`: the session the page was
 * asked for but could not show (unknown, or a time in another session), whose
 * name gives way to the one shown.
 */
export function addressWithView(
  href: string,
  sessionId: string,
  view: ConsoleView,
  replaced: string | null = null,
): string | null {
  const named = addressSession(href);
  const giveWay = named !== null && named === replaced && named !== sessionId;
  if (named !== null && named !== sessionId && !giveWay) return null;
  const url = new URL(href, "http://localhost");
  if (giveWay) {
    url.searchParams.set("session", sessionId);
    const photo = url.searchParams.get("photo");
    if (photo !== null && splitPhotoId(photo)?.session !== sessionId)
      url.searchParams.delete("photo");
  }
  if (!url.searchParams.has("session"))
    url.searchParams.set("session", sessionId);
  const wanted: [string, string | null][] = [
    ["tab", view.tab === "ask" ? null : view.tab],
    ["class", view.moveClass],
    ...compareParams(view.compare),
    ["stage", view.stage === "3d" ? "3d" : null],
  ];
  for (const [key, value] of wanted) {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  return `${url.pathname}${url.search}`;
}

/**
 * History-entry state holding the console's view, so Back and Forward can
 * bring that view back. Only this field: Next's router copies its own fields
 * in, and passing them would tell it the write was its own, leaving its idea
 * of the URL behind.
 */
export function viewState(view: ConsoleView): { consoleView: ConsoleView } {
  return {
    consoleView: {
      tab: view.tab,
      moveClass: view.moveClass,
      compare: view.compare,
      stage: view.stage,
    },
  };
}

/** The view `viewState` stored in a history entry's state, if it is well formed. */
export function savedView(state: unknown): ConsoleView | null {
  if (typeof state !== "object" || state === null || !("consoleView" in state))
    return null;
  const view = state.consoleView;
  if (
    typeof view !== "object" ||
    view === null ||
    !("tab" in view) ||
    !("moveClass" in view)
  )
    return null;
  const { tab, moveClass } = view;
  if (typeof tab !== "string" || !isPanelTab(tab)) return null;
  if (
    moveClass !== null &&
    (typeof moveClass !== "string" || !isClassName(moveClass))
  )
    return null;
  // Entries saved before the Compare tab kept its photos have none.
  const compare = "compare" in view ? view.compare : null;
  if (compare !== null && compare !== undefined && !isCompareChoice(compare))
    return null;
  // Entries saved before the stage's view was kept show the photo.
  const stage = "stage" in view ? view.stage : "detections";
  if (!isStageMode(stage)) return null;
  return {
    tab,
    moveClass,
    compare:
      compare === null || compare === undefined
        ? null
        : { from: compare.from, to: compare.to },
    stage,
  };
}

/**
 * Whether a browser request to a state-changing or costly route came from this
 * site. Browsers send `Sec-Fetch-Site`; older ones send `Origin`. A request
 * with neither (curl on the same machine) is allowed: it is not a browser
 * being tricked by another page.
 */
export function isSameOriginRequest(
  headers: Headers,
  requestUrl: string,
): boolean {
  const site = headers.get("sec-fetch-site");
  if (site !== null) {
    return site === "same-origin" || site === "none";
  }
  const origin = headers.get("origin");
  if (origin === null) return true;
  try {
    return new URL(origin).host === new URL(requestUrl).host;
  } catch {
    return false;
  }
}

/** Host names the local page answers to; see proxy.ts. */
const LOCAL_HOST_NAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Whether a request's Host header names this machine. A page on another site
 * can point its own domain at 127.0.0.1 (DNS rebinding) and then look
 * same-origin to the browser; its requests still carry that domain as Host.
 */
export function isLocalHost(host: string | null): boolean {
  if (host === null) return false;
  const name = host.replace(/:\d+$/, "").toLowerCase();
  return LOCAL_HOST_NAMES.has(name);
}
