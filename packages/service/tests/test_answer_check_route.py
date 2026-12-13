"""`/ask` reports which times and counts of the answer its lookups returned."""

from typing import TYPE_CHECKING

from fastapi.testclient import TestClient

if TYPE_CHECKING:
    from conftest import FakeApi, Scripted

AT = {"at": "2026-12-01T09:20:00-05:00"}
CUP_EVENTS = {"class_name": "cup", "session_id": None, "start": None, "end": None}


def ask(
    client: TestClient,
    api: "FakeApi",
    scripted: type["Scripted"],
    text: str,
    rewritten: str | None = None,
) -> dict[str, object]:
    """Ask with scripted lookups and answer `text`; `rewritten` is the model's reply when the
    answer is sent back because something in it was not in the lookups."""
    api.replies += [
        scripted.message(
            scripted.tool_use("t1", "counts_at", AT),
            scripted.tool_use("t2", "class_events", CUP_EVENTS),
            stop_reason="tool_use",
        ),
        scripted.message(scripted.text(text)),
    ]
    if rewritten is not None:
        api.replies.append(scripted.message(scripted.text(rewritten)))
    response = client.post("/ask", json={"question": "How many cups at 9:20?"})
    assert response.status_code == 200
    return response.json()


def test_a_grounded_answer_is_verified(
    client: TestClient, api: "FakeApi", scripted: type["Scripted"]
) -> None:
    body = ask(
        client, api, scripted, "At 9:20 am: 1 cup. The other was taken between 9:12 and 9:18 am."
    )

    assert body["check"] == {
        "status": "verified",
        "claims": [
            {
                "kind": "time",
                "text": "9:20 am",
                "status": "supported",
                "evidence_index": 0,
                "field": "result.requested_at",
            },
            {
                "kind": "count",
                "text": "1 cup",
                "status": "supported",
                "evidence_index": 0,
                "field": "result.counts.cup",
            },
            {
                "kind": "interval",
                "text": "between 9:12 and 9:18 am",
                "status": "supported",
                "evidence_index": 1,
                "field": "result.events[1]",
            },
        ],
    }


def test_an_unmatched_statement_is_flagged_and_the_answer_kept(
    client: TestClient, api: "FakeApi", scripted: type["Scripted"]
) -> None:
    text = "At 9:20 am there were 3 cups; one was taken at 9:15 am."
    # Sent back once, the model repeats it: the page shows it with what did not match.
    body = ask(client, api, scripted, text, rewritten=text)

    assert len(api.requests) == 3
    assert body["text"] == text
    check = body["check"]
    assert check["status"] == "unverified"
    assert [(c["text"], c["status"]) for c in check["claims"]] == [
        ("9:20 am", "supported"),
        ("3 cups", "unsupported"),
        ("9:15 am", "unsupported"),
    ]


def test_a_declined_answer_has_no_claims(
    client: TestClient, api: "FakeApi", scripted: type["Scripted"]
) -> None:
    api.replies.append(scripted.message(stop_reason="refusal"))

    body = client.post("/ask", json={"question": "Something it declines"}).json()

    assert body["check"] == {"status": "no_claims", "claims": []}
