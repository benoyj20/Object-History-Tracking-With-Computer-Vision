import assert from "node:assert/strict";
import test from "node:test";
import { objectHistory } from "../lib/counter-history";
import { COUNTER_RENDER, RENDERED_OBJECTS } from "../lib/counter-render";
import {
  DEMO_CHANGES,
  DEMO_PHOTOS,
  type DemoChange,
  type DemoPhoto,
} from "../lib/landing-demo";
import { countsAt } from "../lib/landing-story";

const STAGED = COUNTER_RENDER.photoIndex;

test("the render shows exactly what the staged demo photo confirms: one of each", () => {
  const counts = countsAt(DEMO_PHOTOS, DEMO_CHANGES, STAGED);
  const onCounter = [...counts.entries()]
    .filter(([, n]) => n > 0)
    .map(([name]) => name)
    .sort();
  assert.deepEqual(RENDERED_OBJECTS.map((o) => o.className).sort(), onCounter);
  for (const name of onCounter) assert.equal(counts.get(name), 1);
  assert.equal(DEMO_PHOTOS[STAGED]?.time, "9:42 am");
});

test("rendered outlines are closed paths inside the image", () => {
  for (const object of RENDERED_OBJECTS) {
    assert.match(object.outline, /^(M[\d LZ]+Z)+$/);
    const { x, y, w, h } = object.box;
    assert.ok(x >= 0 && y >= 0 && x + w <= 1 && y + h <= 1, object.className);
  }
});

test("the spoon was put down between two photos and is still there", () => {
  const spoon = objectHistory("spoon", DEMO_PHOTOS, DEMO_CHANGES, STAGED);
  assert.equal(spoon.since, "between 9:30 and 9:36 am");
  assert.deepEqual(
    spoon.entries.map((e) => [e.time, e.title, e.relation]),
    [
      ["9:30–9:36 am", "Put down", "before"],
      ["9:54 am", "Still there", "after"],
    ],
  );
  assert.equal(spoon.photosSeen, 4);
  assert.equal(spoon.slips, 0);
  assert.equal(spoon.story, "Put down between 9:30 and 9:36 am.");
});

test("the knife leaves just after the staged photo, which the history says", () => {
  const knife = objectHistory("knife", DEMO_PHOTOS, DEMO_CHANGES, STAGED);
  assert.equal(knife.since, "the first photo, 9:00 am");
  const taken = knife.entries.find((e) => e.title === "Taken away");
  assert.equal(taken?.relation, "after");
  assert.match(taken?.detail ?? "", /Just after this photo\.$/);
  assert.equal(knife.entries.at(-1)?.title, "Taken away"); // never "Still there"
  assert.equal(
    knife.story,
    "Taken away between 9:42 and 9:48 am, just after this photo.",
  );
});

test("a cup leaving does not say which cup: the count drops from 2 to 1", () => {
  const cup = objectHistory("cup", DEMO_PHOTOS, DEMO_CHANGES, STAGED);
  assert.deepEqual(
    cup.entries.map((e) => e.title),
    ["Already there", "One taken away", "Still there"],
  );
  assert.equal(
    cup.entries[0]?.detail,
    "in the first photo, 9:00 am: 2 of them.",
  );
  assert.equal(
    cup.story,
    "There were 2 until one was taken away between 9:12 and 9:18 am.",
  );
});

test("an object with no changes says so", () => {
  const plate = objectHistory("plate", DEMO_PHOTOS, DEMO_CHANGES, STAGED);
  assert.equal(plate.story, "No changes all morning.");
  assert.equal(plate.photosSeen, 10);
});

test("a photo the detector missed counts as a slip, not a removal", () => {
  const photos: DemoPhoto[] = [0, 1, 2].map((i) => ({
    src: `/p${i}.webp`,
    time: `9:0${i} am`,
    iso: `2026-12-01T09:0${i}:00-05:00`,
    boxes: i === 1 ? [] : [{ className: "plate", x: 0, y: 0, w: 0.1, h: 0.1 }],
  }));
  const plate = objectHistory("plate", photos, [], 1);
  assert.deepEqual(plate.counts, [1, 1, 1]);
  assert.equal(plate.photosSeen, 2);
  assert.equal(plate.slips, 1);
  assert.equal(plate.story, "No changes all morning.");
});

test("more than one leaving at once is counted, not reported as one", () => {
  const photos: DemoPhoto[] = [0, 1].map((i) => ({
    src: `/p${i}.webp`,
    time: `9:0${i} am`,
    iso: `2026-12-01T09:0${i}:00-05:00`,
    boxes: [],
  }));
  const change: DemoChange = {
    className: "cup",
    change: "removed",
    before: 3,
    after: 1,
    fromIndex: 0,
    toIndex: 1,
  };
  const cup = objectHistory("cup", photos, [change], 1);
  assert.equal(
    cup.entries.find((e) => e.mark === "between")?.title,
    "2 taken away",
  );
  assert.match(cup.story, /^There were 3 until 2 were taken away/);
});

test("a photo outside the morning is refused", () => {
  assert.throws(
    () => objectHistory("cup", DEMO_PHOTOS, DEMO_CHANGES, DEMO_PHOTOS.length),
    RangeError,
  );
});
