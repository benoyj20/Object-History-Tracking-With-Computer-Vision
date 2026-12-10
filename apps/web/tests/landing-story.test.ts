import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_CHANGES, DEMO_PHOTOS } from "../lib/landing-demo";
import {
  betweenText,
  countsAt,
  countsSentence,
  intervalFigure,
} from "../lib/landing-story";

test("intervals drop a repeated am/pm and keep a differing one", () => {
  assert.equal(betweenText("9:30 am", "9:36 am"), "between 9:30 and 9:36 am");
  assert.equal(
    betweenText("11:58 am", "12:04 pm"),
    "between 11:58 am and 12:04 pm",
  );
  assert.equal(intervalFigure("9:30 am", "9:36 am"), "9:30–9:36 am");
});

test("the demo morning is ten photos with its three confirmed changes", () => {
  assert.equal(DEMO_PHOTOS.length, 10);
  assert.deepEqual(
    DEMO_CHANGES.map(
      (c) => `${c.className} ${c.change} ${c.fromIndex}->${c.toIndex}`,
    ),
    ["cup removed 2->3", "spoon added 5->6", "knife removed 7->8"],
  );
  // Every change is bracketed by neighbouring photos, never a single moment.
  for (const change of DEMO_CHANGES) {
    assert.equal(change.toIndex - change.fromIndex, 1);
  }
});

test("counts follow the confirmed changes, in words", () => {
  assert.equal(
    countsSentence(countsAt(DEMO_PHOTOS, DEMO_CHANGES, 0)),
    "2 cups, a fork, a glass, a knife and a plate",
  );
  assert.equal(
    countsSentence(countsAt(DEMO_PHOTOS, DEMO_CHANGES, 9)),
    "a cup, a fork, a glass, a plate and a spoon",
  );
  assert.equal(countsSentence(new Map()), "nothing");
});
