/*
 * Zoom and pan for the photo, as plain arithmetic so it can be tested. A view
 * is a scale and a translation, both as fractions of the photo's frame:
 * a point at fraction p of the photo is drawn at x + scale * p. The photo
 * always covers its frame, so there is never empty space at an edge.
 */

export interface ZoomView {
  scale: number;
  x: number;
  y: number;
}

export const NO_ZOOM: ZoomView = { scale: 1, x: 0, y: 0 };
export const MAX_ZOOM = 6;
/** Each zoom button press or key multiplies or divides the scale by this. */
export const ZOOM_STEP = 1.5;
/** Above this scale the full-size photo is loaded, since 1280 px starts to blur. */
export const FULL_SIZE_FROM_SCALE = 1.6;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** Keep the photo covering the frame: the translation stays within [1 - scale, 0]. */
export function clampView(view: ZoomView): ZoomView {
  const scale = clamp(view.scale, 1, MAX_ZOOM);
  return {
    scale,
    x: clamp(view.x, 1 - scale, 0),
    y: clamp(view.y, 1 - scale, 0),
  };
}

/** Zoom by `factor`, keeping the point under `focus` (fractions of the frame) still. */
export function zoomAt(
  view: ZoomView,
  factor: number,
  focus: { x: number; y: number } = { x: 0.5, y: 0.5 },
): ZoomView {
  const scale = clamp(view.scale * factor, 1, MAX_ZOOM);
  const photoX = (focus.x - view.x) / view.scale;
  const photoY = (focus.y - view.y) / view.scale;
  return clampView({
    scale,
    x: focus.x - scale * photoX,
    y: focus.y - scale * photoY,
  });
}

/** Move by a drag of (dx, dy), as fractions of the frame. */
export function panBy(view: ZoomView, dx: number, dy: number): ZoomView {
  return clampView({ ...view, x: view.x + dx, y: view.y + dy });
}

export function isZoomed(view: ZoomView): boolean {
  return view.scale > 1.001;
}

/**
 * The view that fills the frame with `crop`, a region of the photo with the frame's own
 * aspect ratio (fractions of the photo). Used to zoom onto one object's close-up.
 */
export function viewOfCrop(crop: {
  x: number;
  y: number;
  w: number;
}): ZoomView {
  const scale = 1 / crop.w;
  return clampView({ scale, x: -crop.x * scale, y: -crop.y * scale });
}

/** A swipe must cross this many CSS px sideways... */
export const SWIPE_MIN_PX = 48;
/** ...mostly sideways (|dx| at least this many times |dy|)... */
export const SWIPE_SIDEWAYS_RATIO = 1.5;
/** ...and within this time, so a slow drag is not taken for one. */
export const SWIPE_MAX_MS = 800;

/**
 * Which photo a touch swipe on the unzoomed photo asks for: 1 (next) when it
 * went left, as in a photo viewer, -1 (previous) when it went right, null
 * when it was too short, too slow or not mostly sideways.
 */
export function swipeStep(
  dxPx: number,
  dyPx: number,
  durationMs: number,
): 1 | -1 | null {
  if (
    Math.abs(dxPx) < SWIPE_MIN_PX ||
    Math.abs(dxPx) < SWIPE_SIDEWAYS_RATIO * Math.abs(dyPx) ||
    durationMs > SWIPE_MAX_MS
  )
    return null;
  return dxPx < 0 ? 1 : -1;
}
