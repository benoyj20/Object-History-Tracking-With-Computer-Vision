/*
 * The landing page's video section: how the console picks the still moments out
 * of a phone video, shown on an illustrative motion trace. The rule mirrors
 * objhist_detection.video_frames (its constants are repeated here, so keep them
 * in step); the trace is drawn for the picture, not read from a real video,
 * and the section says so.
 */

/** A candidate frame every half second (VIDEO_SAMPLE_SECONDS). */
export const SAMPLE_SECONDS = 0.5;
/** Kept only after this long with nothing moving (STILL_WINDOW_SECONDS). */
export const STILL_WINDOW_SECONDS = 1;
/** Motion is measured this often (MOTION_READS_PER_SECOND). */
export const READS_PER_SECOND = 5;
/** A reading is still when under 1% of the picture moved (STILL_MOTION_SHARE). */
export const STILL_MOTION_SHARE = 0.01;
/** A long still run keeps one frame this often (STILL_RUN_KEEP_EVERY_SECONDS). */
export const KEEP_EVERY_SECONDS = 10;

export interface Candidate {
  atSeconds: number;
  /** A full still window of readings came before it. */
  settled: boolean;
  kept: boolean;
}

/**
 * Which half-second candidates become photos, given the share of the picture
 * that moved at each reading (reading i is at i / READS_PER_SECOND seconds).
 * Each still run keeps its first frame, one every KEEP_EVERY_SECONDS, and its
 * last, as video_frames' run thinner does.
 */
export function chooseStills(readings: readonly number[]): Candidate[] {
  const seconds = (readings.length - 1) / READS_PER_SECOND;
  const candidates: Candidate[] = [];
  let lastKeptAt: number | null = null;
  let held: Candidate | null = null;
  const endRun = () => {
    if (held) held.kept = true;
    held = null;
    lastKeptAt = null;
  };
  for (let k = 0; k * SAMPLE_SECONDS <= seconds + 1e-9; k += 1) {
    const at = k * SAMPLE_SECONDS;
    const last = Math.round(at * READS_PER_SECOND);
    const first =
      Math.round((at - STILL_WINDOW_SECONDS) * READS_PER_SECOND) + 1;
    const window = readings.slice(Math.max(first, 1), last + 1);
    const settled =
      at >= STILL_WINDOW_SECONDS &&
      window.length >= STILL_WINDOW_SECONDS * READS_PER_SECOND &&
      Math.max(...window) < STILL_MOTION_SHARE;
    const candidate: Candidate = { atSeconds: at, settled, kept: false };
    candidates.push(candidate);
    if (!settled) {
      endRun();
    } else if (
      lastKeptAt === null ||
      at - lastKeptAt >= KEEP_EVERY_SECONDS - 1e-6
    ) {
      candidate.kept = true;
      held = null;
      lastKeptAt = at;
    } else {
      held = candidate;
    }
  }
  endRun();
  return candidates;
}

/** Seconds of the illustrative recording. */
export const TRACE_SECONDS = 60;

/**
 * The share of the picture moving, for the illustration: the phone being
 * propped up, then three moments of hands at the counter, with the faint
 * flicker of a still picture in between. Deterministic, so the page renders
 * the same picture every time.
 */
export function illustrativeTrace(): number[] {
  const bursts: [start: number, end: number, peak: number][] = [
    [0, 2.4, 0.42],
    [14, 18.6, 0.2],
    [30, 33.4, 0.26],
    [46.5, 50, 0.16],
  ];
  return Array.from(
    { length: TRACE_SECONDS * READS_PER_SECOND + 1 },
    (_, i) => {
      const at = i / READS_PER_SECOND;
      const flicker = 0.0035 + 0.002 * Math.sin(i * 0.9) * Math.sin(i * 0.23);
      const burst = bursts.find(([start, end]) => at >= start && at <= end);
      if (!burst) return flicker;
      const [start, end, peak] = burst;
      const shape = Math.sin((Math.PI * (at - start)) / (end - start));
      return flicker + peak * shape * (0.72 + 0.28 * Math.sin(i * 1.7));
    },
  );
}
