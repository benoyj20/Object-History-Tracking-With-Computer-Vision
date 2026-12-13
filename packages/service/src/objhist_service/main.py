"""The FastAPI app factory. Run the service with `make service`, which starts
`uvicorn --factory objhist_service.main:create_app --host 127.0.0.1 --port 8000`.

There is deliberately no module-level `app`: importing this module must not read `.env` or
open the history.
"""

import logging
import threading
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import datetime

from fastapi import FastAPI
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from pydantic import ValidationError

from objhist_assistant.agent import Conversation

from .conversations import ConversationStore
from .errors import install_error_handlers
from .history import (
    AssistantReady,
    AssistantUnconfigured,
    ClientFactory,
    LoadedHistory,
    default_client_factory,
    load_assistant,
    load_history,
)
from .routes import router, session_reader
from .routes_boxes import router as boxes_router
from .routes_confidence import router as confidence_router
from .routes_moves import router as moves_router
from .routes_spot import router as spot_router
from .routes_videos import router as videos_router
from .session_names import SessionNames
from .settings import ServiceSettings
from .state import ServiceState
from .tracing import ask_tracer
from .videos import CommandRunner, ServedDetector, VideoJobs, run_command

MAX_REQUEST_BODY_BYTES = 16 * 1024
"""Questions are at most 2,000 characters. Uploaded videos have their own, larger limit
(routes_videos.py)."""

_log = logging.getLogger(__name__)


def create_app(
    settings: ServiceSettings | None = None,
    *,
    client_factory: ClientFactory = default_client_factory,
    conversation_clock: Callable[[], datetime] | None = None,
    clock: Callable[[], datetime] = lambda: datetime.now().astimezone(),
    video_runner: CommandRunner = run_command,
    reread_settings: Callable[[], ServiceSettings] | None = None,
) -> FastAPI:
    """Build the app. Tests pass their own settings and client factory, so they never read
    the real `.env` or find a locally saved Claude login.

    `reread_settings` is called again before each status check and question, so a Claude key
    put in `.env` (or corrected there) after startup is used without a restart. It defaults
    to reading `.env` again when the settings were read here."""
    if settings is None:
        settings = ServiceSettings()
        reread_settings = reread_settings or ServiceSettings
    history = load_history(settings, clock())
    assistant = load_assistant(settings, client_factory)

    def conversations_for(ready: AssistantReady, loaded: LoadedHistory) -> ConversationStore:
        def new_conversation(session_id: str | None) -> Conversation:
            # The history now, which a finished video may have reloaded; a conversation
            # already under way keeps the history it started with.
            current = state.history
            reader = current.reader if isinstance(current, LoadedHistory) else loaded.reader
            if session_id is not None:
                reader = session_reader(reader, session_id)
            if conversation_clock is None:
                return Conversation(ready.client, reader, model=ready.model)
            return Conversation(ready.client, reader, model=ready.model, clock=conversation_clock)

        return ConversationStore(new_conversation, tracer=ask_tracer(settings, loaded))

    conversations = None
    if isinstance(history, LoadedHistory) and isinstance(assistant, AssistantReady):
        conversations = conversations_for(assistant, history)
    session_names = SessionNames(settings.resolved_session_names_path)
    state = ServiceState(settings, history, assistant, conversations, session_names)
    assistant_lock = threading.Lock()

    claude_settings_in_use = _claude_settings(settings)

    def refresh_assistant() -> None:
        """Sets the assistant up again when it has no credentials yet or the Claude key or
        model in `.env` changed. Only those are taken from the fresh read; the history and
        everything else stay as the service started with them."""
        nonlocal claude_settings_in_use
        if reread_settings is None:
            return
        with assistant_lock:
            try:
                fresh_settings = reread_settings()
            except ValidationError as error:
                if isinstance(state.assistant, AssistantUnconfigured):
                    # The messages name the setting and the rule, never the value given.
                    problems = "; ".join(
                        f"{'.'.join(str(part) for part in problem['loc'])}: {problem['msg']}"
                        for problem in error.errors()
                    )
                    state.assistant = AssistantUnconfigured(
                        f"The .env file is not valid: {problems}"
                    )
                # A working assistant keeps working while the file is being edited.
                return
            fresh_claude_settings = _claude_settings(fresh_settings)
            if (
                isinstance(state.assistant, AssistantReady)
                and fresh_claude_settings == claude_settings_in_use
            ):
                return
            fresh = load_assistant(fresh_settings, client_factory)
            if isinstance(fresh, AssistantReady) and isinstance(state.history, LoadedHistory):
                # Conversations under way end here: they used the previous key or model.
                state.conversations = conversations_for(fresh, state.history)
            elif not isinstance(fresh, AssistantReady):
                state.conversations = None
            state.assistant = fresh
            claude_settings_in_use = fresh_claude_settings

    state.refresh_assistant = refresh_assistant
    # Histories replaced by a reload stay open until shutdown: a request that started before
    # the reload may still be reading the old one.
    retired: list[LoadedHistory] = []

    def served_detector() -> ServedDetector | None:
        current = state.history
        if not isinstance(current, LoadedHistory):
            return None
        preset = current.reader.resolved.preset
        return ServedDetector(preset.detector_version, preset.confidence_threshold)

    def reload_history() -> None:
        fresh = load_history(settings, clock())
        if not isinstance(fresh, LoadedHistory):
            _log.warning("history reload after a video failed: %s", fresh.detail)
            return
        previous = state.history
        state.history = fresh
        if isinstance(previous, LoadedHistory):
            retired.append(previous)

    state.videos = VideoJobs(
        settings,
        served_detector,
        reload_history,
        session_names,
        runner=video_runner,
        clock=clock,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        yield
        for loaded in [*retired, state.history]:
            if isinstance(loaded, LoadedHistory):
                loaded.connection.close()

    app = FastAPI(
        title="Kitchen history service",
        version="0.1.0",
        summary="The object history and the assistant, for the web page; uploaded videos "
        "become new sessions.",
        lifespan=lifespan,
        max_body_size=MAX_REQUEST_BODY_BYTES,
    )
    app.state.service = state
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=list(settings.allowed_hosts))
    install_error_handlers(app)
    app.include_router(router)
    app.include_router(confidence_router)
    app.include_router(boxes_router)
    app.include_router(spot_router)
    app.include_router(moves_router)
    app.include_router(videos_router)
    return app


def _claude_settings(settings: ServiceSettings) -> tuple[str | None, str | None]:
    """The settings the assistant is built from: the key and the model."""
    key = settings.anthropic_api_key
    return (None if key is None else key.get_secret_value(), settings.llm_model)
