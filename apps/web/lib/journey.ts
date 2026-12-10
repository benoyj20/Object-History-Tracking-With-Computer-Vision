import type { AssemblyCamera } from "./counter-scenes";

/*
 * The arithmetic behind the landing page's opening shot (a rendered video) and
 * other frame-by-frame renders: how far a play has run, which frame that is,
 * and the shot's camera readout.
 */

/** Share of a timed play that has run, 0 to 1. A play of no length is over. */
export function playProgress(elapsedMs: number, durationMs: number): number {
  if (durationMs <= 0) return 1;
  return Math.min(1, Math.max(0, elapsedMs / durationMs));
}

/** The frame (0 to count - 1) shown at `progress`; -1 when there are none. */
export function frameAt(progress: number, count: number): number {
  if (count <= 0) return -1;
  const clamped = Math.min(1, Math.max(0, progress));
  return Math.round(clamped * (count - 1));
}

/**
 * The frame (0 to count - 1) a video at `fps` shows `seconds` in; -1 when it
 * has none. Frame n is on screen from n / fps until the next one.
 */
export function videoFrameAt(
  seconds: number,
  fps: number,
  count: number,
): number {
  if (count <= 0 || fps <= 0) return -1;
  // A hair of tolerance: a player reports frame n's start as n / fps, which
  // floating point can land just short of.
  const frame = Math.floor(seconds * fps + 1e-6);
  return Math.min(count - 1, Math.max(0, frame));
}

export interface AssemblyReadout {
  /** Objects solid so far, of all of them: "3/6". */
  objects: string;
  /** The render camera's lens: "55 mm · f/2.8". */
  optics: string;
  /** Distance from the aim point, in metres, two decimals. */
  distanceM: string;
  elevation: string;
  azimuth: string;
}

export function assemblyReadout(
  camera: AssemblyCamera,
  total: number,
  lensMm: number,
  fstop: number,
): AssemblyReadout {
  return {
    objects: `${camera.landed}/${total}`,
    optics: `${Math.round(lensMm)} mm · f/${fstop.toFixed(1)}`,
    distanceM: (camera.distanceCm / 100).toFixed(2),
    elevation: `${camera.elevationDeg.toFixed(1)}°`,
    azimuth: `${camera.azimuthDeg.toFixed(1)}°`,
  };
}
