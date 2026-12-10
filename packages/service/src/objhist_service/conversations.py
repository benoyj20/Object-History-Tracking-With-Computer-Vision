"""Assistant conversations kept in memory, and the single slot that bounds Claude spending.

A `Conversation` keeps its turns and resends them with each question, so it lives across
requests under a random ID. Conversations are lost on restart; the page then starts a new
one and says so. Only one question runs at a time: a second one gets 503 straight away
instead of tying up a worker thread while it waits.
"""

import secrets
import sqlite3
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Protocol

import anthropic

from objhist_assistant.agent import Answer, AssistantError
from objhist_assistant.history_reader import HistoryReaderError

from .deadline import question_deadline
from .errors import ServiceError

MAX_CONVERSATIONS = 50
"""Oldest idle conversations are dropped beyond this."""
CONVERSATION_IDLE_SECONDS = 2 * 60 * 60
MAX_TURNS_PER_CONVERSATION = 20
"""Every question resends the whole conversation, so long ones get slow and costly."""
BUSY_RETRY_SECONDS = 5
UPSTREAM_BUSY_RETRY_SECONDS = 30


class Asker(Protocol):
    """What the store needs from a conversation; `Conversation` is the real one."""

    def ask(self, question: str) -> Answer: ...


ConversationFactory = Callable[[str | None], Asker]
"""Makes a conversation about one session, or about the whole history for None. Raises
ServiceError for a session it cannot answer about."""


class AskTracer(Protocol):
    """Records each question; tracing.py has the MLflow one. `traced` must not raise, and the
    asker it returns must answer exactly as `conversation` would, whatever the tracer does."""

    def traced(self, conversation: Asker, conversation_id: str, turn: int) -> Asker: ...


@dataclass
class _Entry:
    conversation: Asker
    last_used: float
    session_id: str | None
    turns: int = 0


@dataclass
class ConversationStore:
    factory: ConversationFactory
    clock: Callable[[], float] = time.monotonic
    max_conversations: int = MAX_CONVERSATIONS
    idle_seconds: float = CONVERSATION_IDLE_SECONDS
    max_turns: int = MAX_TURNS_PER_CONVERSATION
    tracer: AskTracer | None = None
    """Set when `OBJHIST_MLFLOW_TRACKING_URI` is; None traces nothing."""
    _entries: "OrderedDict[str, _Entry]" = field(default_factory=OrderedDict)
    _lock: threading.Lock = field(default_factory=threading.Lock)
    _slot: threading.Lock = field(default_factory=threading.Lock)

    def ask(
        self, question: str, conversation_id: str | None, session_id: str | None = None
    ) -> tuple[str, int, Answer]:
        """Ask in an existing conversation, or a new one when `conversation_id` is None. A
        new conversation is about `session_id` alone (the whole history for None), and an
        existing one only takes questions about the session it began with. Returns the
        conversation ID, the turn number, and the answer."""
        if not self._slot.acquire(blocking=False):
            raise ServiceError(
                "assistant-busy",
                503,
                "The assistant is busy",
                "Another question is being answered. Try again in a few seconds.",
                retry_after_seconds=BUSY_RETRY_SECONDS,
            )
        try:
            conversation_id, entry = self._entry(conversation_id, session_id)
            if entry.turns >= self.max_turns:
                raise ServiceError(
                    "conversation-full",
                    409,
                    "Conversation is full",
                    f"This conversation reached {self.max_turns} questions. Start a new one.",
                )
            asker = entry.conversation
            if self.tracer is not None:
                asker = self.tracer.traced(asker, conversation_id, entry.turns + 1)
            with question_deadline():
                answer = _ask(asker, question)
            entry.turns += 1
            entry.last_used = self.clock()
            return conversation_id, entry.turns, answer
        finally:
            self._slot.release()

    def _entry(self, conversation_id: str | None, session_id: str | None) -> tuple[str, _Entry]:
        now = self.clock()
        with self._lock:
            for key in [
                k for k, e in self._entries.items() if now - e.last_used > self.idle_seconds
            ]:
                del self._entries[key]
            if conversation_id is not None:
                entry = self._entries.get(conversation_id)
                if entry is None:
                    raise ServiceError(
                        "conversation-not-found",
                        404,
                        "Conversation not found",
                        "That conversation has ended (the service restarted or it was idle "
                        "too long). A new conversation will start with your next question.",
                    )
                if entry.session_id != session_id:
                    raise ServiceError(
                        "invalid-request",
                        409,
                        "Another session",
                        "This conversation is about another session. Start a new "
                        "conversation to ask about this one.",
                    )
                self._entries.move_to_end(conversation_id)
                return conversation_id, entry
            while len(self._entries) >= self.max_conversations:
                self._entries.popitem(last=False)
            new_id = secrets.token_hex(16)
            entry = _Entry(self.factory(session_id), now, session_id)
            self._entries[new_id] = entry
            return new_id, entry


def _ask(conversation: Asker, question: str) -> Answer:
    try:
        return conversation.ask(question)
    except ValueError as error:
        raise ServiceError("invalid-request", 422, "Invalid question", str(error)) from error
    except AssistantError as error:
        raise upstream_error(error) from error
    except (HistoryReaderError, sqlite3.Error) as error:
        raise ServiceError(
            "history-unavailable",
            503,
            "History unavailable",
            "The history could not be read while answering. Restart the service.",
        ) from error


def upstream_error(error: AssistantError) -> ServiceError:
    """Map a failed Claude call on its cause, not its message."""
    cause = error.__cause__
    detail = str(error)
    if isinstance(cause, anthropic.APITimeoutError):
        return ServiceError("assistant-timeout", 504, "The assistant timed out", detail)
    if isinstance(cause, anthropic.RateLimitError) or (
        isinstance(cause, anthropic.APIStatusError) and cause.status_code in (503, 529)
    ):
        return ServiceError(
            "assistant-busy",
            503,
            "Claude is busy",
            detail,
            retry_after_seconds=UPSTREAM_BUSY_RETRY_SECONDS,
        )
    return ServiceError("assistant-upstream", 502, "The assistant could not answer", detail)
