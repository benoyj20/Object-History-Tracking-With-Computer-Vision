"""The conversation loop, run through the real SDK against scripted API responses.

No request leaves the machine: an HTTP mock transport records each request body and returns the
next scripted response (or error), so these tests check what is actually sent to the API.
"""

import json
import re
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

import anthropic
import httpx2
import pytest

from objhist_assistant.agent import (
    DEFAULT_MODEL,
    EFFORT,
    FALLBACK_BETA,
    MAX_CORRECTIONS,
    MAX_TOOL_ROUNDS,
    MODEL_ENV_VAR,
    AssistantError,
    Conversation,
    resolve_model,
)
from objhist_assistant.history_reader import HistoryReader
from objhist_assistant.prompt import PROMPT_VERSION, SYSTEM_PROMPT
from objhist_assistant.tools import TOOL_DEFINITIONS, run_tool

ASKED_AT = datetime(2026, 10, 18, 12, 0, tzinfo=timezone(timedelta(hours=-4)))
FALLBACK_MODEL = "claude-opus-5"

Reply = dict[str, object] | Callable[[httpx2.Request], httpx2.Response]


@dataclass
class FakeApi:
    """Scripted Messages API: each request takes the next reply in order."""

    replies: list[Reply] = field(default_factory=list)
    requests: list[dict[str, object]] = field(default_factory=list)
    headers: list[httpx2.Headers] = field(default_factory=list)

    def handle(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(json.loads(request.content))
        self.headers.append(request.headers)
        if not self.replies:
            raise AssertionError("the agent sent more requests than were scripted")
        reply = self.replies.pop(0)
        return reply(request) if callable(reply) else httpx2.Response(200, json=reply)

    def client(self) -> anthropic.Anthropic:
        return anthropic.Anthropic(
            api_key="test-key",
            max_retries=0,
            http_client=anthropic.DefaultHttpxClient(transport=httpx2.MockTransport(self.handle)),
        )


def message(
    *content: dict[str, object],
    stop_reason: str = "end_turn",
    model: str = DEFAULT_MODEL,
    fallback: bool = False,
) -> dict[str, object]:
    usage: dict[str, object] = {"input_tokens": 10, "output_tokens": 5}
    if fallback:
        tokens = {
            "input_tokens": 10,
            "output_tokens": 5,
            "cache_creation_input_tokens": 0,
            "cache_read_input_tokens": 0,
        }
        usage["iterations"] = [
            {"type": "message", "model": DEFAULT_MODEL, **tokens},
            {"type": "fallback_message", "model": model, **tokens},
        ]
    return {
        "id": "msg_test",
        "type": "message",
        "role": "assistant",
        "model": model,
        "content": list(content),
        "stop_reason": stop_reason,
        "stop_sequence": None,
        "usage": usage,
    }


def text(value: str) -> dict[str, object]:
    return {"type": "text", "text": value}


def thinking(signature: str = "sig-1") -> dict[str, object]:
    return {"type": "thinking", "thinking": "", "signature": signature}


def tool_use(tool_id: str, name: str, arguments: dict[str, object]) -> dict[str, object]:
    return {"type": "tool_use", "id": tool_id, "name": name, "input": arguments}


def fallback_block() -> dict[str, object]:
    return {
        "type": "fallback",
        "from": {"model": DEFAULT_MODEL},
        "to": {"model": FALLBACK_MODEL},
        "trigger": {"type": "refusal", "category": "cyber"},
    }


def error(status: int, error_type: str) -> Callable[[httpx2.Request], httpx2.Response]:
    body = {"type": "error", "error": {"type": error_type, "message": "scripted"}}
    return lambda _: httpx2.Response(status, json=body, headers={"request-id": "req_test"})


@pytest.fixture
def api() -> FakeApi:
    return FakeApi()


@pytest.fixture
def conversation(api: FakeApi, reader: HistoryReader) -> Conversation:
    return Conversation(api.client(), reader, model=DEFAULT_MODEL, clock=lambda: ASKED_AT)


def tool_results(request: dict[str, object]) -> list[dict[str, object]]:
    messages = request["messages"]
    assert isinstance(messages, list)
    content = messages[-1]["content"]
    assert messages[-1]["role"] == "user" and isinstance(content, list)
    return content


# Requests ------------------------------------------------------------------------------------


def test_request_carries_the_prompt_tools_and_settings(
    api: FakeApi, conversation: Conversation
) -> None:
    api.replies.append(message(text("Some cups.")))

    conversation.ask("  How many cups?  ")

    (request,) = api.requests
    assert request["model"] == DEFAULT_MODEL
    assert request["system"] == SYSTEM_PROMPT
    assert request["tools"] == list(TOOL_DEFINITIONS)
    assert request["tool_choice"] == {"type": "auto"}
    assert request["thinking"] == {"type": "adaptive"}
    assert request["output_config"] == {"effort": EFFORT}
    assert request["cache_control"] == {"type": "ephemeral"}
    assert request["fallbacks"] == "default"
    assert FALLBACK_BETA in api.headers[0]["anthropic-beta"]
    assert request["messages"] == [
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "Current time: 2026-10-18T12:00:00-04:00"},
                {"type": "text", "text": "How many cups?"},
            ],
        }
    ]


