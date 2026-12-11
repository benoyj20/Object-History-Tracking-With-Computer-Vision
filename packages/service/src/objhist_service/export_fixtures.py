"""Record sample responses of every endpoint for the web app's contract tests.

`uv run python -m objhist_service.export_fixtures` writes `apps/web/tests/fixtures/*.json`
from the synthetic demo history (never real data), with a fixed clock and fixed IDs. The web
app's `pnpm test` parses each file with its zod schemas, and a service test regenerates the
files and fails if the committed ones are stale, so a contract change breaks both sides.
"""

import argparse
import json
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import anthropic
from fastapi.testclient import TestClient

from objhist_assistant.agent import Answer, AssistantError, ToolCall
from objhist_assistant.prompt import PROMPT_VERSION
from objhist_assistant.tools import run_tool

from .demo import build_demo
from .errors import Problem
from .history import LoadedHistory
from .main import create_app
from .routes import ask_out
from .settings import REPO_ROOT, ServiceSettings

FIXTURES_DIR = REPO_ROOT / "apps" / "web" / "tests" / "fixtures"
FIXED_NOW = datetime(2026, 12, 1, 20, 0, tzinfo=timezone(timedelta(hours=-5)))
FIXED_CONVERSATION_ID = "0123456789abcdef0123456789abcdef"
FIXTURE_MODEL = "claude-opus-5-5"
MORNING = "2026-12-01-0900"


def _offline_client(_settings: ServiceSettings) -> anthropic.Anthropic:
    return anthropic.Anthropic(api_key="fixture-only")


def _unconfigured(_settings: ServiceSettings) -> anthropic.Anthropic:
    raise AssistantError(
        "no Claude API credentials found: run `ant auth login`, or set ANTHROPIC_API_KEY"
    )


def build_fixtures(work_dir: Path) -> dict[str, object]:
    demo = build_demo(work_dir / "demo")
    settings = ServiceSettings.model_validate(
        {
            "data_dir": work_dir / "data",
            "history_path": demo.history_path,
            "sequences_dir": demo.sequences_dir,
            "thumbnail_dir": work_dir / "thumbnails",
            "assistant_preset": str(demo.preset_path),
            "llm_model": FIXTURE_MODEL,
            "ANTHROPIC_API_KEY": None,
        }
    )
    fixtures: dict[str, object] = {}
    app = create_app(settings, client_factory=_offline_client, clock=lambda: FIXED_NOW)
    with TestClient(app, base_url="http://127.0.0.1") as client:

        def get(path: str, **params: str) -> object:
            response = client.get(path, params=params)
            return response.json()

        fixtures["health-ok"] = get("/health")
        # One named session and one without, so both shapes are recorded.
        fixtures["session-named"] = client.put(
            f"/sessions/{MORNING}/name", json={"name": "Breakfast clean-up"}
        ).json()
        fixtures["sessions"] = get("/sessions")
        fixtures["session-photos"] = get(f"/sessions/{MORNING}/photos")
        fixtures["session-detected-counts"] = get(f"/sessions/{MORNING}/detected-counts")
        fixtures["change-confidence"] = get(f"/sessions/{MORNING}/change-confidence")
        fixtures["session-boxes"] = get(f"/sessions/{MORNING}/boxes", aligned="true")
        fixtures["events-session"] = get("/events", session_id=MORNING)
        fixtures["counts-within"] = get("/counts", at="2026-12-01T09:20:00-05:00")
        fixtures["counts-after-end"] = get("/counts", at="2026-12-01T12:00:00-05:00")
        fixtures["snapshot-photo"] = get("/snapshot", photo_id=f"{MORNING}/000007.jpg")
        fixtures["snapshot-latest"] = get("/snapshot")
        fixtures["snapshot-before-first"] = get("/snapshot", at="2026-11-30T12:00:00-05:00")
        fixtures["problem-invalid-request"] = get("/events", start="noon")
        fixtures["problem-not-found"] = get("/snapshot", photo_id=f"{MORNING}/999999.jpg")
        # Box 1 is "cup 1", here all session; box 0 is the glass, which moved in.
        fixtures["spot"] = get("/spot", photo_id=f"{MORNING}/000007.jpg", box="1")
        fixtures["session-moves"] = get(f"/sessions/{MORNING}/moves")
        fixtures["move-trails"] = get("/move-trails", photo_id=f"{MORNING}/000006.jpg")

        history = app.state.service.history
        assert isinstance(history, LoadedHistory)
        fixtures["ask-answered"] = _ask_fixture(history, "answered").model_dump(mode="json")
        fixtures["ask-declined"] = _ask_fixture(history, "declined").model_dump(mode="json")
        fixtures["ask-unverified"] = _ask_fixture(history, "unverified").model_dump(mode="json")

    unconfigured = create_app(settings, client_factory=_unconfigured, clock=lambda: FIXED_NOW)
    with TestClient(unconfigured, base_url="http://127.0.0.1") as client:
        fixtures["health-unconfigured"] = client.get("/health").json()
        fixtures["problem-assistant-unconfigured"] = client.post(
            "/ask", json={"question": "What is on the counter?"}
        ).json()

    missing = settings.model_copy(update={"history_path": work_dir / "missing.sqlite"})
    no_history = create_app(missing, client_factory=_offline_client, clock=lambda: FIXED_NOW)
    with TestClient(no_history, base_url="http://127.0.0.1") as client:
        fixtures["health-history-missing"] = client.get("/health").json()
        fixtures["problem-history-unavailable"] = client.get("/sessions").json()

    fixtures["problem-assistant-busy"] = Problem(
        type="assistant-busy",
        title="The assistant is busy",
        status=503,
        detail="Another question is being answered. Try again in a few seconds.",
        retry_after_seconds=5,
    ).model_dump(exclude_none=True)
    fixtures["problem-assistant-timeout"] = Problem(
        type="assistant-timeout",
        title="The assistant timed out",
        status=504,
        detail="The Claude API did not answer in time; try again.",
    ).model_dump(exclude_none=True)
    fixtures["problem-conversation-not-found"] = Problem(
        type="conversation-not-found",
        title="Conversation not found",
        status=404,
        detail="That conversation has ended. A new conversation will start with your next question.",
    ).model_dump(exclude_none=True)
    return fixtures


