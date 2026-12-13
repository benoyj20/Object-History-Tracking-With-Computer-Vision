"""What the service loaded at startup, shared by every request."""

from collections.abc import Callable
from dataclasses import dataclass

from .conversations import ConversationStore
from .history import AssistantReady, AssistantUnconfigured, HistoryUnavailable, LoadedHistory
from .session_names import SessionNames
from .settings import ServiceSettings
from .videos import VideoJobs


@dataclass
class ServiceState:
    settings: ServiceSettings
    history: LoadedHistory | HistoryUnavailable
    assistant: AssistantReady | AssistantUnconfigured
    conversations: ConversationStore | None
    session_names: SessionNames
    """Display names for sessions, in the service's own file next to the history."""
    videos: VideoJobs | None = None
    """Uploaded videos being turned into sessions; None until the app is built."""
    retry_assistant: Callable[[], None] = lambda: None
    """Sets up the assistant if credentials have appeared since startup; does nothing once it
    is set up."""
