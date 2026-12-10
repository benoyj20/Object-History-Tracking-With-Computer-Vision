"""Optional MLflow tracing of the assistant's questions.

With `OBJHIST_MLFLOW_TRACKING_URI` set, every question asked through `/ask` becomes one trace in
the MLflow experiment `objhist-assistant`:

    ask (AGENT)                  the question in; outcome, answer text and answer check out
    ├── claude (LLM)             one per Messages API request: this turn's messages in; the
    │                            response's text, tool calls and thinking out; token usage
    ├── counts_at (TOOL)         one per tool call, named after the tool: arguments in, the
    │                            JSON result out; status ERROR when the call was rejected
    ├── claude (LLM)
    └── answer_check (EVALUATOR) the claims the answer check read, and its status

The trace's tags (`objhist.*`) name the model, prompt version, data version (preset, detector,
tracker and its runs), conversation ID, turn, outcome (`error` when the question failed) and
the answer check's status; the conversation ID is also the trace's session, so the MLflow UI
can group a conversation's turns. Earlier turns are in earlier traces of the same session.

Never recorded: the API key or any request header (spans are built from the SDK's response
objects, not its HTTP traffic), the system prompt and tool definitions (constants, named by
the prompt version), and photos (the assistant only ever sees JSON).

Tracing never changes an answer. Every MLflow call is guarded: a failure is logged and the
question goes on. Traces are exported from MLflow's background thread (async trace logging, on
by default), so a slow or broken store does not hold up the answer, and the exporter is built at
startup rather than during the first question. Without the setting, MLflow is not imported.
"""

import itertools
import logging
from collections.abc import Callable, Iterator, Mapping
from contextlib import AbstractContextManager, contextmanager
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import TYPE_CHECKING

from pydantic import BaseModel

from objhist_assistant.agent import Answer, Conversation, ToolCall
from objhist_assistant.answer_check import AnswerCheck, check_answer
from objhist_assistant.prompt import PROMPT_VERSION

from .conversations import Asker, AskTracer
from .history import LoadedHistory
from .schemas import DataVersion
from .settings import REPO_ROOT, ServiceSettings

if TYPE_CHECKING:
    from anthropic.types.beta import BetaMessage, BetaToolResultBlockParam, BetaToolUseBlock
    from mlflow.entities import LiveSpan

EXPERIMENT_NAME = "objhist-assistant"
EXPERIMENT_KIND_TAG = "mlflow.experimentKind"
GENAI_EXPERIMENT_KIND = "genai_development"
"""Makes the MLflow UI open the experiment on its traces."""
SQLITE_URI_PREFIX = "sqlite:///"
ARTIFACTS_DIRNAME = "artifacts"
"""As for the detector runs: a SQLite store keeps its artifacts beside the database."""
MAX_SPAN_NAME_CHARACTERS = 64
"""Tool spans are named after the tool the model called, which is untrusted output."""
_OPAQUE_BLOCK_FIELDS = frozenset({"signature", "data"})
"""Thinking signatures and redacted thinking: opaque to people, and large."""

_logger = logging.getLogger(__name__)


class TracingSetupError(RuntimeError):
    """The MLflow store cannot take traces as configured."""


def ask_tracer(settings: ServiceSettings, history: LoadedHistory) -> AskTracer | None:
    """The MLflow tracer when `OBJHIST_MLFLOW_TRACKING_URI` is set, else None. A store that
    cannot be opened leaves tracing off with a warning: the service then runs as without it."""
    if settings.mlflow_tracking_uri is None:
        return None
    try:
        return MlflowAskTracer.connect(resolve_tracking_uri(settings.mlflow_tracking_uri), history)
    # Tracing is optional: whatever MLflow raises, the service must still start and answer.
    except Exception:
        _logger.warning(
            "MLflow tracing is off: the store in OBJHIST_MLFLOW_TRACKING_URI could not be used",
            exc_info=True,
        )
        return None


def resolve_tracking_uri(uri: str) -> str:
    """A relative SQLite path is taken from the repository root, like the service's other
    paths and the Makefile's MLflow store; other URIs are used as given."""
    if not uri.startswith(SQLITE_URI_PREFIX):
        return uri
    database = Path(uri.removeprefix(SQLITE_URI_PREFIX))
    if database.is_absolute() or database.name == ":memory:":
        return uri
    return SQLITE_URI_PREFIX + (REPO_ROOT / database).as_posix()


