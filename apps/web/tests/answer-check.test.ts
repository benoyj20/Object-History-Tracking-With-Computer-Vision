import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { describeAnswerCheck } from "../lib/answer-check";
import {
  answerCheckSchema,
  askResponseSchema,
  type AnswerCheck,
} from "../lib/schemas";

function fixture(name: string) {
  return askResponseSchema.parse(
    JSON.parse(
      readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"),
    ),
  );
}

test("a verified answer says every time and count matches", () => {
  const view = describeAnswerCheck(fixture("ask-answered.json").check);

  assert.deepEqual(view, {
    verified: true,
    text: "Every time and count matches the history",
  });
});

test("an unverified answer quotes the statement that was not found", () => {
  const view = describeAnswerCheck(fixture("ask-unverified.json").check);

  assert.deepEqual(view, {
    verified: false,
    text: "1 statement could not be matched to the history: “9:15 am”",
  });
});

test("several unmatched statements are counted and listed in order", () => {
  const check: AnswerCheck = {
    status: "unverified",
    claims: [
      claim("3 cups", "unsupported"),
      claim("9:18 am", "supported"),
      claim("between 9:06 and 9:12 am", "unsupported"),
    ],
  };

  assert.equal(
    describeAnswerCheck(check)?.text,
    "2 statements could not be matched to the history: “3 cups”, “between 9:06 and 9:12 am”",
  );
});

test("nothing is shown when the answer states no time or count", () => {
  assert.equal(describeAnswerCheck(fixture("ask-declined.json").check), null);
  assert.equal(describeAnswerCheck({ status: "no_claims", claims: [] }), null);
});

test("claim text stays plain text, markup included", () => {
  const view = describeAnswerCheck({
    status: "unverified",
    claims: [claim("<b>2 cups</b>", "unsupported")],
  });

  assert.match(view?.text ?? "", /“<b>2 cups<\/b>”$/);
});

test("the schema refuses unknown statuses and extra fields", () => {
  assert.equal(
    answerCheckSchema.safeParse({ status: "maybe", claims: [] }).success,
    false,
  );
  assert.equal(
    answerCheckSchema.safeParse({
      status: "verified",
      claims: [{ ...claim("1 cup", "supported"), extra: 1 }],
    }).success,
    false,
  );
});

function claim(
  text: string,
  status: "supported" | "unsupported",
): AnswerCheck["claims"][number] {
  return {
    kind: "count",
    text,
    status,
    evidence_index: status === "supported" ? 0 : null,
    field: status === "supported" ? "result.counts.cup" : null,
  };
}
