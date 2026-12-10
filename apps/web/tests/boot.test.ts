import assert from "node:assert/strict";
import test from "node:test";
import { BOOT_SESSION_KEY, bootLines, shouldPlayBoot } from "../lib/boot";
import { DEMO_PHOTOS } from "../lib/landing-demo";

test("the boot sequence plays once per session", () => {
  assert.equal(shouldPlayBoot(null, false), true);
  assert.equal(shouldPlayBoot("1", false), false);
});

test("the boot sequence never plays with reduced motion", () => {
  assert.equal(shouldPlayBoot(null, true), false);
  assert.equal(shouldPlayBoot("1", true), false);
});

test("the session key is namespaced to the product", () => {
  assert.match(BOOT_SESSION_KEY, /^counterlog-/);
});

test("boot lines state only what the demo archive holds", () => {
  const lines = bootLines(DEMO_PHOTOS);
  assert.ok(lines.length >= 3);
  assert.ok(
    lines.some((line) => line.includes(`${DEMO_PHOTOS.length} frames`)),
  );
  assert.ok(lines.some((line) => line.includes("2026-12-01")));
  assert.match(lines.at(-1) ?? "", /ready/);
});

test("an empty archive says so instead of a date", () => {
  const lines = bootLines([]);
  assert.ok(lines.some((line) => line.includes("0 frames")));
  assert.ok(lines.every((line) => !line.includes("undefined")));
});
