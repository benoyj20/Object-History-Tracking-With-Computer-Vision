"""MLflow tracing of `/ask`, against a scripted Claude API and a temporary SQLite store.

MLflow 3.17 refuses the `file:` store unless MLFLOW_ALLOW_FILE_STORE is set, so the store is
the same kind as the repository's (`sqlite:///runs/mlflow/mlflow.db`), under pytest's tmp dir.
"""

import logging
import os
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import TYPE_CHECKING

import mlflow
import pytest
from fastapi.testclient import TestClient
from mlflow.entities import Trace

from objhist_assistant.agent import DEFAULT_MODEL, Conversation
from objhist_assistant.prompt import PROMPT_VERSION
from objhist_service.conversations import ConversationStore
from objhist_service.history import LoadedHistory
from objhist_service.settings import REPO_ROOT
from objhist_service.tracing import (
    EXPERIMENT_NAME,
    MlflowAskTracer,
    ask_tracer,
    resolve_tracking_uri,
)

if TYPE_CHECKING:
    from conftest import FakeApi, Scripted, Service

AT = {"at": "2026-12-01T09:20:00-05:00"}
GROUNDED = "At 9:20 am there was 1 cup, as of the photo at 9:18 am."


@pytest.fixture(scope="module")
def tracking_uri(tmp_path_factory: pytest.TempPathFactory) -> str:
    """One store per module: creating its tables takes a few seconds."""
    database = tmp_path_factory.mktemp("mlflow") / "mlflow.db"
    return "sqlite:///" + database.as_posix()


@pytest.fixture(autouse=True)
def restore_mlflow() -> Iterator[None]:
    """The tracer sets MLflow's process-wide tracking URI; put it back after each test."""
    previous = os.environ.get("MLFLOW_TRACKING_URI")
    yield
    mlflow.flush_trace_async_logging()
    mlflow.set_tracking_uri(previous)
    mlflow.tracing.reset()


def traced_client(service: "Service", uri: str) -> tuple[TestClient, MlflowAskTracer | None]:
    """The service with tracing wired in as `create_app` should (see the module docstring of
    objhist_service.tracing): a tracer built from the settings and the loaded history."""
    client = service.client(mlflow_tracking_uri=uri)
    state = client.app.state.service
    assert isinstance(state.history, LoadedHistory) and state.conversations is not None
    tracer = ask_tracer(state.settings, state.history)
    state.conversations.tracer = tracer
    return client, tracer if isinstance(tracer, MlflowAskTracer) else None


def traces_of(tracer: MlflowAskTracer, conversation_id: str) -> list[Trace]:
    mlflow.flush_trace_async_logging()
    traces = mlflow.search_traces(
        locations=[tracer.experiment_id], return_type="list", include_spans=True
    )
    found = [t for t in traces if t.info.tags.get("objhist.conversation_id") == conversation_id]
    return sorted(found, key=lambda t: int(t.info.tags["objhist.turn"]))


def script_grounded_answer(api: "FakeApi", scripted: type["Scripted"]) -> None:
    api.replies += [
        scripted.message(scripted.tool_use("t1", "counts_at", AT), stop_reason="tool_use"),
        scripted.message(scripted.text(GROUNDED)),
    ]