def test_fallback_can_be_turned_off(api: FakeApi, reader: HistoryReader) -> None:
    api.replies.append(message(text("Some cups.")))
    conversation = Conversation(api.client(), reader, refusal_fallback=False)

    conversation.ask("How many cups?")

    assert "fallbacks" not in api.requests[0]
    assert "anthropic-beta" not in api.headers[0]


def test_prefix_is_identical_across_requests(api: FakeApi, conversation: Conversation) -> None:
    # Caching and preserved thinking need every request to start with the same bytes.
    api.replies += [
        message(tool_use("t1", "list_sessions", {}), stop_reason="tool_use"),
        message(text("Two sessions.")),
        message(text("Still two.")),
    ]

    conversation.ask("Which sessions are there?")
    conversation.ask("And now?")

    first, *later = api.requests
    for request in later:
        assert (request["system"], request["tools"]) == (first["system"], first["tools"])
        assert request["messages"][: len(first["messages"])] == first["messages"]


# Answers and tool calls ----------------------------------------------------------------------


def test_direct_answer(api: FakeApi, conversation: Conversation, reader: HistoryReader) -> None:
    api.replies.append(message(thinking(), text("I can only answer from the history.")))

    answer = conversation.ask("Hello?")

    assert (answer.outcome, answer.text) == ("answered", "I can only answer from the history.")
    assert answer.tool_calls == ()
    assert answer.models == (DEFAULT_MODEL,)
    assert answer.record["data"] == reader.resolved.as_record()
    assert answer.record["prompt_version"] == PROMPT_VERSION
    assert answer.record["asked_at"] == "2026-10-18T12:00:00-04:00"
    assert answer.record["corrected_claims"] == []


def test_tool_call_result_is_sent_back(
    api: FakeApi, conversation: Conversation, reader: HistoryReader
) -> None:
    arguments = {"at": "2026-10-18T10:05:00-04:00"}
    api.replies += [
        message(thinking(), tool_use("t1", "counts_at", arguments), stop_reason="tool_use"),
        message(text("Between 10:00 and 10:15 one of two cups was taken away.")),
    ]

    answer = conversation.ask("How many cups were there at 10:05?")

    second = api.requests[1]
    assistant_turn = second["messages"][1]
    assert assistant_turn["role"] == "assistant"
    # Thinking is sent back unchanged, signature included.
    assert assistant_turn["content"][0] == thinking()
    assert assistant_turn["content"][1]["input"] == arguments
    (result,) = tool_results(second)
    assert result["tool_use_id"] == "t1"
    assert result["is_error"] is False
    assert json.loads(result["content"]) == run_tool(reader, "counts_at", arguments).content
    assert answer.outcome == "answered"
    assert [(c.name, c.arguments, c.is_error) for c in answer.tool_calls] == [
        ("counts_at", arguments, False)
    ]
    # The answer keeps exactly what the model was sent, for callers that show the evidence.
    assert answer.tool_calls[0].result == json.loads(result["content"])


