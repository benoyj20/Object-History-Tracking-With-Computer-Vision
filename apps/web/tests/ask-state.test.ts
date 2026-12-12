import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  askReducer,
  failureMessage,
  initialAskState,
  retryQuestion,
} from "../lib/ask-state";
import { askResponseSchema, problemSchema } from "../lib/schemas";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const answer = askResponseSchema.parse(fixture("ask-answered.json"));

test("one question at a time", () => {
  const first = askReducer(initialAskState, {
    type: "submit",
    question: "One?",
  });
  const second = askReducer(first, { type: "submit", question: "Two?" });
  assert.equal(second, first);
  assert.equal(
    askReducer(initialAskState, { type: "submit", question: "   " }),
    initialAskState,
  );
});

test("a stale reply never replaces the current question", () => {
  let state = askReducer(initialAskState, { type: "submit", question: "One?" });
  state = askReducer(state, { type: "answered", id: 1, answer });
  state = askReducer(state, { type: "submit", question: "Two?" });
  const stale = askReducer(state, { type: "answered", id: 1, answer });
  assert.equal(stale, state);
  assert.equal(state.conversationId, answer.conversation_id);
});

test("a lost conversation starts over and says so", () => {
  let state = askReducer(initialAskState, { type: "submit", question: "One?" });
  state = askReducer(state, { type: "answered", id: 1, answer });
  state = askReducer(state, { type: "submit", question: "Two?" });
  const problem = problemSchema.parse(
    fixture("problem-conversation-not-found.json"),
  );
  state = askReducer(state, {
    type: "failed",
    id: 2,
    failure: { kind: "problem", problem },
  });
  assert.equal(state.conversationId, null);
  assert.match(state.notice ?? "", /new one/);
  assert.equal(retryQuestion(state), "Two?");
});

test("asking again replaces the failed turn instead of adding one", () => {
  let state = askReducer(initialAskState, { type: "submit", question: "One?" });
  state = askReducer(state, { type: "answered", id: 1, answer });
  state = askReducer(state, { type: "submit", question: "Two?" });
  state = askReducer(state, {
    type: "failed",
    id: 2,
    failure: { kind: "unreachable", message: "No server." },
  });
  state = askReducer(state, { type: "retry" });
  assert.deepEqual(
    state.turns.map((turn) => [turn.question, turn.status]),
    [
      ["One?", "answered"],
      ["Two?", "pending"],
    ],
  );
  assert.equal(state.pendingId, 3);
  // A late reply to the failed attempt does not land on the new one.
  assert.equal(askReducer(state, { type: "answered", id: 2, answer }), state);
  // Nothing to ask again while it is pending.
  assert.equal(askReducer(state, { type: "retry" }), state);
});

test("each failure says what to do", () => {
  const unconfigured = problemSchema.parse(
    fixture("problem-assistant-unconfigured.json"),
  );
  assert.equal(
    failureMessage({ kind: "problem", problem: unconfigured }).retry,
    false,
  );
  const busy = problemSchema.parse(fixture("problem-assistant-busy.json"));
  assert.match(
    failureMessage({ kind: "problem", problem: busy }).detail,
    /wait about 5 s/,
  );
  assert.equal(
    failureMessage({ kind: "unreachable", message: "down" }).retry,
    true,
  );
});
