"""The per-question deadline cuts each Claude request's timeouts and stops requests after it."""

import anthropic
import httpx2
import pytest

from objhist_service.deadline import DeadlineTransport, question_deadline

REPLY = {
    "id": "msg_test",
    "type": "message",
    "role": "assistant",
    "model": "claude-opus-5-5",
    "content": [{"type": "text", "text": "ok"}],
    "stop_reason": "end_turn",
    "stop_sequence": None,
    "usage": {"input_tokens": 1, "output_tokens": 1},
}


class Recorder:
    def __init__(self) -> None:
        self.timeouts: list[dict[str, float | None]] = []

    def handle(self, request: httpx2.Request) -> httpx2.Response:
        self.timeouts.append(dict(request.extensions.get("timeout", {})))
        return httpx2.Response(200, json=REPLY)


def client_for(recorder: Recorder) -> anthropic.Anthropic:
    transport = DeadlineTransport(httpx2.MockTransport(recorder.handle))
    return anthropic.Anthropic(
        api_key="test-key",
        http_client=anthropic.DefaultHttpxClient(transport=transport),
        timeout=60.0,
        max_retries=0,
    )


def ask(client: anthropic.Anthropic) -> None:
    client.messages.create(
        model="claude-opus-5-5", max_tokens=16, messages=[{"role": "user", "content": "hi"}]
    )


def test_without_a_deadline_requests_keep_their_timeouts() -> None:
    recorder = Recorder()

    ask(client_for(recorder))

    assert recorder.timeouts[0]["read"] == 60.0


def test_a_deadline_cuts_each_requests_timeouts() -> None:
    recorder = Recorder()

    with question_deadline(5.0):
        ask(client_for(recorder))

    assert all(0 < (value or 0) <= 5.0 for value in recorder.timeouts[0].values())


def test_after_the_deadline_a_request_fails_as_a_timeout_without_being_sent() -> None:
    recorder = Recorder()

    with question_deadline(0.0), pytest.raises(anthropic.APITimeoutError):
        ask(client_for(recorder))

    assert recorder.timeouts == []


def test_the_deadline_ends_with_its_block() -> None:
    recorder = Recorder()
    with question_deadline(0.0):
        pass

    ask(client_for(recorder))

    assert recorder.timeouts[0]["read"] == 60.0
