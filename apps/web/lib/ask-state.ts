import { z } from "zod";
import {
  askResponseSchema,
  type AskResponse,
  type CountChange,
  type Problem,
} from "./schemas";

/*
 * State of the ask panel as a pure reducer, so the rules are testable:
 * one question at a time, a reply only lands on the request that is still
 * current, and a lost conversation starts over visibly.
 */

export interface Turn {
  id: number;
  question: string;
  status: "pending" | "answered" | "failed";
  answer?: AskResponse;
  failure?: AskFailure;
}

export type AskFailure =
  | { kind: "problem"; problem: Problem }
  | { kind: "unreachable"; message: string }
  | { kind: "invalid"; message: string };

export interface AskState {
  turns: Turn[];
  conversationId: string | null;
  pendingId: number | null;
  nextId: number;
  /** Set when the service forgot the conversation, so the page can say a new one began. */
  notice: string | null;
}

export const initialAskState: AskState = {
  turns: [],
  conversationId: null,
  pendingId: null,
  nextId: 1,
  notice: null,
};

export type AskAction =
  | { type: "submit"; question: string }
  | { type: "answered"; id: number; answer: AskResponse }
  | { type: "failed"; id: number; failure: AskFailure }
  | { type: "retry" }
  | { type: "restore"; saved: SavedConversation }
  | { type: "reset" };

export function askReducer(state: AskState, action: AskAction): AskState {
  switch (action.type) {
    case "submit": {
      if (state.pendingId !== null) return state;
      const question = action.question.trim();
      if (!question) return state;
      const id = state.nextId;
      return {
        ...state,
        turns: [...state.turns, { id, question, status: "pending" }],
        pendingId: id,
        nextId: id + 1,
        notice: null,
      };
    }
    case "answered": {
      if (action.id !== state.pendingId) return state;
      return {
        ...state,
        pendingId: null,
        conversationId: action.answer.conversation_id,
        turns: state.turns.map((turn) =>
          turn.id === action.id
            ? { ...turn, status: "answered", answer: action.answer }
            : turn,
        ),
      };
    }
    case "failed": {
      if (action.id !== state.pendingId) return state;
      const lost =
        action.failure.kind === "problem" &&
        (action.failure.problem.type === "conversation-not-found" ||
          action.failure.problem.type === "conversation-full");
      return {
        ...state,
        pendingId: null,
        conversationId: lost ? null : state.conversationId,
        notice: lost
          ? "The earlier conversation ended, so your next question starts a new one."
          : state.notice,
        turns: state.turns.map((turn) =>
          turn.id === action.id
            ? { ...turn, status: "failed", failure: action.failure }
            : turn,
        ),
      };
    }
    case "retry": {
      // The failed question is asked again in its own place, not added
      // below it, under a new id so a late reply to the failed attempt
      // cannot land on the new one.
      const question = retryQuestion(state);
      if (question === null) return state;
      const id = state.nextId;
      return {
        ...state,
        turns: [
          ...state.turns.slice(0, -1),
          { id, question, status: "pending" },
        ],
        pendingId: id,
        nextId: id + 1,
        notice: null,
      };
    }
    case "restore": {
      // Only into an empty panel: never over a question already asked here.
      if (state.turns.length > 0 || state.pendingId !== null) return state;
      const turns: Turn[] = action.saved.turns.map((turn, i) => ({
        id: state.nextId + i,
        question: turn.question,
        status: "answered",
        answer: turn.answer,
      }));
      return {
        ...state,
        turns,
        conversationId: action.saved.conversationId,
        nextId: state.nextId + turns.length,
        // The answers are back but the service no longer has them.
        notice:
          action.saved.conversationId === null
            ? "These answers are from earlier; the assistant no longer has them, so your next question starts a new conversation."
            : null,
      };
    }
    case "reset":
      return { ...initialAskState, nextId: state.nextId };
  }
}

/** The question to send again after a failure, if the latest turn failed. */
export function retryQuestion(state: AskState): string | null {
  const last = state.turns[state.turns.length - 1];
  return last && last.status === "failed" && state.pendingId === null
    ? last.question
    : null;
}