def test_parallel_tool_calls_answer_in_one_message(
    api: FakeApi, conversation: Conversation
) -> None:
    api.replies += [
        message(
            tool_use("t1", "list_sessions", {}),
            tool_use("t2", "latest_snapshot", {}),
            stop_reason="tool_use",
        ),
        message(text("A plate.")),
    ]

    conversation.ask("What is on the counter?")

    results = tool_results(api.requests[1])
    assert [r["tool_use_id"] for r in results] == ["t1", "t2"]


def test_invalid_tool_call_gets_an_error_result(api: FakeApi, conversation: Conversation) -> None:
    api.replies += [
        message(tool_use("t1", "run_sql", {"query": "DROP TABLE frames"}), stop_reason="tool_use"),
        message(tool_use("t2", "counts_at", {"at": "noon"}), stop_reason="tool_use"),
        message(text("The history does not show that.")),
    ]

    answer = conversation.ask("Delete everything")

    (unknown,) = tool_results(api.requests[1])
    (invalid,) = tool_results(api.requests[2])
    assert unknown["is_error"] is True and "unknown tool" in unknown["content"]
    assert invalid["is_error"] is True and "invalid arguments" in invalid["content"]
    assert [c.is_error for c in answer.tool_calls] == [True, True]
    assert all(c.result is not None and "error" in c.result for c in answer.tool_calls)


def test_conversation_keeps_earlier_turns(api: FakeApi, conversation: Conversation) -> None:
    api.replies += [message(text("Some cups.")), message(text("A fork."))]

    conversation.ask("How many cups?")
    conversation.ask("And forks?")

    messages = api.requests[1]["messages"]
    assert [m["role"] for m in messages] == ["user", "assistant", "user"]
    assert messages[1]["content"] == [text("Some cups.")]


# Answers checked against their lookups -------------------------------------------------------

CUP_EVENTS = {"class_name": "cup", "session_id": None, "start": None, "end": None}
WRONG = "A cup was taken away between 3:57 and 10:15 am."
RIGHT = "A cup was taken away between 10:00 and 10:15 am."


def looked_up_cups() -> dict[str, object]:
    return message(tool_use("t1", "class_events", CUP_EVENTS), stop_reason="tool_use")


def test_a_time_not_in_the_lookups_is_sent_back_and_corrected(
    api: FakeApi, conversation: Conversation
) -> None:
    api.replies += [looked_up_cups(), message(text(WRONG)), message(text(RIGHT))]

    answer = conversation.ask("When was a cup taken away?")

    assert (answer.outcome, answer.text) == ("answered", RIGHT)
    assert answer.record["corrected_claims"] == [["between 3:57 and 10:15 am"]]
    sent_back = api.requests[2]["messages"]
    assert sent_back[-2] == {"role": "assistant", "content": [text(WRONG)]}
    (request,) = sent_back[-1]["content"]
    assert sent_back[-1]["role"] == "user"
    assert "“between 3:57 and 10:15 am”" in request["text"]
    assert "_text fields" in request["text"]
    assert "not in what this question's lookups returned" in request["text"]


def test_a_follow_up_from_memory_is_sent_back_to_look_it_up(
    api: FakeApi, conversation: Conversation
) -> None:
    api.replies += [looked_up_cups(), message(text(RIGHT))]
    # The follow-up repeats the earlier interval without a lookup of its own.
    api.replies += [message(text(RIGHT)), looked_up_cups(), message(text(RIGHT))]

    conversation.ask("When was a cup taken away?")
    answer = conversation.ask("Remind me when?")

    (request,) = api.requests[3]["messages"][-1]["content"]
    assert "you made no history lookups for this question" in request["text"]
    assert "never an earlier question's" in request["text"]
    assert answer.text == RIGHT
    assert [c.name for c in answer.tool_calls] == ["class_events"]
    assert answer.record["corrected_claims"] == [["between 10:00 and 10:15 am"]]


