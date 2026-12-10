import assert from "node:assert/strict";
import test, { describe, it } from "node:test";
import { parseAnswer, parseRuns, splitMentions } from "../lib/answer-text";

describe("parseRuns", () => {
  it("splits bold spans", () => {
    assert.deepEqual(parseRuns("was **between 9:12 and 9:18 am**. The"), [
      { text: "was ", strong: false },
      { text: "between 9:12 and 9:18 am", strong: true },
      { text: ". The", strong: false },
    ]);
  });

  it("keeps an unpaired marker literal", () => {
    assert.deepEqual(parseRuns("2 ** 3"), [{ text: "2 ** 3", strong: false }]);
  });

  it("returns nothing for an empty line", () => {
    assert.deepEqual(parseRuns(""), []);
  });
});

describe("parseAnswer", () => {
  it("separates paragraphs and bullet lists", () => {
    const blocks = parseAnswer(
      "The cup went from 2 to 1.\n\n- **Since then:** nothing.\n* Gap: none\n  continued.\nAfter.",
    );
    assert.deepEqual(blocks, [
      {
        kind: "paragraph",
        runs: [{ text: "The cup went from 2 to 1.", strong: false }],
      },
      {
        kind: "list",
        items: [
          [
            { text: "Since then:", strong: true },
            { text: " nothing.", strong: false },
          ],
          [{ text: "Gap: none continued.", strong: false }],
        ],
      },
      { kind: "paragraph", runs: [{ text: "After.", strong: false }] },
    ]);
  });

  it("leaves markup as literal text", () => {
    const text = '<img src=x onerror="alert(1)"> [link](https://x)';
    assert.deepEqual(parseAnswer(text), [
      { kind: "paragraph", runs: [{ text, strong: false }] },
    ]);
  });

  it("returns no blocks for blank text", () => {
    assert.deepEqual(parseAnswer("\n  \n"), []);
  });
});

test("mentions of the given classes are split out, singular or plural, whole words only", () => {
  assert.deepEqual(
    splitMentions("Two Cups and a cupboard; the glasses moved.", [
      "cup",
      "glass",
    ]),
    [
      { text: "Two ", mention: null },
      { text: "Cups", mention: "cup" },
      { text: " and a cupboard; the ", mention: null },
      { text: "glasses", mention: "glass" },
      { text: " moved.", mention: null },
    ],
  );
  assert.deepEqual(splitMentions("knives", ["knife"]), [
    { text: "knives", mention: "knife" },
  ]);
});

test("without classes, or with none named, the text is one plain piece", () => {
  assert.deepEqual(splitMentions("a cup", []), [
    { text: "a cup", mention: null },
  ]);
  assert.deepEqual(splitMentions("a plate", ["cup"]), [
    { text: "a plate", mention: null },
  ]);
});