_ASK_TEXTS = {
    # Every time and count is in the lookups, so the answer check verifies it.
    "answered": "At 9:20 am there was 1 cup on the counter. The second cup was taken away "
    "between 9:12 and 9:18 am.",
    # 9:15 am is between two photos: no lookup returned it, so the check flags it.
    "unverified": "At 9:20 am there was 1 cup on the counter. The second cup was taken away "
    "at 9:15 am.",
    "declined": "The model declined to answer this question. Try asking it another way.",
}


def _ask_fixture(history: LoadedHistory, outcome: str) -> object:
    lookups = (
        ("counts_at", {"at": "2026-12-01T09:20:00-05:00"}),
        (
            "class_events",
            {
                "class_name": "cup",
                "session_id": None,
                "start": None,
                "end": "2026-12-01T09:20:00-05:00",
            },
        ),
    )
    declined = outcome == "declined"
    tool_calls = tuple(
        ToolCall(name, arguments, False, run_tool(history.reader, name, arguments).content)
        for name, arguments in (() if declined else lookups)
    )
    answer = Answer(
        outcome="declined" if declined else "answered",
        text=_ASK_TEXTS[outcome],
        tool_calls=tool_calls,
        models=(FIXTURE_MODEL,),
        fell_back=False,
        record={
            "asked_at": FIXED_NOW.isoformat(timespec="seconds"),
            "requested_model": FIXTURE_MODEL,
            "prompt_version": PROMPT_VERSION,
        },
    )
    return ask_out(answer, FIXED_CONVERSATION_ID, 1, 20, history)


def write_fixtures(fixtures: dict[str, object], folder: Path) -> list[Path]:
    folder.mkdir(parents=True, exist_ok=True)
    written = []
    for name, value in sorted(fixtures.items()):
        path = folder / f"{name}.json"
        path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        written.append(path)
    return written


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--out", type=Path, default=FIXTURES_DIR)
    args = parser.parse_args(argv)
    with tempfile.TemporaryDirectory() as work:
        written = write_fixtures(build_fixtures(Path(work)), args.out)
    print(f"wrote {len(written)} fixtures to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