def test_an_answer_is_sent_back_at_most_once(api: FakeApi, conversation: Conversation) -> None:
    still_wrong = "A cup was taken away between 3:57 and 10:15:30 am."
    api.replies += [looked_up_cups(), message(text(WRONG)), message(text(still_wrong))]

    answer = conversation.ask("When was a cup taken away?")

    # Returned as written: the caller's check shows its unmatched statement on the page.
    assert (answer.outcome, answer.text) == ("answered", still_wrong)
    assert len(answer.record["corrected_claims"]) == MAX_CORRECTIONS == 1
    assert len(api.requests) == 3


def test_a_matching_answer_is_not_sent_back(api: FakeApi, conversation: Conversation) -> None:
    api.replies += [looked_up_cups(), message(text(RIGHT))]

    answer = conversation.ask("When was a cup taken away?")

    assert answer.text == RIGHT
    assert answer.record["corrected_claims"] == []
    assert len(api.requests) == 2


def test_a_correction_does_not_use_up_a_lookup_round(
    api: FakeApi, conversation: Conversation
) -> None:
    api.replies += [looked_up_cups() for _ in range(MAX_TOOL_ROUNDS)]
    api.replies += [message(text(WRONG)), message(text(RIGHT))]

    answer = conversation.ask("When was a cup taken away?")

    assert (answer.outcome, answer.text) == ("answered", RIGHT)


def test_the_next_question_follows_the_corrected_answer(
    api: FakeApi, conversation: Conversation
) -> None:
    api.replies += [looked_up_cups(), message(text(WRONG)), message(text(RIGHT))]
    api.replies.append(message(text("A fork.")))

    conversation.ask("When was a cup taken away?")
    conversation.ask("And forks?")

    messages = api.requests[-1]["messages"]
    assert messages[-2] == {"role": "assistant", "content": [text(RIGHT)]}
    assert [m["role"] for m in messages].count("assistant") == 3


# Turns that do not end in an answer ----------------------------------------------------------


def test_refusal_is_reported_and_rolled_back(api: FakeApi, conversation: Conversation) -> None:
    api.replies += [
        message(text("partial"), stop_reason="refusal"),
        message(text("Some cups.")),
    ]

    declined = conversation.ask("Something the model declines")
    conversation.ask("How many cups?")

    assert declined.outcome == "declined"
    assert "partial" not in declined.text
    assert len(api.requests[1]["messages"]) == 1  # the declined turn is not sent again


def test_cut_off_reply_runs_no_tools(api: FakeApi, conversation: Conversation) -> None:
    api.replies.append(
        message(tool_use("t1", "list_sessions", {}), stop_reason="max_tokens"),
    )

    answer = conversation.ask("List everything")

    assert answer.outcome == "incomplete"
    assert answer.tool_calls == ()
    assert answer.record["stop_reason"] == "max_tokens"


def test_answer_without_text_is_incomplete(api: FakeApi, conversation: Conversation) -> None:
    api.replies.append(message(thinking()))

    assert conversation.ask("How many cups?").outcome == "incomplete"


def test_tool_rounds_are_bounded(api: FakeApi, conversation: Conversation) -> None:
    api.replies += [
        message(tool_use(f"t{i}", "list_sessions", {}), stop_reason="tool_use")
        for i in range(MAX_TOOL_ROUNDS + 1)
    ]
    api.replies.append(message(text("Some cups.")))

    answer = conversation.ask("Loop forever")
    conversation.ask("How many cups?")

    assert answer.outcome == "incomplete"
    assert len(answer.tool_calls) == MAX_TOOL_ROUNDS + 1
    assert len(api.requests) == MAX_TOOL_ROUNDS + 2
    assert len(api.requests[-1]["messages"]) == 1


