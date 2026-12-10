"""Asking the assistant through the service, against a scripted Claude API."""

import threading
from typing import TYPE_CHECKING

import pytest
from fastapi.testclient import TestClient

from objhist_assistant.agent import Answer
from objhist_service.conversations import ConversationStore
from objhist_service.errors import ServiceError

if TYPE_CHECKING:
    from conftest import FakeApi, Scripted


def test_answer_carries_evidence_and_provenance(
    client: TestClient, api: "FakeApi", scripted: type["Scripted"]
) -> None:
    at = {"at": "2026-12-01T09:20:00-05:00"}
    api.replies += [
        scripted.message(scripted.tool_use("t1", "counts_at", at), stop_reason="tool_use"),
        scripted.message(scripted.text("One cup, between 9:12 and 9:18 am.")),
    ]

    response = client.post("/ask", json={"question": "How many cups at 9:20?"})

    assert response.status_code == 200
    body = response.json()
    assert body["outcome"] == "answered"
    assert body["text"] == "One cup, between 9:12 and 9:18 am."
    assert body["turn"] == 1
    assert len(body["conversation_id"]) == 32
    assert body["asked_at"] == "2026-12-01T20:00:00-05:00"
    assert body["data"]["preset"] == "demo"
    assert body["history_through"]["photo_id"] == "2026-12-01-1830/000006.jpg"
    (evidence,) = body["evidence"]
    assert evidence["tool"] == "counts_at" and evidence["arguments"] == at
    assert evidence["is_error"] is False
    assert evidence["result"]["counts"]["cup"] == 1


def test_conversation_continues_with_its_id(
    client: TestClient, api: "FakeApi", scripted: type["Scripted"]
) -> None:
    api.replies += [scripted.message(scripted.text("First.")), scripted.message(scripted.text("2"))]

    first = client.post("/ask", json={"question": "One?"}).json()
    second = client.post(
        "/ask", json={"question": "Two?", "conversation_id": first["conversation_id"]}
    ).json()

    assert second["conversation_id"] == first["conversation_id"]
    assert second["turn"] == 2
    # The second request resent the first turn.
    assert len(api.requests[1]["messages"]) == 3


MORNING_SESSION = "2026-12-01-0900"
EVENING_SESSION = "2026-12-01-1830"


def test_a_question_about_one_session_sees_only_that_session(
    client: TestClient, api: "FakeApi", scripted: type["Scripted"]
) -> None:
    api.replies += [
        scripted.message(scripted.tool_use("t1", "list_sessions", {}), stop_reason="tool_use"),
        scripted.message(
            scripted.tool_use("t2", "counts_at", {"at": None}), stop_reason="tool_use"
        ),
        scripted.message(scripted.text("Two cups.")),
    ]

    response = client.post(
        "/ask", json={"question": "What is there now?", "session_id": MORNING_SESSION}
    )

    assert response.status_code == 200
    body = response.json()
    listed, counted = body["evidence"]
    assert [s["session_id"] for s in listed["result"]["sessions"]] == [MORNING_SESSION]
    # "Now" is the end of this session, not of the latest one in the history.
    assert counted["result"]["as_of_photo"]["session_id"] == MORNING_SESSION
    assert body["history_through"]["session_id"] == MORNING_SESSION
    assert body["data"]["tracker_run_ids"] and len(body["data"]["tracker_run_ids"]) == 1


def test_a_conversation_stays_with_its_session(
    client: TestClient, api: "FakeApi", scripted: type["Scripted"]
) -> None:
    api.replies += [scripted.message(scripted.text("First."))]
    first = client.post("/ask", json={"question": "One?", "session_id": MORNING_SESSION}).json()

    response = client.post(
        "/ask",
        json={
            "question": "Two?",
            "conversation_id": first["conversation_id"],
            "session_id": EVENING_SESSION,
        },
    )

    assert response.status_code == 409
    assert response.json()["type"] == "invalid-request"


def test_a_question_about_an_unknown_session_is_404(client: TestClient) -> None:
    response = client.post("/ask", json={"question": "Hi?", "session_id": "no-such-session"})

    assert response.status_code == 404
    assert response.json()["type"] == "not-found"