@dataclass(frozen=True)
class MlflowAskTracer:
    experiment_id: str
    data: DataVersion
    known_classes: tuple[str, ...]
    """Read by the answer check, as `ask_out` does, so the traced status matches the page's."""

    @classmethod
    def connect(cls, tracking_uri: str, history: LoadedHistory) -> "MlflowAskTracer":
        """Find or create the experiment and start MLflow's exporter. Raises on failure."""
        import mlflow
        from mlflow import MlflowClient

        artifact_location = None
        if tracking_uri.startswith(SQLITE_URI_PREFIX):
            database = Path(tracking_uri.removeprefix(SQLITE_URI_PREFIX))
            database.parent.mkdir(parents=True, exist_ok=True)
            artifact_location = (database.parent / ARTIFACTS_DIRNAME).resolve().as_uri()
        client = MlflowClient(tracking_uri)
        experiment = client.get_experiment_by_name(EXPERIMENT_NAME)
        if experiment is None:
            experiment_id = client.create_experiment(
                EXPERIMENT_NAME,
                artifact_location=artifact_location,
                tags={EXPERIMENT_KIND_TAG: GENAI_EXPERIMENT_KIND},
            )
        elif experiment.lifecycle_stage != "active":
            raise TracingSetupError(
                f"experiment {EXPERIMENT_NAME} is deleted; restore it with `uv run mlflow "
                f"experiments restore --experiment-id {experiment.experiment_id}`"
            )
        else:
            experiment_id = experiment.experiment_id
        # The exporter writes to the global tracking URI; this process traces nothing else.
        mlflow.set_tracking_uri(tracking_uri)
        mlflow.tracing.enable()
        return cls(experiment_id, history.data_version, history.reader.class_names())

    def traced(self, conversation: Asker, conversation_id: str, turn: int) -> Asker:
        return _TracedAsk(self, conversation, conversation_id, turn)


@dataclass(frozen=True)
class _TracedAsk:
    tracer: MlflowAskTracer
    conversation: Asker
    conversation_id: str
    turn: int

    def ask(self, question: str) -> Answer:
        import mlflow
        from mlflow.entities import SpanType
        from mlflow.entities.trace_location import MlflowExperimentLocation

        destination = MlflowExperimentLocation(self.tracer.experiment_id)
        with _span("ask", SpanType.AGENT, trace_destination=destination) as root:
            _record(root, "recording the question", lambda s: s.set_inputs({"question": question}))
            _guarded(
                "tagging the trace",
                lambda: mlflow.update_current_trace(
                    tags=self._question_tags(),
                    session_id=self.conversation_id,
                    request_preview=question,
                ),
            )
            try:
                with _instrumented(self.conversation):
                    answer = self.conversation.ask(question)
            except BaseException as error:
                failure = {"objhist.outcome": "error", "objhist.error": type(error).__name__}
                _guarded(
                    "tagging the failed trace", lambda: mlflow.update_current_trace(tags=failure)
                )
                raise
            self._record_answer(root, answer)
            return answer

    def _record_answer(self, root: "LiveSpan | None", answer: Answer) -> None:
        import mlflow
        from mlflow.entities import SpanType

        check: AnswerCheck | None = None
        with _span("answer_check", SpanType.EVALUATOR) as span:
            _record(
                span, "recording the answer check", lambda s: s.set_inputs(_check_inputs(answer))
            )
            try:
                check = check_answer(answer.text, answer.tool_calls, self.tracer.known_classes)
            except Exception:
                _logger.warning("the answer check failed while tracing", exc_info=True)
            if check is not None:
                _record(span, "recording the answer check", lambda s: s.set_outputs(asdict(check)))
        _guarded(
            "tagging the answer",
            lambda: mlflow.update_current_trace(
                tags=_answer_tags(answer, check), response_preview=answer.text
            ),
        )
        _record(
            root,
            "recording the answer",
            lambda s: s.set_outputs(
                {
                    "outcome": answer.outcome,
                    "text": answer.text,
                    "check": None if check is None else asdict(check),
                }
            ),
        )

    def _question_tags(self) -> dict[str, str]:
        data = self.tracer.data
        tags = {
            "objhist.conversation_id": self.conversation_id,
            "objhist.turn": str(self.turn),
            "objhist.prompt_version": PROMPT_VERSION,
            "objhist.data.preset": data.preset,
            "objhist.data.detector_version": data.detector_version,
            "objhist.data.tracker_version": data.tracker_version,
            "objhist.data.tracker_run_ids": ",".join(str(i) for i in data.tracker_run_ids),
        }
        if isinstance(self.conversation, Conversation):
            # The served model replaces it once there is an answer.
            tags["objhist.model"] = self.conversation.model
        return tags


def _answer_tags(answer: Answer, check: AnswerCheck | None) -> dict[str, str]:
    tags = {
        "objhist.outcome": answer.outcome,
        "objhist.models": ",".join(answer.models),
        "objhist.fell_back": str(answer.fell_back).lower(),
        "objhist.prompt_version": str(answer.record.get("prompt_version", PROMPT_VERSION)),
        "objhist.stop_reason": str(answer.record.get("stop_reason")),
        "objhist.tool_calls": str(len(answer.tool_calls)),
        "objhist.check_status": "failed" if check is None else check.status,
    }
    if answer.models:
        tags["objhist.model"] = answer.models[-1]
    if check is not None:
        tags["objhist.unsupported_claims"] = str(
            sum(1 for claim in check.claims if claim.status == "unsupported")
        )
    return tags


def _check_inputs(answer: Answer) -> dict[str, object]:
    return {"text": answer.text, "lookups": [call.name for call in answer.tool_calls]}


# Spans for the Claude requests and tool calls -----------------------------------------------


