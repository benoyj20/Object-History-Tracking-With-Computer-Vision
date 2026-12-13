"""Every error the service returns is an RFC 9457 problem (`application/problem+json`), so the
web page can tell an unconfigured assistant from a busy one or an unreachable history."""

from typing import Literal

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict
from starlette.exceptions import HTTPException as StarletteHTTPException

PROBLEM_MEDIA_TYPE = "application/problem+json"

ProblemType = Literal[
    "invalid-request",
    "not-found",
    "history-unavailable",
    "history-inconsistent",
    "assistant-unconfigured",
    "assistant-busy",
    "assistant-timeout",
    "assistant-upstream",
    "conversation-not-found",
    "conversation-full",
    "photo-unavailable",
    "video-invalid",
    "video-busy",
    "video-not-found",
    "session-names-unavailable",
    "http-error",
]


class InvalidField(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    location: str
    message: str


class Problem(BaseModel):
    """`type` is a short slug rather than a URI: the service has no public documentation site,
    and the web page switches on it."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    type: ProblemType
    title: str
    status: int
    detail: str
    retry_after_seconds: int | None = None
    invalid_fields: list[InvalidField] | None = None


class ServiceError(Exception):
    """An expected failure with a problem to return."""

    def __init__(
        self,
        problem_type: ProblemType,
        status: int,
        title: str,
        detail: str,
        *,
        retry_after_seconds: int | None = None,
    ) -> None:
        super().__init__(detail)
        self.problem = Problem(
            type=problem_type,
            title=title,
            status=status,
            detail=detail,
            retry_after_seconds=retry_after_seconds,
        )


def problem_response(problem: Problem) -> JSONResponse:
    headers = {}
    if problem.retry_after_seconds is not None:
        headers["Retry-After"] = str(problem.retry_after_seconds)
    return JSONResponse(
        problem.model_dump(exclude_none=True),
        status_code=problem.status,
        media_type=PROBLEM_MEDIA_TYPE,
        headers=headers,
    )


PROBLEM_RESPONSES: dict[int | str, dict[str, object]] = {
    "4XX": {"model": Problem, "content": {PROBLEM_MEDIA_TYPE: {}}},
    "5XX": {"model": Problem, "content": {PROBLEM_MEDIA_TYPE: {}}},
}
"""Declared on every route so the OpenAPI document shows the error shape."""


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ServiceError)
    async def _service_error(_request: Request, error: ServiceError) -> JSONResponse:
        return problem_response(error.problem)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_request: Request, error: RequestValidationError) -> JSONResponse:
        # Only locations and messages: the raw input and pydantic's context are not echoed.
        fields = [
            InvalidField(
                location=".".join(str(part) for part in item.get("loc", ())),
                message=str(item.get("msg", "invalid value")),
            )
            for item in error.errors()
        ]
        return problem_response(
            Problem(
                type="invalid-request",
                title="Invalid request",
                status=422,
                detail="; ".join(f"{f.location}: {f.message}" for f in fields) or "invalid",
                invalid_fields=fields,
            )
        )

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(_request: Request, error: StarletteHTTPException) -> JSONResponse:
        not_found = error.status_code == 404
        return problem_response(
            Problem(
                type="not-found" if not_found else "http-error",
                title="Not found" if not_found else "Request failed",
                status=error.status_code,
                detail=str(error.detail),
            )
        )