def test_each_question_is_one_trace_with_its_requests_and_lookups(
    service: "Service", api: "FakeApi", scripted: type["Scripted"], tracking_uri: str
) -> None:
    client, tracer = traced_client(service, tracking_uri)
    assert tracer is not None
    script_grounded_answer(api, scripted)

    with client:
        body = client.post("/ask", json={"question": "How many cups at 9:20?"}).json()

    assert body["text"] == GROUNDED and body["check"]["status"] == "verified"
    (trace,) = traces_of(tracer, body["conversation_id"])
    assert trace.info.state == "OK"
    tags = trace.info.tags
    assert {key: tags[key] for key in tags if key.startswith("objhist.")} == {
        "objhist.conversation_id": body["conversation_id"],
        "objhist.turn": "1",
        "objhist.model": DEFAULT_MODEL,
        "objhist.models": DEFAULT_MODEL,
        "objhist.fell_back": "false",
        "objhist.prompt_version": PROMPT_VERSION,
        "objhist.data.preset": "demo",
        "objhist.data.detector_version": body["data"]["detector_version"],
        "objhist.data.tracker_version": body["data"]["tracker_version"],
        "objhist.data.tracker_run_ids": ",".join(map(str, body["data"]["tracker_run_ids"])),
        "objhist.outcome": "answered",
        "objhist.stop_reason": "end_turn",
        "objhist.tool_calls": "1",
        "objhist.check_status": "verified",
        "objhist.unsupported_claims": "0",
    }
    assert trace.info.trace_metadata["mlflow.trace.session"] == body["conversation_id"]

    spans = trace.data.spans
    root = next(s for s in spans if s.parent_id is None)
    children = sorted(
        (s for s in spans if s.parent_id == root.span_id), key=lambda s: s.start_time_ns
    )
    assert (root.name, root.span_type) == ("ask", "AGENT")
    assert [(s.name, s.span_type) for s in children] == [
        ("claude", "LLM"),
        ("counts_at", "TOOL"),
        ("claude", "LLM"),
        ("answer_check", "EVALUATOR"),
    ]
    assert root.inputs == {"question": "How many cups at 9:20?"}
    assert root.outputs["text"] == GROUNDED and root.outputs["check"]["status"] == "verified"

    first, tool, second, check = children
    assert first.inputs["model"] == DEFAULT_MODEL
    # The first request carries this turn's question; the second also the tool round.
    assert [m["role"] for m in first.inputs["messages"]] == ["user"]
    assert [m["role"] for m in second.inputs["messages"]] == ["user", "assistant", "user"]
    assert first.outputs["stop_reason"] == "tool_use"
    assert first.outputs["content"][0]["name"] == "counts_at"
    assert first.attributes["mlflow.chat.tokenUsage"]["input_tokens"] == 10
    assert tool.inputs == AT
    assert tool.outputs["counts"] == body["evidence"][0]["result"]["counts"]
    assert second.outputs["content"] == [{"type": "text", "text": GROUNDED}]
    assert check.outputs["status"] == "verified"
    # No credential or system prompt reaches the store.
    assert "test-key" not in trace.to_json()
    assert "You answer questions about what was on a kitchen counter" not in trace.to_json()


def test_turns_of_one_conversation_share_a_session(
    service: "Service", api: "FakeApi", scripted: type["Scripted"], tracking_uri: str
) -> None:
    client, tracer = traced_client(service, tracking_uri)
    assert tracer is not None
    api.replies += [
        scripted.message(scripted.text("First.")),
        scripted.message(scripted.text("It was 6 cups.")),
        # Sent back because no lookup gave 6 cups; the model repeats it.
        scripted.message(scripted.text("It was 6 cups.")),
    ]

    with client:
        first = client.post("/ask", json={"question": "One?"}).json()
        client.post("/ask", json={"question": "Two?", "conversation_id": first["conversation_id"]})

    traces = traces_of(tracer, first["conversation_id"])
    assert [t.info.tags["objhist.turn"] for t in traces] == ["1", "2"]
    assert {t.info.trace_metadata["mlflow.trace.session"] for t in traces} == {
        first["conversation_id"]
    }
    # "6 cups" was not looked up: the trace says so, as the page does.
    assert [t.info.tags["objhist.check_status"] for t in traces] == ["no_claims", "unverified"]


def test_a_failed_question_is_traced_as_an_error(
    service: "Service", api: "FakeApi", scripted: type["Scripted"], tracking_uri: str
) -> None:
    client, tracer = traced_client(service, tracking_uri)
    assert tracer is not None
    api.replies.append(scripted.error(500, "api_error"))

    with client:
        response = client.post("/ask", json={"question": "Anything?"})
    assert response.status_code == 502

    mlflow.flush_trace_async_logging()
    traces = mlflow.search_traces(
        locations=[tracer.experiment_id], return_type="list", include_spans=True
    )
    failed = [t for t in traces if t.info.tags.get("objhist.outcome") == "error"]
    (trace,) = failed
    assert trace.info.state == "ERROR"
    assert trace.info.tags["objhist.error"] == "AssistantError"
    assert [s.name for s in trace.data.spans if s.parent_id is not None] == ["claude"]


def test_the_conversation_is_left_as_it_was(
    service: "Service", api: "FakeApi", scripted: type["Scripted"], tracking_uri: str
) -> None:
    client = service.client()
    state = client.app.state.service
    assert isinstance(state.history, LoadedHistory)
    conversation = Conversation(api.client(state.settings), state.history.reader)
    tracer = ask_tracer(
        state.settings.model_copy(update={"mlflow_tracking_uri": tracking_uri}), state.history
    )
    store = ConversationStore(lambda _session: conversation, tracer=tracer)
    script_grounded_answer(api, scripted)

    store.ask("How many cups at 9:20?", None)

    assert "_send" not in vars(conversation) and "_run" not in vars(conversation)