@contextmanager
def _instrumented(conversation: Asker) -> Iterator[None]:
    """Spans for each Claude request and tool call of one question. `Conversation` has no hook
    for them, so its `_send` and `_run` are wrapped on this one instance while the question
    runs; only one question runs at a time, so nothing else sees the wrappers. Other askers,
    such as test doubles, get the question's span only."""
    if not isinstance(conversation, Conversation):
        yield
        return
    from mlflow.entities import SpanType

    try:
        send, run = conversation._send, conversation._run
        turn_start = len(conversation._messages)
    except AttributeError:
        _logger.warning("Conversation has changed; tracing the question without its requests")
        yield
        return
    requests = itertools.count(1)

    def traced_send() -> "BetaMessage":
        number = next(requests)
        with _span("claude", SpanType.LLM) as span:
            _record(
                span,
                "recording a Claude request",
                lambda s: s.set_inputs(
                    {
                        "model": conversation.model,
                        "request": number,
                        "messages": [_message_json(m) for m in conversation._messages[turn_start:]],
                    }
                ),
            )
            response = send()
            _record(span, "recording a Claude response", lambda s: _record_response(s, response))
            return response

    def traced_run(tool_use: "BetaToolUseBlock") -> tuple[ToolCall, "BetaToolResultBlockParam"]:
        with _span(str(tool_use.name)[:MAX_SPAN_NAME_CHARACTERS], SpanType.TOOL) as span:
            _record(span, "recording a tool call", lambda s: s.set_inputs(tool_use.input))
            call, block = run(tool_use)
            _record(span, "recording a tool result", lambda s: _record_tool_result(s, call))
            return call, block

    # Instance attributes shadow the class's methods; deleting them restores the methods.
    conversation._send = traced_send
    conversation._run = traced_run
    try:
        yield
    finally:
        del conversation._send
        del conversation._run


def _record_response(span: "LiveSpan", response: "BetaMessage") -> None:
    from mlflow.tracing.constant import SpanAttributeKey

    span.set_outputs(
        {
            "model": response.model,
            "stop_reason": response.stop_reason,
            "content": [_block_json(block) for block in response.content],
        }
    )
    usage = response.usage
    tokens = {
        "input_tokens": usage.input_tokens,
        "output_tokens": usage.output_tokens,
        "total_tokens": usage.input_tokens + usage.output_tokens,
    }
    for key in ("cache_read_input_tokens", "cache_creation_input_tokens"):
        value = getattr(usage, key, None)
        if isinstance(value, int):
            tokens[key] = value
    span.set_attribute(SpanAttributeKey.CHAT_USAGE, tokens)
    span.set_attribute("objhist.model", response.model)


def _record_tool_result(span: "LiveSpan", call: ToolCall) -> None:
    span.set_outputs(call.result)
    span.set_attribute("objhist.is_error", call.is_error)
    if call.is_error:
        span.set_status("ERROR")


def _message_json(message: Mapping[str, object]) -> dict[str, object]:
    content = message.get("content")
    blocks = content if isinstance(content, list) else [content]
    return {"role": message.get("role"), "content": [_block_json(block) for block in blocks]}


def _block_json(block: object) -> object:
    data = (
        block.model_dump(mode="json", exclude_none=True) if isinstance(block, BaseModel) else block
    )
    if isinstance(data, dict):
        return {key: value for key, value in data.items() if key not in _OPAQUE_BLOCK_FIELDS}
    return data


# Guards: MLflow failures are logged, never raised into the question ------------------------


def _guarded(what: str, action: Callable[[], object]) -> None:
    try:
        action()
    # Deliberately broad: tracing is observability only, and must never fail a question.
    except Exception:
        _logger.warning(
            "MLflow tracing failed while %s; the answer is unaffected", what, exc_info=True
        )


def _record(span: "LiveSpan | None", what: str, apply: Callable[["LiveSpan"], object]) -> None:
    if span is not None:
        _guarded(what, lambda: apply(span))


@contextmanager
def _span(name: str, span_type: str, **options: object) -> Iterator["LiveSpan | None"]:
    """`mlflow.start_span`, except that MLflow failing to open or close the span is logged and
    the body runs anyway; an exception from the body is passed through unchanged."""
    import mlflow

    manager: AbstractContextManager[LiveSpan] | None = None
    try:
        manager = mlflow.start_span(name=name, span_type=span_type, **options)
        span = manager.__enter__()
    except Exception:
        _logger.warning("MLflow tracing could not start the %s span", name, exc_info=True)
        manager = None
    if manager is None:
        yield None
        return
    try:
        yield span
    except BaseException as error:
        _close(manager, name, error)
        raise
    _close(manager, name, None)


def _close(
    manager: "AbstractContextManager[LiveSpan]", name: str, error: BaseException | None
) -> None:
    try:
        if error is None:
            manager.__exit__(None, None, None)
        else:
            # MLflow records the exception on the span and lets it propagate.
            manager.__exit__(type(error), error, error.__traceback__)
    except Exception as raised:
        if raised is not error:
            _logger.warning("MLflow tracing could not end the %s span", name, exc_info=True)