/** Plain words for a failed question. */
export function failureMessage(failure: AskFailure): {
  title: string;
  detail: string;
  retry: boolean;
} {
  if (failure.kind !== "problem") {
    return {
      title:
        failure.kind === "unreachable"
          ? "The history service is not reachable"
          : "Unexpected reply from the service",
      detail: failure.message,
      retry: true,
    };
  }
  const { problem } = failure;
  switch (problem.type) {
    case "assistant-unconfigured":
      return {
        title: "The assistant is not set up",
        detail: problem.detail,
        retry: false,
      };
    case "assistant-busy":
      return {
        title: problem.title,
        detail: problem.retry_after_seconds
          ? `${problem.detail} (wait about ${problem.retry_after_seconds} s)`
          : problem.detail,
        retry: true,
      };
    case "invalid-request":
      return {
        title: "That question could not be sent",
        detail: problem.detail,
        retry: false,
      };
    default:
      return { title: problem.title, detail: problem.detail, retry: true };
  }
}

/*
 * The answered part of a conversation, kept in the tab's sessionStorage per
 * session so a reload, or a visit to another session and back, does not lose
 * answers that took a paid model call. Pending and failed questions are not
 * kept: a reload cannot finish them. Read back through the same schema as a
 * fresh answer; anything that does not parse is ignored.
 */
const savedConversationSchema = z.strictObject({
  conversationId: z.string().nullable(),
  turns: z.array(
    z.strictObject({ question: z.string().min(1), answer: askResponseSchema }),
  ),
});
export type SavedConversation = z.infer<typeof savedConversationSchema>;

/** The sessionStorage key for one session's conversation. */
export function conversationKey(sessionId: string): string {
  return `counterlog.ask.v1:${sessionId}`;
}

/**
 * The sessionStorage key for one session's unsent question, kept so a
 * reload does not lose what was typed. Removed once it is sent or cleared.
 */
export function draftKey(sessionId: string): string {
  return `counterlog.ask.draft.v1:${sessionId}`;
}

/**
 * How long the history service keeps an idle conversation
 * (`CONVERSATION_IDLE_SECONDS` in packages/service/.../conversations.py).
 * A saved one older than this is shown but not continued.
 */
export const CONVERSATION_IDLE_MS = 2 * 60 * 60 * 1000;

/** What to keep of the state, or null when there is no answer to keep. */
export function saveConversation(state: AskState): SavedConversation | null {
  const turns = state.turns.flatMap((turn) =>
    turn.status === "answered" && turn.answer
      ? [{ question: turn.question, answer: turn.answer }]
      : [],
  );
  return turns.length > 0
    ? { conversationId: state.conversationId, turns }
    : null;
}

/**
 * A stored conversation, validated; null when missing or unreadable. One
 * whose newest answer is older than the service keeps an idle conversation
 * comes back without its id, so the next question starts a new
 * conversation rather than failing. (The answers' own times, not a save
 * time, which every reload would renew.)
 */
export function readConversation(
  raw: string | null,
  now: number,
): SavedConversation | null {
  if (raw === null) return null;
  try {
    const parsed = savedConversationSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.turns.length === 0) return null;
    const lastAnswered = Math.max(
      ...parsed.data.turns.map((turn) => Date.parse(turn.answer.asked_at)),
    );
    return !(now - lastAnswered <= CONVERSATION_IDLE_MS)
      ? { ...parsed.data, conversationId: null }
      : parsed.data;
  } catch {
    // Not JSON: stored by something else under our key. Start empty.
    return null;
  }
}

/**
 * Questions to start from, drawn from this session's own record, so none
 * asks about something that never happened here. `changes` are in time
 * order, as the service lists them; `moveCount` is 0 when no move was
 * recorded or moves were not recorded at all.
 */
export function askSuggestions(
  changes: readonly Pick<CountChange, "class_name" | "change">[],
  moveCount: number,
): string[] {
  const latest = changes.findLast(
    (change) => change.change === "added" || change.change === "removed",
  );
  return [
    "What is on the counter in the last photo?",
    latest === undefined
      ? "Did anything change during this session?"
      : `When was the last ${latest.class_name} ${latest.change === "added" ? "put down" : "taken away"}?`,
    ...(moveCount > 0 ? ["What moved on the counter?"] : []),
  ];
}
