/*
 * Timing for playing a session's photos as a slideshow, as plain functions so
 * they can be tested. The player never advances while the current photo is
 * still loading: each photo is shown for the dwell time counted from when it
 * arrived, so a slow photo is never skipped.
 */

export const TIMELAPSE_SPEEDS = [0.5, 1, 2, 4] as const;
export type TimelapseSpeed = (typeof TIMELAPSE_SPEEDS)[number];
export const DEFAULT_SPEED: TimelapseSpeed = 1;

/** How long each photo stays on screen at 1×, once it has loaded. */
export const BASE_DWELL_MS = 1500;

/** Photos fetched ahead of the one on screen while playing. */
export const PRELOAD_AHEAD = 2;

export function dwellMs(speed: TimelapseSpeed): number {
  return BASE_DWELL_MS / speed;
}

/** The photo after `index`, wrapping to the first when looping; null at the end. */
export function nextIndex(
  index: number,
  photoCount: number,
  loop: boolean,
): number | null {
  if (photoCount <= 1) return null;
  if (index + 1 < photoCount) return index + 1;
  return loop ? 0 : null;
}

/**
 * Where pressing Play starts: from the photo on screen, or from the first
 * photo when the last one is showing and looping is off (otherwise Play would
 * stop at once).
 */
export function playStartIndex(
  index: number,
  photoCount: number,
  loop: boolean,
): number {
  return !loop && index >= photoCount - 1 ? 0 : index;
}

export type PlaybackStep =
  /** Not playing, or the current photo has not loaded yet. */
  | { kind: "wait" }
  /** Show photo `to` after `afterMs`. */
  | { kind: "advance"; to: number; afterMs: number }
  /** The last photo is showing and looping is off: stop after `afterMs`, so
   * it is shown as long as the others. */
  | { kind: "stop"; afterMs: number };

/** What the player should do next, given the parent's current state. */
export function planStep(state: {
  playing: boolean;
  loading: boolean;
  index: number;
  photoCount: number;
  loop: boolean;
  speed: TimelapseSpeed;
}): PlaybackStep {
  if (!state.playing || state.loading) return { kind: "wait" };
  const to = nextIndex(state.index, state.photoCount, state.loop);
  const afterMs = dwellMs(state.speed);
  return to === null
    ? { kind: "stop", afterMs }
    : { kind: "advance", to, afterMs };
}

/** The next photos to fetch ahead of `index`, in order, without repeats. */
export function preloadIndexes(
  index: number,
  photoCount: number,
  loop: boolean,
  ahead: number = PRELOAD_AHEAD,
): number[] {
  const found: number[] = [];
  let at = index;
  for (let i = 0; i < ahead; i++) {
    const next = nextIndex(at, photoCount, loop);
    if (next === null || next === index || found.includes(next)) break;
    found.push(next);
    at = next;
  }
  return found;
}

/** "0.5×", "1×", ... */
export function speedLabel(speed: TimelapseSpeed): string {
  return `${speed}×`;
}
