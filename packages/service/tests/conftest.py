"""Fixtures for the service tests: the synthetic demo history (drawn photos with made-up EXIF,
nothing real) and a scripted Claude API, so no request leaves the machine.

pytest runs in importlib mode, so test modules get everything through fixtures.
"""

import json
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

import anthropic
import httpx2
import pytest
from fastapi.testclient import TestClient

from objhist_assistant.agent import DEFAULT_MODEL
from objhist_service.demo import DemoHistory, build_demo
from objhist_service.main import create_app
from objhist_service.settings import ServiceSettings
from objhist_service.videos import CommandRunner, run_command

ASKED_AT = datetime(2026, 12, 1, 20, 0, tzinfo=timezone(timedelta(hours=-5)))
BASE_URL = "http://127.0.0.1"


@pytest.fixture(scope="session")
def demo_template(tmp_path_factory: pytest.TempPathFactory) -> DemoHistory:
    """Built once; tests that change files get their own copy through `demo`."""
    return build_demo(tmp_path_factory.mktemp("demo"))


@pytest.fixture
def demo(demo_template: DemoHistory) -> DemoHistory:
    return demo_template


def make_settings(demo: DemoHistory, tmp_path: Path, **changes: object) -> ServiceSettings:
    values: dict[str, object] = {
        "data_dir": tmp_path / "data",
        "history_path": demo.history_path,
        "sequences_dir": demo.sequences_dir,
        "thumbnail_dir": tmp_path / "thumbnails",
        # Per test: the demo history's folder is shared by every test.
        "session_names_path": tmp_path / "session-names.json",
        "assistant_preset": str(demo.preset_path),
        "llm_model": DEFAULT_MODEL,
        "ANTHROPIC_API_KEY": None,
    }
    values.update(changes)
    # model_validate skips the settings sources, so neither the developer's environment nor
    # their real .env reaches a test.
    return ServiceSettings.model_validate(values)


Reply = dict[str, object] | Callable[[httpx2.Request], httpx2.Response]


@dataclass
class FakeApi:
    """Scripted Messages API: each request takes the next reply in order."""

    replies: list[Reply] = field(default_factory=list)
    requests: list[dict[str, object]] = field(default_factory=list)

    def handle(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(json.loads(request.content))
        if not self.replies:
            raise AssertionError("the service sent more requests than were scripted")
        reply = self.replies.pop(0)
        return reply(request) if callable(reply) else httpx2.Response(200, json=reply)

    def client(self, _settings: ServiceSettings) -> anthropic.Anthropic:
        return anthropic.Anthropic(
            api_key="test-key",
            max_retries=0,
            http_client=anthropic.DefaultHttpxClient(transport=httpx2.MockTransport(self.handle)),
        )


@pytest.fixture
def api() -> FakeApi:
    return FakeApi()


@dataclass
class Service:
    """Builds a test client for given settings; the default is the demo, configured."""

    demo: DemoHistory
    tmp_path: Path
    api: FakeApi

    def client(
        self,
        *,
        configured: bool = True,
        video_runner: CommandRunner = run_command,
        reread_settings: Callable[[], ServiceSettings] | None = None,
        **setting_changes: object,
    ) -> TestClient:
        settings = make_settings(self.demo, self.tmp_path, **setting_changes)

        def unconfigured(settings: ServiceSettings) -> anthropic.Anthropic:
            """No credentials until settings read again carry a key."""
            from objhist_assistant.agent import AssistantError

            if settings.anthropic_api_key is None:
                raise AssistantError("no Claude API credentials found")
            return self.api.client(settings)

        app = create_app(
            settings,
            client_factory=self.api.client if configured else unconfigured,
            conversation_clock=lambda: ASKED_AT,
            video_runner=video_runner,
            reread_settings=reread_settings,
        )
        return TestClient(app, base_url=BASE_URL)

    def settings(self, **setting_changes: object) -> ServiceSettings:
        return make_settings(self.demo, self.tmp_path, **setting_changes)


@pytest.fixture
def service(demo: DemoHistory, tmp_path: Path, api: FakeApi) -> Service:
    return Service(demo, tmp_path, api)


@pytest.fixture
def client(service: Service) -> Iterator[TestClient]:
    with service.client() as test_client:
        yield test_client


def message(*content: dict[str, object], stop_reason: str = "end_turn") -> dict[str, object]:
    return {
        "id": "msg_test",
        "type": "message",
        "role": "assistant",
        "model": DEFAULT_MODEL,
        "content": list(content),
        "stop_reason": stop_reason,
        "stop_sequence": None,
        "usage": {"input_tokens": 10, "output_tokens": 5},
    }


@pytest.fixture
def scripted() -> type["Scripted"]:
    return Scripted


class Scripted:
    """Builders for scripted replies, reached through the `scripted` fixture."""

    message = staticmethod(message)

    @staticmethod
    def text(value: str) -> dict[str, object]:
        return {"type": "text", "text": value}

    @staticmethod
    def tool_use(tool_id: str, name: str, arguments: dict[str, object]) -> dict[str, object]:
        return {"type": "tool_use", "id": tool_id, "name": name, "input": arguments}

    @staticmethod
    def error(status: int, error_type: str) -> Callable[[httpx2.Request], httpx2.Response]:
        body = {"type": "error", "error": {"type": error_type, "message": "scripted"}}
        return lambda _: httpx2.Response(status, json=body, headers={"request-id": "req_test"})
