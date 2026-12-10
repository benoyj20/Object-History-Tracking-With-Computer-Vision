/*
 * The before/after wipe's divider (components/before-after.tsx): where it sits,
 * as the share of the frame showing the photo before, 0 to 1.
 */

/** Arrow keys move it this far; with Shift, a quarter. */
export const WIPE_STEP = 0.05;
export const WIPE_BIG_STEP = 0.25;

/** On opening (motion allowed only), it sweeps once from here to the middle. */
export const WIPE_INTRO = { fromShare: 0.88, toShare: 0.5, ms: 900 } as const;

export function clampShare(share: number): number {
  return Math.min(1, Math.max(0, share));
}

/** Where a key sends the divider, or null when the key does not move it. */
export function wipeKey(
  share: number,
  key: string,
  shift: boolean,
): number | null {
  const step = shift ? WIPE_BIG_STEP : WIPE_STEP;
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return clampShare(share - step);
    case "ArrowRight":
    case "ArrowUp":
      return clampShare(share + step);
    case "Home":
      return 0;
    case "End":
      return 1;
    default:
      return null;
  }
}

/** The divider `elapsedMs` into the opening sweep (ease out). */
export function wipeIntroAt(elapsedMs: number): number {
  const t = Math.min(1, Math.max(0, elapsedMs / WIPE_INTRO.ms));
  const eased = 1 - (1 - t) ** 3;
  return (
    WIPE_INTRO.fromShare + (WIPE_INTRO.toShare - WIPE_INTRO.fromShare) * eased
  );
}
