import assert from "node:assert/strict";
import test from "node:test";
import { besideText } from "../lib/beside";

const near = (
  label: string,
  horizontal: "left" | "right" | null,
  vertical: "above" | "below" | null,
) => ({ label, horizontal, vertical });

test("a photo's only box has nothing beside it", () => {
  assert.equal(besideText([]), null);
});

test("a box wholly to one side is left or right of its neighbour", () => {
  assert.equal(
    besideText([near("plate 1", "right", null)]),
    "right of plate 1",
  );
  assert.equal(besideText([near("cup 2", "left", null)]), "left of cup 2");
});

test("up and down say in the photo, so above never reads as on top", () => {
  assert.equal(
    besideText([near("plate 1", null, "above")]),
    "above plate 1 in the photo",
  );
  assert.equal(
    besideText([near("plate 1", "left", "below")]),
    "below and left of plate 1 in the photo",
  );
});

test("overlapping boxes get no side, only that the boxes overlap", () => {
  assert.equal(
    besideText([near("spoon 1", null, null), near("cup 2", null, null)]),
    "its box overlaps spoon 1’s and cup 2’s",
  );
});

test("past two overlapping boxes, the rest are counted", () => {
  assert.equal(
    besideText([
      near("plate 1", null, null),
      near("cup 2", null, null),
      near("spoon 1", null, null),
      near("fork 1", null, null),
    ]),
    "its box overlaps plate 1’s, cup 2’s and 2 more",
  );
});

test("equally near neighbours on one side are named together", () => {
  assert.equal(
    besideText([
      near("cup 1", "right", null),
      near("knife 1", "right", null),
      near("plate 1", null, null),
    ]),
    "right of cup 1 and knife 1; its box overlaps plate 1’s",
  );
});

test("no wording claims the objects are close", () => {
  const all = [
    besideText([near("plate 1", "right", null)]),
    besideText([near("plate 1", null, "below")]),
    besideText([near("plate 1", null, null)]),
  ].join(" ");
  assert.doesNotMatch(all, /\b(just|near|next to|close|beside|on top)\b/);
});
