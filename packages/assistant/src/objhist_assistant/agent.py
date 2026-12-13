"""A conversation with Claude about the object history, through the allowlisted tools.

`Conversation.ask` sends the question with the system prompt and tool definitions, runs every
tool call the model makes through `tools.run_tool`, and returns the model's final answer with
the record of what produced it (data preset, model, prompt version, tool calls).

Before an answer is returned, `answer_check.check_answer` looks for each time and count it states
in what the turn's lookups returned. When one is not there, the model is shown those statements
and asked to write the answer again from the lookup results, at most `MAX_CORRECTIONS` times; the
record keeps the statements it was asked to correct. The answer returned is still checked by the
caller, so one that stays wrong is shown with its unmatched statements, never passed as checked.

A turn that does not end in an answer (the model declines, the reply is cut off, the tool-round
limit is reached, or the API fails) is removed from the conversation, so the stored history
always alternates complete question and answer turns and a failed turn can simply be asked
again. Model output is untrusted: tool calls reach the history only through `run_tool`, which
validates them.

Requests use the Messages API directly, with a manual tool loop rather than the SDK's beta tool
runner, so that each tool call can be recorded and the turn rolled back (ADR 0002).
"""

import json
import os
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

import anthropic
from anthropic.types.beta import (
    BetaContentBlock,
    BetaMessage,
    BetaMessageParam,
    BetaTextBlockParam,
    BetaToolResultBlockParam,
    BetaToolUseBlock,
)

from objhist_assistant.answer_check import check_answer
from objhist_assistant.history_reader import HistoryReader
from objhist_assistant.prompt import PROMPT_VERSION, SYSTEM_PROMPT
from objhist_assistant.tools import TOOL_DEFINITIONS, run_tool

MODEL_ENV_VAR = "OBJHIST_LLM_MODEL"
DEFAULT_MODEL = "claude-opus-5-5"
"""The model chosen in ADR 0002; override it with $OBJHIST_LLM_MODEL."""

EFFORT = "medium"
"""Set explicitly because the default differs between models. A few lookups and a short answer
do not need more."""

MAX_OUTPUT_TOKENS = 16_000
"""Room for the model's thinking plus a short answer, per request."""

MAX_TOOL_ROUNDS = 8
"""Requests per question that may end in tool calls. The four tools answer any question in a
few rounds; reaching the limit means the model is going in circles."""

MAX_CORRECTIONS = 1
"""Times one answer is sent back because a time or count in it is not in its lookups. One
rewrite fixes a mistyped time; more would only repeat a disagreement the page shows anyway."""

REQUEST_TIMEOUT_SECONDS = 120.0
"""Per request. The SDK retries timeouts, rate limits, and server errors twice by default."""

MAX_QUESTION_CHARACTERS = 2_000

FALLBACK_BETA = "server-side-fallback-2026-07-01"
"""With `fallbacks="default"`, a request the model declines for policy reasons is retried on the
model Anthropic recommends for that category, within the same call."""

Outcome = Literal["answered", "declined", "incomplete"]


class AssistantError(RuntimeError):
    """The assistant cannot be used or the Claude API failed; the message says what to do."""


@dataclass(frozen=True)
class ToolCall:
    name: str
    arguments: object
    is_error: bool
    result: dict[str, object] | None = None
    """The JSON the tool returned to the model, so callers can show the evidence it used."""


@dataclass(frozen=True)
class Answer:
    outcome: Outcome
    text: str
    tool_calls: tuple[ToolCall, ...]
    models: tuple[str, ...]
    """Models that produced this turn's responses, in order; more than one after a fallback."""
    fell_back: bool
    record: dict[str, object]
    """Provenance to store with the answer: data preset and runs, model, prompt version, tools."""


def resolve_model(selection: str | None = None) -> str:
    """The explicit selection, else $OBJHIST_LLM_MODEL, else the default model."""
    model = (selection or os.environ.get(MODEL_ENV_VAR) or DEFAULT_MODEL).strip()
    if not model:
        raise AssistantError(f"no model selected; set {MODEL_ENV_VAR} or leave it unset")
    return model


def create_client() -> anthropic.Anthropic:
    """A Claude API client using the standard credential chain: $ANTHROPIC_API_KEY, or the
    profile saved by `ant auth login`."""
    try:
        client = anthropic.Anthropic(timeout=REQUEST_TIMEOUT_SECONDS)
    except anthropic.AnthropicError as error:
        raise AssistantError(f"cannot set up the Claude API client: {error}") from error
    if client.api_key is None and client.auth_token is None and client.credentials is None:
        raise AssistantError(
            "no Claude API credentials found: run `ant auth login`, or set ANTHROPIC_API_KEY"
        )
    return client


