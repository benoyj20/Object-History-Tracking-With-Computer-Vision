/*
 * The landing page's boot sequence: when it plays, and what it says. It is
 * decoration, so it plays at most once per browser session, never with reduced
 * motion, and its lines state only facts about the exported demo archive.
 */

/** sessionStorage key set once the boot sequence has played (or been skipped). */
export const BOOT_SESSION_KEY = "counterlog-boot-seen";

/** How long the lines take before the overlay lifts, in milliseconds. */
export const BOOT_DURATION_MS = 1500;

/**
 * Set on <html> as data-boot="done", with this event on window, once the
 * overlay starts to lift or is not going to play: the opening shot waits for
 * it, so it never plays underneath the overlay.
 */
export const BOOT_DONE_EVENT = "counterlog:boot-done";

export function announceBootDone(): void {
  document.documentElement.dataset.boot = "done";
  window.dispatchEvent(new Event(BOOT_DONE_EVENT));
}

export function bootIsDone(): boolean {
  return document.documentElement.dataset.boot === "done";
}

export function shouldPlayBoot(
  seen: string | null,
  reducedMotion: boolean,
): boolean {
  return seen === null && !reducedMotion;
}

/** Status lines for an archive of photos with ISO capture times. */
export function bootLines(photos: readonly { iso: string }[]): string[] {
  const date = photos[0]?.iso.slice(0, 10);
  const archive = date ? `counter archive ${date}` : "counter archive";
  return [
    "counterlog observatory · link established",
    "calibrating optics … ok",
    `loading ${archive} … ${photos.length} frames`,
    "scan ready",
  ];
}
