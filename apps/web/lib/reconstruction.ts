import type { SnapshotObject } from "./schemas";

/*
 * The 3D view: one photo's detections set on a rendered counter you can turn.
 *
 * Where each object stands comes from its box and nothing else. A photo looks
 * at the counter from the front and above, so a box's left-right centre gives
 * the object's place across the counter, and its bottom edge (where the object
 * meets the counter) how far back it stands. That is approximate, and the view
 * says so: a photo has no depth, and the view does not invent any. Cutlery
 * lies along or across the counter by its box's shape; a cup's handle and
 * everything's exact turn are unknown, so they are drawn at turn 0.
 *
 * The sprites are orthographic renders (sprites.py), so the counter and every
 * object share one projection: a point's place on screen is a dot product,
 * and an object's sprite is centred on its base point.
 */

/** Detections the detector was less than even about are drawn as holograms. */
export const GHOST_BELOW_CONFIDENCE = 0.5;
/** Share of the counter's width and depth the photo's frame spreads over. */
export const SPREAD_SHARE = 0.86;
/** The counter top's thickness, drawn as its sides, in metres. */
export const SLAB_THICKNESS_M = 0.04;
/** Room above the counter for the tallest object (the glass is 0.11 m). */
export const HEADROOM_M = 0.14;

const CUTLERY = new Set(["fork", "knife", "spoon"]);

export interface Footprint {
  /** Across (x), front to back (y) and height, in metres, at turn 0. */
  w: number;
  d: number;
  h: number;
}

export interface PlacedObject {
  /** The detection's place in the snapshot's list, for its number. */
  index: number;
  label: string;
  className: string;
  confidence: number;
  ghost: boolean;
  /** Metres on the counter from its centre: x to the right, y to the back. */
  x: number;
  y: number;
  /** Turn on the counter in degrees, counter-clockwise seen from above. */
  yawDeg: number;
}

function clamp(value: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, value));
}

/**
 * Cutlery lies across the counter when its box is at least as wide as it is
 * tall in pixels: lying front to back, the photo's angle still leaves it
 * taller than wide.
 */
export function liesAcross(
  object: SnapshotObject,
  image: { width: number; height: number },
): boolean {
  if (!CUTLERY.has(object.class_name)) return false;
  const widthPx = (object.box.right - object.box.left) * image.width;
  const heightPx = (object.box.bottom - object.box.top) * image.height;
  return widthPx >= heightPx;
}

export function placeObjects(
  objects: SnapshotObject[],
  image: { width: number; height: number },
  slab: { wM: number; dM: number },
  footprints: Record<string, Footprint>,
): PlacedObject[] {
  return objects.map((object, index) => {
    const across = liesAcross(object, image);
    const yawDeg = across ? 90 : 0;
    const footprint = footprints[object.class_name] ?? { w: 0.08, d: 0.08 };
    const width = across ? footprint.d : footprint.w;
    const depth = across ? footprint.w : footprint.d;
    const centreX = (object.box.left + object.box.right) / 2;
    // The box's bottom edge is the object's front; its middle is half a
    // footprint further back.
    const front = (0.5 - object.box.bottom) * slab.dM * SPREAD_SHARE;
    return {
      index,
      label: object.label,
      className: object.class_name,
      confidence: object.confidence,
      ghost: object.confidence < GHOST_BELOW_CONFIDENCE,
      x: clamp(
        (centreX - 0.5) * slab.wM * SPREAD_SHARE,
        slab.wM / 2 - width / 2,
      ),
      y: clamp(front + depth / 2, slab.dM / 2 - depth / 2),
      yawDeg,
    };
  });
}

export interface View {
  /** The camera's turn around the counter: 0 is the photo's own, from the front. */
  azimuthDeg: number;
  elevationDeg: number;
}

export interface Projected {
  /** Metres to the right of the counter's centre on screen. */
  sx: number;
  /** Metres below it on screen. */
  sy: number;
  /** Toward the camera: larger is nearer, so draw in increasing order. */
  depth: number;
}

/** The orthographic projection the sprites were rendered with (sprites.py). */
export function project(
  point: { x: number; y: number; z: number },
  view: View,
): Projected {
  const az = (view.azimuthDeg * Math.PI) / 180;
  const el = (view.elevationDeg * Math.PI) / 180;
  const up =
    -point.x * Math.sin(el) * Math.sin(az) +
    point.y * Math.sin(el) * Math.cos(az) +
    point.z * Math.cos(el);
  return {
    sx: point.x * Math.cos(az) + point.y * Math.sin(az),
    sy: -up,
    depth:
      point.x * Math.sin(az) * Math.cos(el) -
      point.y * Math.cos(az) * Math.cos(el) +
      point.z * Math.sin(el),
  };
}

/**
 * The sheet frame for an object turned `yawDeg` seen from `azimuthDeg`:
 * turning the object one way is turning the camera the other.
 */
export function spriteIndex(
  steps: number,
  azimuthDeg: number,
  yawDeg: number,
): number {
  if (steps <= 1) return 0;
  const relative = (((azimuthDeg - yawDeg) % 360) + 360) % 360;
  return Math.round(relative / (360 / steps)) % steps;
}

/** Back to front, so nearer objects are drawn over farther ones. */
export function drawOrder(placed: PlacedObject[], view: View): PlacedObject[] {
  return [...placed].sort(
    (a, b) =>
      project({ x: a.x, y: a.y, z: 0 }, view).depth -
      project({ x: b.x, y: b.y, z: 0 }, view).depth,
  );
}

export interface Fit {
  /** Canvas pixels per metre. */
  scale: number;
  /** Where the counter's centre falls on the canvas. */
  originX: number;
  originY: number;
}

/**
 * One scale for every turn, so the counter never grows or shrinks as it
 * turns: its diagonal must fit across, and its tipped top, sides and the
 * tallest object must fit top to bottom.
 */
export function fitView(
  width: number,
  height: number,
  slab: { wM: number; dM: number },
  elevationDeg: number,
): Fit {
  const el = (elevationDeg * Math.PI) / 180;
  const diagonal = Math.hypot(slab.wM, slab.dM);
  const tall =
    diagonal * Math.sin(el) + (SLAB_THICKNESS_M + HEADROOM_M) * Math.cos(el);
  const scale = Math.min((width * 0.94) / diagonal, (height * 0.92) / tall);
  // Centre the whole drawing: objects rise above the top, its sides drop below.
  const lift = ((HEADROOM_M - SLAB_THICKNESS_M) * Math.cos(el) * scale) / 2;
  return { scale, originX: width / 2, originY: height / 2 + lift };
}

/** A turn in degrees, kept between 0 and 360. */
export function wrapDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}
