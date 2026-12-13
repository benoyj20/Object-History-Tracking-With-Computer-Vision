"""Loading the history and the assistant at startup.

One `HistoryReader` serves every request. It reads its photos and events when it is built and
does not change afterwards, and its connection is read-only. Worker threads share it; the
reader runs its per-request queries one at a time, because one SQLite connection cannot run
two statements at once.
A history whose tracker runs change is picked up by restarting the service; `/health` says
when the history was read.
"""

import re
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import anthropic
import httpx2

from objhist_assistant.agent import AssistantError, create_client, resolve_model
from objhist_assistant.history_reader import (
    HistoryReader,
    HistoryReaderError,
    open_history_readonly,
)
from objhist_assistant.presets import PresetError, load_preset, resolve_preset

from .deadline import DeadlineTransport
from .schemas import DataVersion, HistoryReason
from .settings import ServiceSettings

ASSISTANT_REQUEST_TIMEOUT_SECONDS = 60.0
"""Per Claude request. A whole question is also bounded by `QUESTION_DEADLINE_SECONDS`
(deadline.py); most take a few seconds."""
ASSISTANT_MAX_RETRIES = 1

ClientFactory = Callable[[ServiceSettings], anthropic.Anthropic]


def default_client_factory(settings: ServiceSettings) -> anthropic.Anthropic:
    """A key from settings (which include `.env`) wins; otherwise the SDK's own credential
    chain, as the terminal chat uses. Raises AssistantError without credentials."""
    if settings.anthropic_api_key is not None:
        client = anthropic.Anthropic(api_key=settings.anthropic_api_key.get_secret_value())
    else:
        client = create_client()
    return client.with_options(
        timeout=ASSISTANT_REQUEST_TIMEOUT_SECONDS,
        max_retries=ASSISTANT_MAX_RETRIES,
        http_client=anthropic.DefaultHttpxClient(
            transport=DeadlineTransport(httpx2.HTTPTransport())
        ),
    )


@dataclass(frozen=True)
class LoadedHistory:
    reader: HistoryReader
    connection: sqlite3.Connection
    loaded_at: datetime

    @property
    def data_version(self) -> DataVersion:
        preset = self.reader.resolved.preset
        return DataVersion(
            preset=preset.name,
            description=preset.description,
            detector_version=preset.detector_version,
            tracker_version=preset.tracker_version,
            tracker_run_ids=list(self.reader.resolved.tracker_run_ids),
        )


@dataclass(frozen=True)
class HistoryUnavailable:
    reason: HistoryReason
    detail: str


def load_history(settings: ServiceSettings, now: datetime) -> LoadedHistory | HistoryUnavailable:
    path = settings.resolved_history_path
    if not path.is_file():
        return HistoryUnavailable(
            "missing_file",
            # Plain text: clients show it as is. The web page adds the build commands.
            "No history file was found at OBJHIST_HISTORY_PATH "
            "(by default under OBJHIST_DATA_DIR).",
        )
    try:
        preset = load_preset(settings.assistant_preset)
    except PresetError as error:
        return HistoryUnavailable("preset_invalid", _without_paths(str(error), path))
    try:
        connection = open_history_readonly(path, check_same_thread=False)
    except HistoryReaderError as error:
        return HistoryUnavailable("schema_mismatch", _without_paths(str(error), path))
    try:
        resolved = resolve_preset(connection, preset)
    except PresetError as error:
        connection.close()
        return HistoryUnavailable("no_runs", _without_paths(str(error), path))
    try:
        reader = HistoryReader(connection, resolved)
    except (HistoryReaderError, sqlite3.Error) as error:
        connection.close()
        return HistoryUnavailable("inconsistent", _without_paths(str(error), path))
    return LoadedHistory(reader, connection, now)


@dataclass(frozen=True)
class AssistantReady:
    client: anthropic.Anthropic
    model: str


@dataclass(frozen=True)
class AssistantUnconfigured:
    detail: str


def load_assistant(
    settings: ServiceSettings, client_factory: ClientFactory
) -> AssistantReady | AssistantUnconfigured:
    try:
        model = resolve_model(settings.llm_model)
        return AssistantReady(client_factory(settings), model)
    except AssistantError as error:
        return AssistantUnconfigured(
            f"{error}. Put ANTHROPIC_API_KEY=... in the repository's .env file (or run "
            "ant auth login); the service checks again on each question and page load, so "
            "no restart is needed."
        )


_ABSOLUTE_PATH = re.compile(r"""(?<![\w.])(?:[A-Za-z]:[\\/]|\\\\|/)[^\s'"]+""")
"""A Windows drive or UNC path, or a POSIX absolute path, up to the next space or quote."""


def _without_paths(message: str, history_path: Path) -> str:
    """Errors from the reader and presets name files; the page is not told where they live.
    The history path is named first (its forms may contain spaces), then any other path."""
    for form in {str(history_path), str(history_path.resolve())}:
        message = message.replace(form, "the history file")
    return _ABSOLUTE_PATH.sub("<path>", message)