def test_unknown_conversation_is_404(client: TestClient) -> None:
    response = client.post("/ask", json={"question": "Hi?", "conversation_id": "0" * 32})

    assert response.status_code == 404
    assert response.json()["type"] == "conversation-not-found"


def test_refusal_is_an_answer_not_an_error(
    client: TestClient, api: "FakeApi", scripted: type["Scripted"]
) -> None:
    api.replies.append(scripted.message(stop_reason="refusal"))

    response = client.post("/ask", json={"question": "Something it declines"})

    assert response.status_code == 200
    assert response.json()["outcome"] == "declined"


def test_rejected_tool_calls_are_shown_as_errors(
    client: TestClient, api: "FakeApi", scripted: type["Scripted"]
) -> None:
    api.replies += [
        scripted.message(
            scripted.tool_use("t1", "run_sql", {"query": "DROP TABLE frames"}),
            stop_reason="tool_use",
        ),
        scripted.message(scripted.text("The history does not show that.")),
    ]

    body = client.post("/ask", json={"question": "Delete everything"}).json()

    (evidence,) = body["evidence"]
    assert evidence["is_error"] is True
    assert "unknown tool" in evidence["result"]["error"]


@pytest.mark.parametrize(
    ("status", "error_type", "expected_status", "problem_type"),
    [
        (429, "rate_limit_error", 503, "assistant-busy"),
        (529, "overloaded_error", 503, "assistant-busy"),
        (401, "authentication_error", 502, "assistant-upstream"),
        (500, "api_error", 502, "assistant-upstream"),
    ],
)
def test_upstream_failures_map_to_problems(
    client: TestClient,
    api: "FakeApi",
    scripted: type["Scripted"],
    status: int,
    error_type: str,
    expected_status: int,
    problem_type: str,
) -> None:
    api.replies.append(scripted.error(status, error_type))

    response = client.post("/ask", json={"question": "Anything?"})

    assert response.status_code == expected_status
    assert response.headers["content-type"] == "application/problem+json"
    assert response.json()["type"] == problem_type
    if problem_type == "assistant-busy":
        assert int(response.headers["retry-after"]) > 0
    assert "test-key" not in response.text


@pytest.mark.parametrize(
    "body",
    [
        {"question": ""},
        {"question": "x" * 2001},
        {"question": "ok", "conversation_id": "../../etc"},
        {"question": "ok", "extra": 1},
        {},
    ],
)
def test_invalid_questions_are_422(client: TestClient, body: dict[str, object]) -> None:
    response = client.post("/ask", json=body)

    assert response.status_code == 422
    assert response.json()["type"] == "invalid-request"


def test_oversized_body_is_refused(client: TestClient) -> None:
    response = client.post(
        "/ask",
        content=b'{"question": "' + b"x" * 20_000 + b'"}',
        headers={"content-type": "application/json"},
    )

    assert response.status_code == 413


def _answer(text: str) -> Answer:
    return Answer("answered", text, (), ("test-model",), False, {})


def test_second_question_while_one_runs_is_busy() -> None:
    started, release = threading.Event(), threading.Event()

    class SlowConversation:
        def ask(self, question: str) -> Answer:
            started.set()
            release.wait(5)
            return _answer(question)

    store = ConversationStore(lambda _session: SlowConversation())
    worker = threading.Thread(target=store.ask, args=("first", None))
    worker.start()
    assert started.wait(5)
    try:
        with pytest.raises(ServiceError) as busy:
            store.ask("second", None)
    finally:
        release.set()
        worker.join(5)

    assert busy.value.problem.type == "assistant-busy"
    # The slot is free again once the first question finishes.
    assert store.ask("third", None)[2].text == "third"


def test_conversations_are_capped_in_turns() -> None:
    class Echo:
        def ask(self, question: str) -> Answer:
            return _answer(question)

    store = ConversationStore(lambda _session: Echo(), max_turns=2)
    conversation_id, _, _ = store.ask("1", None)
    store.ask("2", conversation_id)

    with pytest.raises(ServiceError) as full:
        store.ask("3", conversation_id)

    assert full.value.problem.type == "conversation-full"
