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
  return {
    session: isSessionId(session) ? session : null,
    photo: isPhotoId(photo) ? photo : null,
    at: isIsoWithOffset(at) ? at : null,
    focus: isClassName(focus) ? focus : null,
    tab: tab !== undefined && isPanelTab(tab) ? tab : null,
    moveClass: isClassName(moveClass) ? moveClass : null,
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
  const text = search.toString();
  return text ? `${APP_PATH}?${text}` : APP_PATH;
}

/**
 * `href` (a path and query) with the console's view, the open tab and chosen
 * class, written in, leaving its other parameters as they are; null when it
 * already says so. Ask and no class are the defaults and are left out.
 */
export function addressWithView(
  href: string,
  view: { tab: PanelTab; moveClass: string | null },
): string | null {
  const url = new URL(href, "http://localhost");
  const wanted: [string, string | null][] = [
    ["tab", view.tab === "ask" ? null : view.tab],
    ["class", view.moveClass],
  ];
  if (wanted.every(([key, value]) => url.searchParams.get(key) === value))
    return null;
  for (const [key, value] of wanted) {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  return `${url.pathname}${url.search}`;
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
