"""An overall time limit for one question, across every Claude request it makes.

The SDK's timeout applies per request, and a question can make up to 9 requests (8 tool
rounds and the answer), each retried once. The web relay gives up after a fixed time; without
an overall limit the service would keep working on a question nobody waits for, hold the
single question slot, and then add the unseen answer to the conversation. Inside
`question_deadline`, each request's timeouts are cut to the time left, and a request after the
deadline fails at once as a timeout. The assistant then drops the unfinished turn, and the
service reports 504.
"""

import time
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar

import httpx2

QUESTION_DEADLINE_SECONDS = 200.0
"""Below the web relay's 240 s (`ASK_TIMEOUT_MS` in apps/web/lib/service-client.ts), so the
service answers 504 before the relay gives up."""

_deadline: ContextVar[float | None] = ContextVar("question_deadline", default=None)


@contextmanager
def question_deadline(seconds: float = QUESTION_DEADLINE_SECONDS) -> Iterator[None]:
    token = _deadline.set(time.monotonic() + seconds)
    try:
        yield
    finally:
        _deadline.reset(token)


class DeadlineTransport(httpx2.BaseTransport):
    """Wraps the SDK's transport and applies the current question's deadline, if any."""

    def __init__(self, inner: httpx2.BaseTransport) -> None:
        self._inner = inner

    def handle_request(self, request: httpx2.Request) -> httpx2.Response:
        deadline = _deadline.get()
        if deadline is not None:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise httpx2.ReadTimeout("the question's time limit passed", request=request)
            timeouts = request.extensions.get("timeout", {})
            request.extensions["timeout"] = {
                phase: remaining if timeouts.get(phase) is None else min(timeouts[phase], remaining)
                for phase in ("connect", "read", "write", "pool")
            }
        return self._inner.handle_request(request)

    def close(self) -> None:
        self._inner.close()
