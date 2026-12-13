import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  askReducer,
  askSuggestions,
  CONVERSATION_IDLE_MS,
  conversationKey,
  draftKey,
  failureMessage,
  initialAskState,
  readConversation,
  retryQuestion,
  saveConversation,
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

test("answered turns are kept and come back; pending and failed ones are not", () => {
  let state = askReducer(initialAskState, { type: "submit", question: "One?" });
  assert.equal(saveConversation(state), null);
  state = askReducer(state, { type: "answered", id: 1, answer });
  state = askReducer(state, { type: "submit", question: "Two?" });
  state = askReducer(state, {
    type: "failed",
    id: 2,
    failure: { kind: "unreachable", message: "No server." },
  });
  const saved = saveConversation(state);
  assert.deepEqual(
    saved?.turns.map((turn) => turn.question),
    ["One?"],
  );
  const minuteLater = Date.parse(answer.asked_at) + 60_000;
  const read = readConversation(JSON.stringify(saved), minuteLater);
  assert.ok(read);
  const restored = askReducer(initialAskState, {
    type: "restore",
    saved: read,
  });
  assert.deepEqual(
    restored.turns.map((turn) => [turn.id, turn.question, turn.status]),
    [[1, "One?", "answered"]],
  );
  assert.equal(restored.conversationId, answer.conversation_id);
  assert.equal(restored.notice, null);
  assert.equal(restored.nextId, 2);
  // Never over a conversation already started here.
  const started = askReducer(initialAskState, {
    type: "submit",
    question: "Three?",
  });
  assert.equal(askReducer(started, { type: "restore", saved: read }), started);
});

test("stored conversations that do not parse are ignored", () => {
  const now = Date.parse(answer.asked_at);
  assert.equal(readConversation(null, now), null);
  assert.equal(readConversation("not json", now), null);
  assert.equal(
    readConversation(JSON.stringify({ conversationId: null, turns: [] }), now),
    null,
  );
  assert.equal(
    readConversation(
      JSON.stringify({
        conversationId: null,
        turns: [{ question: "One?", answer: { text: "made up" } }],
      }),
      now,
    ),
    null,
  );
  assert.notEqual(conversationKey("a"), conversationKey("b"));
});

test("answers older than the service keeps a conversation come back without it, and say so", () => {
  let state = askReducer(initialAskState, { type: "submit", question: "One?" });
  state = askReducer(state, { type: "answered", id: 1, answer });
  const raw = JSON.stringify(saveConversation(state));
  const answered = Date.parse(answer.asked_at);
  const fresh = readConversation(raw, answered + CONVERSATION_IDLE_MS);
  assert.equal(fresh?.conversationId, answer.conversation_id);
  const stale = readConversation(raw, answered + CONVERSATION_IDLE_MS + 1);
  assert.ok(stale);
  assert.equal(stale.conversationId, null);
  const restored = askReducer(initialAskState, {
    type: "restore",
    saved: stale,
  });
  assert.equal(restored.turns.length, 1);
  assert.equal(restored.conversationId, null);
  assert.match(restored.notice ?? "", /starts a new conversation/);
});

test("suggestions ask only about what this session recorded", () => {
  const change = (
    class_name: string,
    kind: "added" | "removed" | "present_at_first_photo",
  ) => ({ class_name, change: kind });
  // Nothing changed or moved: no question about a removal or a move.
  assert.deepEqual(
    askSuggestions([change("cup", "present_at_first_photo")], 0),
    [
      "What is on the counter in the last photo?",
      "Did anything change during this session?",
    ],
  );
  // The latest change names its class and what happened to it.
  assert.deepEqual(
    askSuggestions(
      [
        change("cup", "present_at_first_photo"),
        change("spoon", "removed"),
        change("knife", "added"),
      ],
      3,
    ),
    [
      "What is on the counter in the last photo?",
      "When was the last knife put down?",
      "What moved on the counter?",
    ],
  );
  assert.equal(
    askSuggestions(
      [change("knife", "added"), change("spoon", "removed")],
      0,
    )[1],
    "When was the last spoon taken away?",
  );
});

test("each session keeps its unsent question under its own key", () => {
  assert.notEqual(draftKey("a"), draftKey("b"));
  assert.notEqual(draftKey("a"), conversationKey("a"));
  assert.ok(draftKey("a").startsWith("counterlog.ask"));
});
