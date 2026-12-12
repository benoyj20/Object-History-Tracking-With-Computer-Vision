import type { AskResponse, Problem } from "./schemas";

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
