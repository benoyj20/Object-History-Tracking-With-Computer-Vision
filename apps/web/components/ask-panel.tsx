"use client";

import {
  useEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { AnswerText } from "@/components/answer-text";
import { AttentionMark, CheckMark, DisclosureMark } from "@/components/marks";
import { EvidencePhotos } from "@/components/evidence-photos";
import { PanelHeading } from "@/components/panel-heading";
import { describeAnswerCheck } from "@/lib/answer-check";
import {
  askReducer,
  conversationKey,
  draftKey,
  failureMessage,
  initialAskState,
  readConversation,
  retryQuestion,
  saveConversation,
  type AskFailure,
  type Turn,
} from "@/lib/ask-state";
import {
  citedInstants,
  classPhotos,
  describeEvidence,
  evidencePhotos,
  type EvidencePhoto,
} from "@/lib/evidence";
import { formatMoment, plural } from "@/lib/format";
import {
  askResponseSchema,
  MAX_QUESTION_CHARACTERS,
  problemSchema,
  type AskResponse,
} from "@/lib/schemas";
import { cn } from "@/lib/utils";

/*
 * Questions to the assistant. One question runs at a time; a reply is applied
 * only to the question that is still pending. A pending request is aborted only
 * when the panel unmounts, because the service cannot stop a question halfway
 * and the conversation would otherwise hold a turn the reader never saw.
 */

async function sendQuestion(
  question: string,
  conversationId: string | null,
  sessionId: string,
  signal: AbortSignal,
): Promise<
  { ok: true; answer: AskResponse } | { ok: false; failure: AskFailure }
> {
  let response: Response;
  try {
    response = await fetch("/api/ask", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        question,
        conversation_id: conversationId,
        session_id: sessionId,
      }),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    return {
      ok: false,
      failure: {
        kind: "unreachable",
        message: "This page could not reach its server.",
      },
    };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {
      ok: false,
      failure: {
        kind: "invalid",
        message: `The reply was not readable (HTTP ${response.status}).`,
      },
    };
  }
  if (!response.ok) {
    const problem = problemSchema.safeParse(body);
    return problem.success
      ? { ok: false, failure: { kind: "problem", problem: problem.data } }
      : {
          ok: false,
          failure: {
            kind: "invalid",
            message: `The question failed (HTTP ${response.status}).`,
          },
        };
  }
  const answer = askResponseSchema.safeParse(body);
  return answer.success
    ? { ok: true, answer: answer.data }
    : {
        ok: false,
        failure: {
          kind: "invalid",
          message: "The answer did not match the expected format.",
        },
      };
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span className="tabular">
      {Math.max(0, Math.round((now - since) / 1000))} s
    </span>
  );
}

/** `delayed` hides it for the first moments, so quick answers do not flash a spinner. */
function Spinner({ delayed = false }: { delayed?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex", delayed && "appear-later")}
    >
      <span className="inline-block size-4 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none" />
    </span>
  );
}

