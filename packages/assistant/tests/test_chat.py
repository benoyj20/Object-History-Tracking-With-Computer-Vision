"""The terminal chat: startup errors, the provenance line, and a scripted session."""

from pathlib import Path

import anthropic
import httpx2
import pytest

from objhist_assistant import chat
from objhist_assistant.agent import AssistantError, Conversation, create_client
from objhist_assistant.history_reader import HistoryReader

CREDENTIAL_VARIABLES = ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE")


def test_missing_credentials_are_explained(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for name in CREDENTIAL_VARIABLES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.delenv("ANTHROPIC_CONFIG_DIR", raising=False)

    with pytest.raises(AssistantError, match="ant auth login"):
        create_client()


def test_missing_history_stops_startup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")

    status = chat.main(["--history", str(tmp_path / "missing.sqlite")])

    assert status == 1
    assert "no history" in capsys.readouterr().err


def test_unknown_preset_stops_startup(capsys: pytest.CaptureFixture[str]) -> None:
    assert chat.main(["--preset", "no-such-preset"]) == 1
    assert "available: default" in capsys.readouterr().err


def test_session_prints_answers_with_their_provenance(
    reader: HistoryReader, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    replies = [
        {
            "type": "tool_use",
            "id": "t1",
            "name": "class_events",
            "input": {"class_name": "knife", "session_id": None, "start": None, "end": None},
        },
        {"type": "text", "text": "A knife was put down between 10:30 and 10:45 am."},
    ]

    def respond(request: httpx2.Request) -> httpx2.Response:
        block = replies.pop(0)
        return httpx2.Response(
            200,
            json={
                "id": "msg_test",
                "type": "message",
                "role": "assistant",
                "model": "claude-opus-5-5",
                "content": [block],
                "stop_reason": "tool_use" if block["type"] == "tool_use" else "end_turn",
                "stop_sequence": None,
                "usage": {"input_tokens": 10, "output_tokens": 5},
            },
        )

    client = anthropic.Anthropic(
        api_key="test-key",
        max_retries=0,
        http_client=anthropic.DefaultHttpxClient(transport=httpx2.MockTransport(respond)),
    )
    typed = iter(["", "When was the knife put down?", "quit"])
    monkeypatch.setattr("builtins.input", lambda _prompt: next(typed))

    chat.run(Conversation(client, reader))

    out = capsys.readouterr().out
    assert "assistant> A knife was put down between 10:30 and 10:45 am." in out
    assert "[model claude-opus-5-5; tools: class_events]" in out


def test_data_description_names_the_preset_and_runs(reader: HistoryReader) -> None:
    description = chat.describe_data(reader.resolved)

    assert "preset 'test'" in description
    assert f"runs of {len(reader.resolved.runs)} sessions" in description