class Conversation:
    """One conversation: its turns are kept in memory and sent again with each question."""

    def __init__(
        self,
        client: anthropic.Anthropic,
        reader: HistoryReader,
        *,
        model: str | None = None,
        refusal_fallback: bool = True,
        clock: Callable[[], datetime] = lambda: datetime.now().astimezone(),
    ) -> None:
        self._client = client
        self._reader = reader
        self.model = resolve_model(model)
        self.refusal_fallback = refusal_fallback
        self._clock = clock
        self._messages: list[BetaMessageParam] = []

    def ask(self, question: str) -> Answer:
        """Answer one question. Raises AssistantError when the Claude API fails or rejects the
        request, and ValueError for an empty or overlong question."""
        question = question.strip()
        if not question:
            raise ValueError("the question is empty")
        if len(question) > MAX_QUESTION_CHARACTERS:
            raise ValueError(f"the question is longer than {MAX_QUESTION_CHARACTERS} characters")

        asked_at = self._clock()
        turn_start = len(self._messages)
        self._messages.append({"role": "user", "content": _question_content(question, asked_at)})
        tool_calls: list[ToolCall] = []
        models: list[str] = []
        fell_back = False
        corrected: list[list[str]] = []
        """For each time the answer was sent back, the statements it was asked to correct."""

        def finish(outcome: Outcome, text: str, stop_reason: str | None) -> Answer:
            if outcome != "answered":
                del self._messages[turn_start:]
            record = {
                "asked_at": asked_at.isoformat(timespec="seconds"),
                "outcome": outcome,
                "stop_reason": stop_reason,
                "data": self._reader.resolved.as_record(),
                "requested_model": self.model,
                "models": list(dict.fromkeys(models)),
                "fell_back": fell_back,
                "prompt_version": PROMPT_VERSION,
                "effort": EFFORT,
                "tool_calls": [
                    {"name": c.name, "arguments": c.arguments, "is_error": c.is_error}
                    for c in tool_calls
                ],
                "corrected_claims": corrected,
            }
            return Answer(
                outcome, text, tuple(tool_calls), tuple(dict.fromkeys(models)), fell_back, record
            )

        try:
            requests = 0
            # A request that answers ends the loop, except when the answer is sent back: that
            # request does not count against the lookup rounds.
            while requests < MAX_TOOL_ROUNDS + 1 + len(corrected):
                requests += 1
                response = self._send()
                models.append(response.model)
                fell_back = fell_back or _served_by_fallback(response)

                # Check how the response ended before using its content: a declined or cut-off
                # response may hold partial output, including tool calls that must not run.
                if response.stop_reason == "refusal":
                    return finish("declined", DECLINED_MESSAGE, response.stop_reason)
                if response.stop_reason in ("max_tokens", "model_context_window_exceeded"):
                    return finish("incomplete", CUT_OFF_MESSAGE, response.stop_reason)
                content = _echoable(response.content)
                if response.stop_reason == "end_turn":
                    text = "\n\n".join(b.text for b in content if b.type == "text").strip()
                    if not text:
                        return finish("incomplete", NO_TEXT_MESSAGE, response.stop_reason)
                    self._messages.append({"role": "assistant", "content": content})
                    unmatched = self._unmatched(text, tool_calls)
                    if not unmatched or len(corrected) >= MAX_CORRECTIONS:
                        return finish("answered", text, response.stop_reason)
                    corrected.append(unmatched)
                    self._messages.append(
                        {
                            "role": "user",
                            "content": [_correction_request(unmatched, looked_up=bool(tool_calls))],
                        }
                    )
                    continue
                tool_uses = [b for b in content if b.type == "tool_use"]
                if response.stop_reason != "tool_use" or not tool_uses:
                    return finish("incomplete", UNEXPECTED_STOP_MESSAGE, response.stop_reason)

                self._messages.append({"role": "assistant", "content": content})
                results: list[BetaToolResultBlockParam] = []
                for tool_use in tool_uses:
                    call, result = self._run(tool_use)
                    tool_calls.append(call)
                    results.append(result)
                # All results of one response go back together, in one user message.
                self._messages.append({"role": "user", "content": results})
        except BaseException:
            # API errors, a failing tool, or Ctrl-C: drop the unfinished turn so the
            # conversation stays valid, then let the caller see the error.
            del self._messages[turn_start:]
            raise

        return finish("incomplete", TOOL_LIMIT_MESSAGE, "tool_use")

    def _unmatched(self, text: str, tool_calls: Sequence[ToolCall]) -> list[str]:
        """The times and counts in `text` that the turn's lookups did not return."""
        check = check_answer(text, tool_calls, self._reader.class_names())
        return [claim.text for claim in check.claims if claim.status == "unsupported"]

    def _run(self, tool_use: BetaToolUseBlock) -> tuple[ToolCall, BetaToolResultBlockParam]:
        result = run_tool(self._reader, tool_use.name, tool_use.input)
        block: BetaToolResultBlockParam = {
            "type": "tool_result",
            "tool_use_id": tool_use.id,
            "content": json.dumps(result.content, ensure_ascii=False),
            "is_error": result.is_error,
        }
        return ToolCall(tool_use.name, tool_use.input, result.is_error, result.content), block

    def _send(self) -> BetaMessage:
        # System prompt and tools are constants, so every request in the conversation starts
        # with the same bytes; the automatic cache breakpoint then covers the turns so far.
        try:
            return self._client.beta.messages.create(
                model=self.model,
                max_tokens=MAX_OUTPUT_TOKENS,
                system=SYSTEM_PROMPT,
                tools=TOOL_DEFINITIONS,
                tool_choice={"type": "auto"},
                thinking={"type": "adaptive"},
                output_config={"effort": EFFORT},
                cache_control={"type": "ephemeral"},
                messages=self._messages,
                betas=[FALLBACK_BETA] if self.refusal_fallback else anthropic.omit,
                fallbacks="default" if self.refusal_fallback else anthropic.omit,
            )
        except anthropic.APIError as error:
            raise AssistantError(_describe_api_error(error, self.model)) from error