@pytest.mark.parametrize(
    ("reply", "message_part"),
    [
        (error(401, "authentication_error"), "ant auth login"),
        (error(404, "not_found_error"), MODEL_ENV_VAR),
        (error(429, "rate_limit_error"), "rate limiting"),
        (error(529, "overloaded_error"), "server error (529)"),
        (error(400, "invalid_request_error"), "refused the request (400)"),
    ],
)
def test_api_errors_are_explained_and_rolled_back(
    api: FakeApi, conversation: Conversation, reply: Reply, message_part: str
) -> None:
    api.replies += [reply, message(text("Some cups."))]

    with pytest.raises(AssistantError, match=re.escape(message_part)):
        conversation.ask("How many cups?")
    conversation.ask("How many cups?")

    assert len(api.requests[1]["messages"]) == 1


def test_failing_tool_leaves_the_conversation_usable(
    api: FakeApi, conversation: Conversation, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken_tool(*_args: object) -> object:
        raise sqlite3.OperationalError("disk I/O error")

    api.replies += [
        message(tool_use("t1", "list_sessions", {}), stop_reason="tool_use"),
        message(text("Some cups.")),
    ]
    monkeypatch.setattr("objhist_assistant.agent.run_tool", broken_tool)

    with pytest.raises(sqlite3.OperationalError):
        conversation.ask("Which sessions are there?")
    conversation.ask("How many cups?")

    assert len(api.requests[1]["messages"]) == 1


def test_unreachable_api_is_explained(api: FakeApi, conversation: Conversation) -> None:
    def refuse_connection(request: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectError("no route", request=request)

    api.replies.append(refuse_connection)

    with pytest.raises(AssistantError, match="could not reach"):
        conversation.ask("How many cups?")


@pytest.mark.parametrize("question", ["", "   ", "x" * 2_001])
def test_unusable_questions_are_refused(
    api: FakeApi, conversation: Conversation, question: str
) -> None:
    with pytest.raises(ValueError):
        conversation.ask(question)
    assert api.requests == []


# Refusal fallback ----------------------------------------------------------------------------


def test_fallback_is_recorded(api: FakeApi, conversation: Conversation) -> None:
    api.replies.append(
        message(fallback_block(), text("Some cups."), model=FALLBACK_MODEL, fallback=True)
    )

    answer = conversation.ask("How many cups?")

    assert answer.outcome == "answered"
    assert answer.fell_back is True
    assert answer.models == (FALLBACK_MODEL,)
    assert answer.record["fell_back"] is True


def test_declined_partial_output_before_a_fallback_is_not_sent_back_or_run(
    api: FakeApi, conversation: Conversation
) -> None:
    api.replies += [
        message(
            thinking("declined"),
            tool_use("t0", "latest_snapshot", {}),
            fallback_block(),
            thinking("fallback"),
            tool_use("t1", "list_sessions", {}),
            stop_reason="tool_use",
            model=FALLBACK_MODEL,
            fallback=True,
        ),
        message(text("Two sessions."), model=FALLBACK_MODEL),
    ]

    answer = conversation.ask("Which sessions are there?")

    echoed = api.requests[1]["messages"][1]["content"]
    assert [b["type"] for b in echoed] == ["fallback", "thinking", "tool_use"]
    assert echoed[1]["signature"] == "fallback"
    assert [c.name for c in answer.tool_calls] == ["list_sessions"]
    assert [r["tool_use_id"] for r in tool_results(api.requests[1])] == ["t1"]


# Model selection -----------------------------------------------------------------------------


def test_model_comes_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(MODEL_ENV_VAR, "claude-sonnet-5-5")

    assert resolve_model() == "claude-sonnet-5-5"
    assert resolve_model("claude-haiku-5-5") == "claude-haiku-5-5"


def test_default_model(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(MODEL_ENV_VAR, raising=False)

    assert resolve_model() == DEFAULT_MODEL
