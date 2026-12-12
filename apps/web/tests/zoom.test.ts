import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_ZOOM,
  NO_ZOOM,
  SWIPE_MAX_MS,
  SWIPE_MIN_PX,
  SWIPE_SIDEWAYS_RATIO,
  clampView,
  isZoomed,
  panBy,
  swipeStep,
  viewOfCrop,
  zoomAt,
} from "../lib/zoom";
import { RENDERED_OBJECTS } from "../lib/counter-render";

const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test("zooming keeps the point under the pointer still", () => {
  const focus = { x: 0.25, y: 0.75 };
  const before = { x: 0.25, y: 0.75 }; // photo point under the focus at no zoom
  const view = zoomAt(NO_ZOOM, 2, focus);
  close(view.scale, 2);
  close(view.x + view.scale * before.x, focus.x);
  close(view.y + view.scale * before.y, focus.y);
});

test("the photo always covers its frame", () => {
  const view = panBy(zoomAt(NO_ZOOM, 2), 5, -5);
  assert.deepEqual(view, { scale: 2, x: 0, y: -1 });
  assert.deepEqual(panBy(NO_ZOOM, 0.3, 0.3), NO_ZOOM);
});

test("zoom stays between 1 and the maximum", () => {
  assert.equal(zoomAt(NO_ZOOM, 0.5).scale, 1);
  assert.equal(zoomAt(NO_ZOOM, 100).scale, MAX_ZOOM);
  assert.equal(isZoomed(clampView({ scale: 0.2, x: 1, y: 1 })), false);
});

test("a close-up crop fills the frame: its corners land on the frame's corners", () => {
  const crop = { x: 0.2, y: 0.3, w: 0.4 };
  const view = viewOfCrop(crop);
  assert.equal(view.scale, 2.5);
  // A point at fraction p of the photo is drawn at x + scale * p.
  assert.ok(Math.abs(view.x + view.scale * crop.x) < 1e-9);
  assert.ok(Math.abs(view.x + view.scale * (crop.x + crop.w) - 1) < 1e-9);
  assert.ok(Math.abs(view.y + view.scale * crop.y) < 1e-9);
  assert.ok(Math.abs(view.y + view.scale * (crop.y + crop.w) - 1) < 1e-9);
});

test("every rendered object's close-up is a crop the zoom can show exactly", () => {
  for (const object of RENDERED_OBJECTS) {
    const { x, y, w, h } = object.closeup;
    // Same aspect as the frame, so one scale fits both ways.
    assert.ok(Math.abs(w - h) < 1e-3, object.className);
    assert.ok(
      x >= 0 && y >= 0 && x + w <= 1.0001 && y + h <= 1.0001,
      object.className,
    );
    const box = object.box;
    assert.ok(box.x >= x && box.y >= y, object.className);
    assert.ok(
      box.x + box.w <= x + w + 1e-3 && box.y + box.h <= y + h + 1e-3,
      object.className,
    );
    const view = viewOfCrop(object.closeup);
    assert.ok(view.scale > 1.2 && view.scale <= MAX_ZOOM, object.className);
  }
});

test("a swipe left asks for the next photo, right for the previous", () => {
  assert.equal(swipeStep(-120, 10, 200), 1);
  assert.equal(swipeStep(120, -10, 200), -1);
});

test("a short, slow or mostly vertical swipe changes nothing", () => {
  assert.equal(swipeStep(-(SWIPE_MIN_PX - 1), 0, 200), null);
  assert.equal(swipeStep(-SWIPE_MIN_PX, 0, 200), 1);
  assert.equal(swipeStep(-120, 0, SWIPE_MAX_MS + 1), null);
  assert.equal(swipeStep(-120, 120 / SWIPE_SIDEWAYS_RATIO + 1, 200), null);
  assert.equal(swipeStep(0, 200, 100), null);
});
