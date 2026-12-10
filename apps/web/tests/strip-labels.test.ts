import assert from "node:assert/strict";
import test from "node:test";
import {
  anchorAt,
  labelRows,
  labelSpan,
  type StripLabel,
} from "../lib/strip-labels";

/*
 * Change labels on the landing page's object strip: taken away above the line, put
 * down below it, each side placed with labelRows. The strip runs from 14 to 386 units;
 * with 10 photos the marks are about 41 units apart, so two changes of one kind on
 * neighbouring photos (a count going 2, 1, 0) would overlap on one line.
 */

const bounds = { left: 14, right: 386, fontSize: 11 };
const gap = (bounds.right - bounds.left) / 9;
/** The mark midway between photo i and photo i + 1 of a 10-photo strip. */
const between = (i: number) => bounds.left + gap * (i + 0.5);

function overlaps(a: [number, number], b: [number, number]): boolean {
  return a[0] < b[1] && b[0] < a[1];
}

test("labels far apart share the row nearest the strip", () => {
  const labels: StripLabel[] = [
    { x: between(1), text: "taken away" },
    { x: between(6), text: "put down" },
  ];
  assert.deepEqual(labelRows(labels, bounds), [0, 0]);
});

test("changes of one kind on neighbouring photos stack instead of overlapping", () => {
  // Two cups taken away one after the other: 4-5, then 5-6.
  const labels: StripLabel[] = [
    { x: between(4), text: "taken away" },
    { x: between(5), text: "taken away" },
  ];
  assert.ok(
    overlaps(labelSpan(labels[0]!, bounds), labelSpan(labels[1]!, bounds)),
    "the two labels collide on one row",
  );
  assert.deepEqual(labelRows(labels, bounds), [0, 1]);
});

test("no two labels on one row overlap, in any input order", () => {
  const labels: StripLabel[] = [
    { x: between(7), text: "put down" },
    { x: between(1), text: "taken away" },
    { x: between(6), text: "taken away" },
    { x: between(2), text: "put down" },
    { x: between(5), text: "put down" },
    { x: between(4), text: "taken away" },
  ];
  const rows = labelRows(labels, bounds);
  const spans = labels.map((label) => labelSpan(label, bounds));
  for (let a = 0; a < labels.length; a++) {
    for (let b = a + 1; b < labels.length; b++) {
      if (rows[a] !== rows[b]) continue;
      assert.ok(
        !overlaps(spans[a]!, spans[b]!),
        `${labels[a]!.text} at ${labels[a]!.x} and ${labels[b]!.text} at ${labels[b]!.x} share row ${rows[a]}`,
      );
    }
  }
  // Two rows are enough when only neighbouring changes collide.
  assert.equal(Math.max(...rows), 1);
});

test("a label near either end stays inside the strip", () => {
  assert.equal(anchorAt(20, bounds.left, bounds.right), "start");
  assert.equal(anchorAt(380, bounds.left, bounds.right), "end");
  assert.equal(anchorAt(200, bounds.left, bounds.right), "middle");
  const [start] = labelSpan({ x: 20, text: "taken away" }, bounds);
  const [, end] = labelSpan({ x: 380, text: "taken away" }, bounds);
  assert.ok(start >= bounds.left);
  assert.ok(end <= bounds.right);
});

test("no labels need no rows", () => {
  assert.deepEqual(labelRows([], bounds), []);
});
