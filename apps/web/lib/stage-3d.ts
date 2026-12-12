/*
 * The arithmetic behind the 3D view's stage (components/counter-3d.tsx): mapping
 * a flat texture onto a plane seen in orthographic projection, when the back
 * wall shows, and the one-time arrival of the objects when the view opens.
 */

export interface Point2 {
  x: number;
  y: number;
}

/** A canvas transform, in setTransform's order: a, b, c, d, e, f. */
export type Affine = [number, number, number, number, number, number];

/**
 * The transform drawing a `sw` by `sh` source (origin top left) onto the
 * parallelogram whose top-left, top-right and bottom-left corners land at
 * `p0`, `p1` and `p2`. An orthographic view of a flat plane is exactly this.
 */
export function planeTransform(
  p0: Point2,
  p1: Point2,
  p2: Point2,
  sw: number,
  sh: number,
): Affine {
  return [
    (p1.x - p0.x) / sw,
    (p1.y - p0.y) / sw,
    (p2.x - p0.x) / sh,
    (p2.y - p0.y) / sh,
    p0.x,
    p0.y,
  ];
}

/**
 * How solid the back wall is drawn at a turn: whole from the photo's side,
 * fading out as the view swings past a side, gone from behind, where it would
 * hide the counter (a cutaway, as a stage set is).
 */
export function wallOpacity(azimuthDeg: number): number {
  const facing = Math.cos((azimuthDeg * Math.PI) / 180);
  return Math.min(1, Math.max(0, (facing - 0.15) / 0.45));
}

/** The arrival's timing, in milliseconds. */
export const ARRIVAL = {
  firstMs: 160,
  staggerMs: 110,
  dropMs: 520,
  solidifyMs: 320,
} as const;

export interface Arrival {
  /** Whether this object has started to appear. */
  shown: boolean;
  /** How far it has fallen, 0 (just appeared, above) to 1 (on the counter). */
  drop: number;
  /** How solid it is, 0 (a hologram) to 1. */
  solid: number;
}

const easeOut = (t: number) => 1 - (1 - t) ** 3;
const share = (t: number) => Math.min(1, Math.max(0, t));

/** Where the object `order`th to arrive is, `elapsedMs` into the arrival. */
export function arrivalAt(elapsedMs: number, order: number): Arrival {
  const start = ARRIVAL.firstMs + order * ARRIVAL.staggerMs;
  const t = elapsedMs - start;
  return {
    shown: t >= 0,
    drop: easeOut(share(t / ARRIVAL.dropMs)),
    solid: share((t - ARRIVAL.dropMs * 0.6) / ARRIVAL.solidifyMs),
  };
}

/** When the last of `count` objects is solid. */
export function arrivalMs(count: number): number {
  if (count <= 0) return 0;
  return (
    ARRIVAL.firstMs +
    (count - 1) * ARRIVAL.staggerMs +
    ARRIVAL.dropMs * 0.6 +
    ARRIVAL.solidifyMs
  );
}

/** The view's 0-359 degrees as a turn either way: 315 is 45 to the left. */
function signedTurn(degrees: number): number {
  const turned = ((Math.round(degrees) % 360) + 360) % 360;
  return turned > 180 ? turned - 360 : turned;
}

/**
 * The 3D view's turn in words, the way it was turned: the view keeps 0-359
 * degrees, so one press of Turn left is 315, said as "45° left".
 */
export function turnText(degrees: number): string {
  const turn = signedTurn(degrees);
  if (turn === 0) return "From the front, as the photo was taken";
  if (turn === 180) return "Turned 180°, looking from the back";
  return `Turned ${Math.abs(turn)}° ${turn > 0 ? "right" : "left"} of the photo's view`;
}

/** The same, short, for the view's label: "45° left". */
export function turnLabel(degrees: number): string {
  const turn = signedTurn(degrees);
  if (turn === 0) return "photo's view";
  if (turn === 180) return "180°";
  return `${Math.abs(turn)}° ${turn > 0 ? "right" : "left"}`;
}