def test_without_the_setting_nothing_is_traced(service: "Service") -> None:
    client = service.client()
    state = client.app.state.service
    assert isinstance(state.history, LoadedHistory)

    assert ask_tracer(state.settings, state.history) is None


def test_without_the_setting_mlflow_is_not_imported() -> None:
    code = (
        "import sys\n"
        "import objhist_service.main, objhist_service.conversations, objhist_service.tracing\n"
        "assert 'mlflow' not in sys.modules, 'mlflow was imported'\n"
    )
    result = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, timeout=120, check=False
    )
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize("broken", ["nosuchscheme://store", "sqlite:///{file}/mlflow.db"])
def test_an_unusable_store_leaves_tracing_off_and_answers(
    service: "Service",
    api: "FakeApi",
    scripted: type["Scripted"],
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
    broken: str,
) -> None:
    not_a_folder = tmp_path / "not-a-folder"
    not_a_folder.write_text("a file where the store's folder should be", encoding="utf-8")
    caplog.set_level(logging.WARNING, "objhist_service.tracing")
    client, tracer = traced_client(service, broken.format(file=not_a_folder.as_posix()))
    script_grounded_answer(api, scripted)

    with client:
        response = client.post("/ask", json={"question": "How many cups at 9:20?"})

    assert tracer is None
    assert "MLflow tracing is off" in caplog.text
    assert response.status_code == 200 and response.json()["text"] == GROUNDED


def test_a_store_that_breaks_later_does_not_fail_the_question(
    service: "Service", api: "FakeApi", scripted: type["Scripted"], tracking_uri: str
) -> None:
    client, tracer = traced_client(service, tracking_uri)
    assert tracer is not None
    mlflow.set_tracking_uri("nosuchscheme://gone")
    script_grounded_answer(api, scripted)

    with client:
        response = client.post("/ask", json={"question": "How many cups at 9:20?"})

    assert response.status_code == 200 and response.json()["text"] == GROUNDED


def test_mlflow_raising_does_not_fail_the_question(
    service: "Service",
    api: "FakeApi",
    scripted: type["Scripted"],
    tracking_uri: str,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    client, tracer = traced_client(service, tracking_uri)
    assert tracer is not None

    def fail(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("MLflow is broken")

    monkeypatch.setattr(mlflow, "start_span", fail)
    monkeypatch.setattr(mlflow, "update_current_trace", fail)
    caplog.set_level(logging.WARNING, "objhist_service.tracing")
    script_grounded_answer(api, scripted)

    with client:
        response = client.post("/ask", json={"question": "How many cups at 9:20?"})

    assert response.status_code == 200
    body = response.json()
    assert body["text"] == GROUNDED and len(body["evidence"]) == 1
    assert "could not start the ask span" in caplog.text


def test_the_experiment_is_a_genai_experiment(tracking_uri: str, service: "Service") -> None:
    client = service.client()
    state = client.app.state.service
    assert isinstance(state.history, LoadedHistory)
    ask_tracer(
        state.settings.model_copy(update={"mlflow_tracking_uri": tracking_uri}), state.history
    )

    experiment = mlflow.MlflowClient(tracking_uri).get_experiment_by_name(EXPERIMENT_NAME)
    assert experiment is not None
    assert experiment.tags["mlflow.experimentKind"] == "genai_development"
    assert experiment.artifact_location.endswith("/artifacts")


@pytest.mark.parametrize(
    ("uri", "expected"),
    [
        (
            "sqlite:///runs/mlflow/mlflow.db",
            "sqlite:///" + (REPO_ROOT / "runs/mlflow/mlflow.db").as_posix(),
        ),
        (
            "sqlite:///C:/stores/mlflow.db" if os.name == "nt" else "sqlite:////stores/mlflow.db",
            None,
        ),
        ("http://127.0.0.1:5000", None),
        ("databricks", None),
    ],
)
def test_relative_sqlite_paths_are_taken_from_the_repository(
    uri: str, expected: str | None
) -> None:
    assert resolve_tracking_uri(uri) == (expected or uri)
