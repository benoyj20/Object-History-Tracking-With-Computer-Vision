/*
 * The console's side panel: which tabs it has, how the keyboard moves between
 * them (the WAI-ARIA tabs pattern: arrows wrap, Home and End go to the ends),
 * and how far to scroll the panel to keep the current entry in view.
 */

export const PANEL_TABS = [
  { id: "ask", label: "Ask" },
  { id: "photo", label: "In photo" },
  { id: "changes", label: "Changes" },
  { id: "moves", label: "Moves" },
  { id: "compare", label: "Compare" },
  { id: "detector", label: "Detector" },
  { id: "where", label: "Where" },
] as const;

export type PanelTab = (typeof PANEL_TABS)[number]["id"];

export function isPanelTab(value: string): value is PanelTab {
  return PANEL_TABS.some((tab) => tab.id === value);
}

/**
 * What the focused element does with keys: "text" (a field, or anything in an
 * open dialog) takes every key; "navigation" (a tab, a slider) takes only the
 * keys that move it; "other" takes none of the console's keys.
 */
export type KeyTarget = "text" | "navigation" | "other";

const NAVIGATION_KEYS: ReadonlySet<string> = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/**
 * Whether `key` is the focused element's to handle, so the console's own
 * shortcuts (B, M, zoom, arrows) leave it alone. A tab keeps only its arrows,
 * so M or B still work right after a tab is clicked.
 */
export function keyBelongsToTarget(target: KeyTarget, key: string): boolean {
  if (target === "text") return true;
  if (target === "navigation") return NAVIGATION_KEYS.has(key);
  return false;
}

/** The tab a key moves to from tab `index` of `count`, or null for other keys. */
export function tabAfterKey(
  key: string,
  index: number,
  count: number,
): number | null {
  switch (key) {
    case "ArrowRight":
      return (index + 1) % count;
    case "ArrowLeft":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/** A box's top and height in viewport pixels (from getBoundingClientRect). */
export interface Span {
  top: number;
  height: number;
}

/**
 * The scrollTop that brings `item` into a scrolling `view` by the shortest
 * move, with `margin_px` to spare; unchanged when it is already in view. An
 * item taller than the view lines up with its top.
 */
export function revealScrollTop(
  view: Span & { scrollTop: number },
  item: Span,
  margin_px = 0,
): number {
  const above = item.top - margin_px - view.top;
  const below = item.top + item.height + margin_px - (view.top + view.height);
  if (above < 0 || item.height + 2 * margin_px > view.height) {
    return above < 0 || below > 0 ? view.scrollTop + above : view.scrollTop;
  }
  return below > 0 ? view.scrollTop + below : view.scrollTop;
}