DECLINED_MESSAGE = "The model declined to answer this question. Try asking it another way."
CUT_OFF_MESSAGE = "The answer was cut off before it was complete. Try a narrower question."
NO_TEXT_MESSAGE = "The model finished without writing an answer. Try asking again."
UNEXPECTED_STOP_MESSAGE = "The model stopped without finishing its answer. Try asking again."
TOOL_LIMIT_MESSAGE = (
    f"The model made more than {MAX_TOOL_ROUNDS} rounds of history lookups without reaching an "
    "answer. Try a narrower question."
)


def _question_content(question: str, asked_at: datetime) -> list[BetaTextBlockParam]:
    # The time is in the user turn, not the system prompt, so the cached prefix stays the same.
    return [
        {"type": "text", "text": f"Current time: {asked_at.isoformat(timespec='seconds')}"},
        {"type": "text", "text": question},
    ]


def _correction_request(unmatched: Sequence[str], *, looked_up: bool) -> BetaTextBlockParam:
    quoted = ", ".join(f"“{claim}”" for claim in unmatched)
    lookups = (
        "you made no history lookups for this question, and"
        if not looked_up
        else "they are not in what this question's lookups returned, and"
    )
    return {
        "type": "text",
        "text": (
            f"Before your answer is shown: these statements in it cannot be checked: {quoted}; "
            f"{lookups} answers are checked only against the lookups made for the question "
            "they answer, never an earlier question's. Use the tools now to look up what the "
            "answer states, then write the whole answer again, copying every time from the "
            "_text fields and every count exactly as the lookups give them, and leave out "
            "anything they do not show. Reply with the answer only."
        ),
    }


def _served_by_fallback(response: BetaMessage) -> bool:
    iterations = response.usage.iterations or []
    return any(entry.type == "fallback_message" for entry in iterations)


_DISCARDED_BEFORE_FALLBACK = frozenset({"thinking", "redacted_thinking", "tool_use"})


def _echoable(content: Sequence[BetaContentBlock]) -> list[BetaContentBlock]:
    """The response content as it must be sent back. When a fallback model took over partway
    through, thinking and tool calls from before the last switch belong to the declined attempt:
    they are dropped (and never run), while the fallback block stays where it was."""
    boundary = max((i for i, b in enumerate(content) if b.type == "fallback"), default=-1)
    return [
        block
        for i, block in enumerate(content)
        if i >= boundary or block.type not in _DISCARDED_BEFORE_FALLBACK
    ]


def _describe_api_error(error: anthropic.APIError, model: str) -> str:
    request = _request_reference(error)
    if isinstance(error, anthropic.APITimeoutError):
        return f"the Claude API did not answer within {REQUEST_TIMEOUT_SECONDS:.0f} seconds"
    if isinstance(error, anthropic.APIConnectionError):
        return "could not reach the Claude API; check the network connection"
    if isinstance(error, anthropic.AuthenticationError | anthropic.PermissionDeniedError):
        return (
            "the Claude API rejected the credentials: run `ant auth login`, or check "
            f"ANTHROPIC_API_KEY{request}"
        )
    if isinstance(error, anthropic.NotFoundError):
        return f"the Claude API does not know model {model!r}; check {MODEL_ENV_VAR}{request}"
    if isinstance(error, anthropic.RateLimitError):
        return f"the Claude API is rate limiting requests; wait a minute and ask again{request}"
    if isinstance(error, anthropic.APIStatusError):
        if error.status_code >= 500:
            return f"the Claude API had a server error ({error.status_code}); try again{request}"
        # The SDK's message already names the request ID.
        return f"the Claude API refused the request ({error.status_code}): {error.message}"
    return f"the Claude API failed: {error}"


def _request_reference(error: anthropic.APIError) -> str:
    request_id = error.request_id if isinstance(error, anthropic.APIStatusError) else None
    return f" (request {request_id})" if request_id else ""
