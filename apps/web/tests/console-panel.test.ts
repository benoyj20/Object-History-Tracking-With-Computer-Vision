import assert from "node:assert/strict";
import test from "node:test";
import {
  PANEL_TABS,
  isPanelTab,
  keyBelongsToTarget,
  revealScrollTop,
  tabAfterKey,
} from "../lib/console-panel";

test("the panel's tabs are in reading order, Ask first", () => {
  assert.deepEqual(
    PANEL_TABS.map((tab) => tab.id),
    ["ask", "photo", "changes", "moves", "compare", "detector", "where"],
  );
  assert.equal(isPanelTab("changes"), true);
  assert.equal(isPanelTab("history"), false);
});

test("arrow keys move between tabs and wrap; Home and End go to the ends", () => {
  assert.equal(tabAfterKey("ArrowRight", 0, 6), 1);
  assert.equal(tabAfterKey("ArrowRight", 5, 6), 0);
  assert.equal(tabAfterKey("ArrowLeft", 0, 6), 5);
  assert.equal(tabAfterKey("ArrowLeft", 3, 6), 2);
  assert.equal(tabAfterKey("Home", 4, 6), 0);
  assert.equal(tabAfterKey("End", 1, 6), 5);
  assert.equal(tabAfterKey("Enter", 1, 6), null);
});

test("an entry already in view leaves the scroll where it is", () => {
  const view = { top: 100, height: 400, scrollTop: 50 };
  assert.equal(revealScrollTop(view, { top: 150, height: 60 }), 50);
});

test("an entry below the view scrolls up just enough to show it", () => {
  const view = { top: 100, height: 400, scrollTop: 50 };
  // Its bottom is at 560, 60 px past the view's bottom at 500.
  assert.equal(revealScrollTop(view, { top: 500, height: 60 }), 110);
});

test("an entry above the view, or taller than it, lines up with its top", () => {
  const view = { top: 100, height: 400, scrollTop: 300 };
  assert.equal(revealScrollTop(view, { top: 40, height: 60 }), 240);
  assert.equal(revealScrollTop(view, { top: 300, height: 900 }), 500);
});

test("the margin keeps a little of the neighbouring entries in view", () => {
  const view = { top: 0, height: 400, scrollTop: 0 };
  assert.equal(revealScrollTop(view, { top: 380, height: 40 }, 16), 36);
  assert.equal(
    revealScrollTop({ ...view, scrollTop: 200 }, { top: -50, height: 40 }, 16),
    134,
  );
});

test("a focused tab or slider keeps only its own keys; a field keeps every key", () => {
  for (const key of ["ArrowLeft", "ArrowRight", "Home", "End", "PageUp"])
    assert.equal(keyBelongsToTarget("navigation", key), true, key);
  for (const key of ["m", "M", "b", "+", "-", "0"])
    assert.equal(keyBelongsToTarget("navigation", key), false, key);
  assert.equal(keyBelongsToTarget("text", "m"), true);
  assert.equal(keyBelongsToTarget("text", "ArrowLeft"), true);
  assert.equal(keyBelongsToTarget("other", "ArrowLeft"), false);
  assert.equal(keyBelongsToTarget("other", "m"), false);
});