function TurnView({
  turn,
  onJump,
  onRetry,
}: {
  turn: Turn;
  onJump: (session: string, at: string, className: string | null) => void;
  /** Null where the question cannot be asked again (any turn but the last). */
  onRetry: (() => void) | null;
}) {
  const [pendingSince] = useState(() => Date.now());
  // Only the photos the answer's matched statements rest on, not everything
  // its lookups returned; all of them when it states nothing the check read.
  const cited = turn.answer
    ? citedInstants(turn.answer.evidence, turn.answer.check)
    : null;
  const photos = turn.answer
    ? evidencePhotos(turn.answer.evidence, Number.MAX_SAFE_INTEGER, cited)
    : null;
  // A word in the answer naming a class points at the first of those photos
  // that shows a change or move of it.
  const pointers = turn.answer
    ? classPhotos(turn.answer.evidence, cited)
    : new Map<string, EvidencePhoto>();
  const check = turn.answer ? describeAnswerCheck(turn.answer.check) : null;
  return (
    <article
      className="flex flex-col gap-2"
      aria-busy={turn.status === "pending"}
    >
      <p className="self-end rounded-[3px] rounded-br-[3px] bg-ink px-4 py-2.5 text-stone whitespace-pre-wrap break-words">
        <span className="sr-only">You asked: </span>
        {turn.question}
      </p>
      {turn.status === "pending" ? (
        <p className="flex items-center gap-2 text-sm text-graphite">
          <Spinner /> Looking through the history…{" "}
          <Elapsed since={pendingSince} />
        </p>
      ) : null}
      {turn.status === "answered" && turn.answer ? (
        <div className="rounded-[3px] rounded-bl-[3px] border border-rule bg-surface px-4 py-3">
          {turn.answer.outcome !== "answered" ? (
            <p className="mb-1 text-xs font-semibold tracking-wide text-graphite">
              {turn.answer.outcome === "declined"
                ? "The assistant did not answer this"
                : "Incomplete answer"}
            </p>
          ) : null}
          <AnswerText
            text={turn.answer.text}
            mentions={[...pointers.keys()]}
            onMention={(name) => {
              const photo = pointers.get(name);
              if (photo) onJump(photo.session, photo.at, name);
            }}
            // Names the photo the word opens (the newest change or move of
            // that class among the answer's photos), which may not be the photo a
            // sentence is about, such as the latest one.
            mentionLabel={(name) => {
              const photo = pointers.get(name);
              return photo
                ? `show the photo at ${formatMoment(photo.at, true)}: ${photo.title}`
                : "show in the photo";
            }}
          />
          {check ? (
            <p
              className={cn(
                "mt-2 flex items-start gap-1.5 text-xs break-words",
                check.verified ? "text-graphite" : "font-medium text-ink",
              )}
            >
              {check.verified ? (
                <CheckMark className="text-plate" />
              ) : (
                <AttentionMark className="text-danger" />
              )}
              <span className="min-w-0">{check.text}</span>
            </p>
          ) : null}
          <p className="mt-3 text-xs text-graphite">
            {turn.answer.history_through
              ? `Based on photos up to ${formatMoment(turn.answer.history_through.captured_at)}`
              : "Based on the recorded photos"}
          </p>
          {photos ? (
            <EvidencePhotos
              photos={photos.photos}
              onJump={onJump}
              className="mt-3"
            />
          ) : null}
          {turn.answer.evidence.length > 0 ? (
            <details className="group mt-2">
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-ink list-none justify-between gap-4 [&::-webkit-details-marker]:hidden">
                What the assistant looked up ({turn.answer.evidence.length})
                <DisclosureMark />
              </summary>
              <ul className="mt-1 flex flex-col gap-2">
                {turn.answer.evidence.map((item, i) => {
                  const view = describeEvidence(item);
                  return (
                    <li
                      key={i}
                      className={cn(
                        "rounded-[3px] bg-sunken px-3 py-2 text-sm",
                        view.isError && "border border-danger/40",
                      )}
                    >
                      <p className="font-medium text-ink">{view.title}</p>
                      {view.detail ? (
                        <p className="text-graphite break-words">
                          {view.detail}
                        </p>
                      ) : null}
                      {view.jump ? (
                        <button
                          type="button"
                          className="mt-1 min-h-11 font-medium text-ink underline underline-offset-4"
                          onClick={() =>
                            view.jump &&
                            onJump(
                              view.jump.session,
                              view.jump.at,
                              view.jump.className,
                            )
                          }
                        >
                          Show the photo at {formatMoment(view.jump.at, true)}
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </details>
          ) : (
            <p className="mt-1 text-xs text-graphite">
              No history lookups were made for this answer.
            </p>
          )}
        </div>
      ) : null}
      {turn.status === "failed" && turn.failure ? (
        <FailureView failure={turn.failure} onRetry={onRetry} />
      ) : null}
    </article>
  );
}

function FailureView({
  failure,
  onRetry,
}: {
  failure: AskFailure;
  onRetry: (() => void) | null;
}) {
  const message = failureMessage(failure);
  return (
    <div
      role="alert"
      className="rounded-[3px] border border-danger/50 bg-surface px-4 py-3"
    >
      <p className="font-medium text-ink">{message.title}</p>
      <p className="text-sm text-graphite break-words">{message.detail}</p>
      {message.retry && onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 min-h-11 rounded-[3px] border border-rule px-4 text-sm font-medium text-ink hover:border-rule-strong"
        >
          Try again
        </button>
      ) : null}
    </div>
  );
}

/** The kept draft never changes behind the page's back (sessionStorage is per tab). */
function noSubscription() {
  return () => {};
}

function readStoredDraft(sessionId: string): string | null {
  try {
    return window.sessionStorage.getItem(draftKey(sessionId));
  } catch {
    return null;
  }
}

export function AskPanel({
  sessionId,
  suggestions,
  configured,
  unconfiguredDetail,
  onJump,
  fill = false,
}: {
  /** Questions are about this session alone; the service sees nothing else. */
  sessionId: string;
  /**
   * Questions to start from. Choosing one puts it in the box rather than
   * sending it: each question is a paid call, and the reader may want
   * another class or time.
   */
  suggestions: readonly string[];
  configured: boolean;
  unconfiguredDetail: string | null;
  onJump: (session: string, at: string, className: string | null) => void;
  /**
   * From lg, fill the parent's height: the conversation takes the room and
   * the question box stays at the bottom (the console's side panel).
   */
  fill?: boolean;
}) {
  const [state, dispatch] = useReducer(askReducer, initialAskState);
  // The unsent question is kept per session in sessionStorage, so a reload
  // does not lose it: read through useSyncExternalStore (nothing on the
  // server, so hydration matches), written as it changes.
  const storedDraft = useSyncExternalStore(
    noSubscription,
    () => readStoredDraft(sessionId),
    () => null,
  );
  const [edited, setEdited] = useState<{
    sessionId: string;
    text: string;
  } | null>(null);
  const draft =
    edited?.sessionId === sessionId ? edited.text : (storedDraft ?? "");
  function setDraft(text: string) {
    setEdited({ sessionId, text });
    try {
      if (text.trim()) window.sessionStorage.setItem(draftKey(sessionId), text);
      else window.sessionStorage.removeItem(draftKey(sessionId));
    } catch {
      // Not kept; asking still works.
    }
  }
  const controller = useRef<AbortController | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const questionRef = useRef<HTMLTextAreaElement>(null);
  const pending = state.pendingId !== null;

  useEffect(() => () => controller.current?.abort(), []);

  // Answers already given in this tab come back after a reload or a visit
  // to another session (lib/ask-state.ts). Storage that is blocked or full
  // only means the conversation is not kept; asking still works.
  useEffect(() => {
    let saved = null;
    try {
      saved = readConversation(
        window.sessionStorage.getItem(conversationKey(sessionId)),
        Date.now(),
      );
    } catch {
      return;
    }
    if (saved) dispatch({ type: "restore", saved });
  }, [sessionId]);
  useEffect(() => {
    const saved = saveConversation(state);
    if (saved === null) return;
    try {
      window.sessionStorage.setItem(
        conversationKey(sessionId),
        JSON.stringify(saved),
      );
    } catch {
      // Not kept; see above.
    }
  }, [state, sessionId]);

  function startOver() {
    dispatch({ type: "reset" });
    try {
      window.sessionStorage.removeItem(conversationKey(sessionId));
    } catch {
      // Nothing was kept to remove.
    }
  }

  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [state.turns]);

  async function ask(question: string) {
    const trimmed = question.trim();
    if (!trimmed || pending) return;
    const id = state.nextId;
    dispatch({ type: "submit", question: trimmed });
    setDraft("");
    await send(id, trimmed);
  }

  /** Asks the failed last question again, in its own place. */
  function askAgain() {
    const question = retryQuestion(state);
    if (question === null) return;
    const id = state.nextId;
    dispatch({ type: "retry" });
    void send(id, question);
  }

  async function send(id: number, question: string) {
    const abort = new AbortController();
    controller.current = abort;
    try {
      const result = await sendQuestion(
        question,
        state.conversationId,
        sessionId,
        abort.signal,
      );
      if (result.ok) dispatch({ type: "answered", id, answer: result.answer });
      else dispatch({ type: "failed", id, failure: result.failure });
    } catch {
      // Aborted because the panel unmounted; nothing to update.
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void ask(draft);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void ask(draft);
    }
  }

  return (
    <section
      aria-labelledby="ask-heading"
      className={cn("flex min-h-0 flex-col gap-4", fill && "lg:h-full")}
    >
      <PanelHeading
        id="ask-heading"
        context={
          state.turns.length > 0
            ? `${plural(state.turns.length, "question")} in this conversation`
            : "From this session"
        }
        title="Ask the counter"
        action={
          state.turns.length > 0 ? (
            <button
              type="button"
              onClick={startOver}
              disabled={pending}
              className="min-h-11 rounded-[3px] px-3 text-sm font-medium text-graphite hover:bg-sunken hover:text-ink disabled:opacity-45"
            >
              New conversation
            </button>
          ) : null
        }
      />

      {!configured ? (
        <div className="rounded-[3px] border border-rule bg-sunken p-4 text-sm">
          <p className="font-medium text-ink">
            The assistant is not set up on the history service.
          </p>
          <p className="mt-1 text-graphite">
            Put{" "}
            <code className="rounded bg-surface px-1">ANTHROPIC_API_KEY=…</code>{" "}
            in the repository’s{" "}
            <code className="rounded bg-surface px-1">.env</code> file (or run{" "}
            <code className="rounded bg-surface px-1">ant auth login</code>),
            then restart the service. The photos and changes on this page work
            without it.
          </p>
          {unconfiguredDetail ? (
            <p className="mt-2 text-xs text-graphite break-words">
              {unconfiguredDetail}
            </p>
          ) : null}
        </div>
      ) : (
        <>
          <div
            ref={logRef}
            role="log"
            aria-labelledby="ask-heading"
            className={cn(
              "flex max-h-[32rem] min-h-24 flex-col gap-5 overflow-y-auto overscroll-contain pr-1",
              fill && "lg:max-h-none lg:flex-1",
            )}
          >
            {state.turns.length === 0 ? (
              <div className="flex flex-col gap-2">
                <p className="text-sm text-graphite">
                  Start from one of these (it goes in the box below, to change
                  or send), or type your own:
                </p>
                <div className="flex flex-wrap gap-2">
                  {suggestions.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => {
                        setDraft(suggestion);
                        questionRef.current?.focus();
                      }}
                      className="min-h-11 rounded-[3px] border border-rule-strong bg-surface px-4 text-left text-sm text-ink hover:border-rule-strong"
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              state.turns.map((turn, at) => (
                <TurnView
                  key={turn.id}
                  turn={turn}
                  onJump={onJump}
                  onRetry={at === state.turns.length - 1 ? askAgain : null}
                />
              ))
            )}
          </div>
          {state.notice ? (
            <p className="text-sm text-graphite">{state.notice}</p>
          ) : null}
          <form onSubmit={onSubmit} className="flex flex-col gap-2">
            <label htmlFor="question" className="text-sm font-medium text-ink">
              Your question
            </label>
            <textarea
              ref={questionRef}
              id="question"
              name="question"
              rows={2}
              maxLength={MAX_QUESTION_CHARACTERS}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder="When was the spoon put down?"
              aria-describedby="question-hint"
              className="min-h-12 w-full resize-y rounded-[3px] border border-rule-strong bg-surface px-3 py-2.5 text-base text-ink placeholder:text-graphite/80"
            />
            <div className="flex items-center justify-between gap-3">
              <p id="question-hint" className="text-xs text-graphite">
                {/* A suggestion or a kept draft fills the box without
                    sending it (each question is a paid call). */}
                {draft.trim() !== "" && !pending ? (
                  <span className="font-medium text-ink">Not sent yet · </span>
                ) : null}
                Enter sends
                <span className="pointer-coarse:hidden">
                  {" "}
                  · Shift+Enter adds a line
                </span>
              </p>
              <button
                type="submit"
                disabled={pending || draft.trim() === ""}
                className="inline-flex min-h-11 items-center gap-2 rounded-[3px] bg-ink px-5 font-medium text-stone disabled:cursor-not-allowed disabled:opacity-50"
              >
                {pending ? <Spinner delayed /> : null}
                Ask
              </button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}
