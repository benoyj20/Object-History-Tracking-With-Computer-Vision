import assert from "node:assert/strict";
import test from "node:test";
import { WIPE_INTRO, wipeIntroAt, wipeKey } from "../lib/wipe";

test("arrow keys step the divider, Shift steps further, and it stays in the frame", () => {
  assert.equal(wipeKey(0.5, "ArrowRight", false), 0.55);
  assert.equal(wipeKey(0.5, "ArrowLeft", true), 0.25);
  assert.equal(wipeKey(0.98, "ArrowUp", false), 1);
  assert.equal(wipeKey(0.02, "ArrowDown", true), 0);
  assert.equal(wipeKey(0.4, "Home", false), 0);
  assert.equal(wipeKey(0.4, "End", false), 1);
  assert.equal(wipeKey(0.4, "a", false), null);
});

test("the opening sweep runs once from its start to the middle and stays there", () => {
  assert.equal(wipeIntroAt(0), WIPE_INTRO.fromShare);
  assert.equal(wipeIntroAt(WIPE_INTRO.ms), WIPE_INTRO.toShare);
  assert.equal(wipeIntroAt(WIPE_INTRO.ms * 5), WIPE_INTRO.toShare);
  const mid = wipeIntroAt(WIPE_INTRO.ms / 2);
  assert.ok(mid < WIPE_INTRO.fromShare && mid > WIPE_INTRO.toShare);
});
