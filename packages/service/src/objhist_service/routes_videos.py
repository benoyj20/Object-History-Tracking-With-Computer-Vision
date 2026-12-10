"""Uploading a phone video to become a session (videos.py runs the pipeline).

The body is the video itself, not a multipart form, so a 4 GiB upload streams straight to
disk without a form parser or a second copy in memory.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Request
from pydantic import AwareDatetime
from starlette.requests import ClientDisconnect

from .errors import PROBLEM_RESPONSES, ServiceError
from .history import LoadedHistory
from .schemas import MAX_SESSION_NAME_INPUT_CHARACTERS, VideoJobOut
from .session_names import clean_session_name
from .state import ServiceState
from .videos import (
    JOB_ID_PATTERN,
    MAX_VIDEO_BYTES,
    VIDEO_MEDIA_TYPES,
    VideoBusyError,
    VideoJob,
    VideoJobs,
)

MAX_FILENAME_CHARACTERS = 200
BUSY_RETRY_SECONDS = 30

router = APIRouter(responses=PROBLEM_RESPONSES, tags=["videos"], max_body_size=MAX_VIDEO_BYTES)


def _jobs(request: Request) -> VideoJobs:
    state: ServiceState = request.app.state.service
    if state.videos is None:
        raise ServiceError(
            "history-unavailable", 503, "Videos unavailable", "The service is still starting."
        )
    return state.videos


Jobs = Annotated[VideoJobs, Depends(_jobs)]


def job_out(job: VideoJob) -> VideoJobOut:
    return VideoJobOut(
        job_id=job.job_id,
        filename=job.filename,
        stage=job.stage,
        created_at=job.created_at,
        finished_at=job.finished_at,
        uploaded_bytes=job.uploaded_bytes,
        seconds_read=job.seconds_read,
        video_seconds=job.video_seconds,
        session_id=job.session_id,
        frame_count=job.frame_count,
        started_at=job.started_at,
        start_time_source=job.start_time_source,
        error=job.error,
        failed_stage=job.failed_stage,
        failure_reason=job.failure_reason,
        name=job.name,
        name_error=job.name_error,
    )


@router.post("/videos", status_code=202)
async def upload_video(
    request: Request,
    jobs: Jobs,
    filename: Annotated[
        str,
        Query(
            min_length=1,
            max_length=MAX_FILENAME_CHARACTERS,
            description="The file's name on the phone, shown on the page; never used as a path.",
        ),
    ],
    started_at: Annotated[
        AwareDatetime | None,
        Query(
            description="When recording started. Send it only after a job failed with "
            "`failure_reason` `start_time_missing`; otherwise the video's own time is used."
        ),
    ] = None,
    name: Annotated[
        str | None,
        Query(
            max_length=MAX_SESSION_NAME_INPUT_CHARACTERS,
            description="A display name for the new session (trimmed, at most 60 characters).",
        ),
    ] = None,
) -> VideoJobOut:
    """Save the video, then turn it into a session in the background; poll
    `GET /videos/{job_id}` for progress."""
    state: ServiceState = request.app.state.service
    if not isinstance(state.history, LoadedHistory):
        raise ServiceError("history-unavailable", 503, "History unavailable", state.history.detail)
    try:
        session_name = clean_session_name(name) if name is not None else None
    except ValueError as error:
        raise ServiceError("invalid-request", 422, "Invalid session name", str(error)) from error
    media_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
    extension = VIDEO_MEDIA_TYPES.get(media_type)
    if extension is None:
        raise ServiceError(
            "video-invalid", 415, "Not a video", "Send an MP4 or MOV video from the phone."
        )
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > MAX_VIDEO_BYTES:
        raise _too_large()
    try:
        job = jobs.reserve(filename, session_name)
    except VideoBusyError as error:
        raise ServiceError(
            "video-busy",
            409,
            "Another video is being processed",
            "Wait for the video being processed to finish, then upload this one.",
            retry_after_seconds=BUSY_RETRY_SECONDS,
        ) from error

    video = jobs.job_dir(job.job_id) / f"video{extension}"
    size_bytes = 0
    try:
        video.parent.mkdir(parents=True)
        # Chunks are small and the disk is local, so writing them here does not hold up the
        # event loop noticeably; the slow work runs on the job's own thread.
        with video.open("wb") as file:
            async for chunk in request.stream():
                size_bytes += len(chunk)
                if size_bytes > MAX_VIDEO_BYTES:
                    raise _too_large()
                file.write(chunk)
                jobs.uploaded(job.job_id, size_bytes)
    except ClientDisconnect:
        jobs.upload_failed(job.job_id, "The upload stopped before the whole video arrived.")
        raise ServiceError(
            "video-invalid", 400, "Upload incomplete", "The upload was interrupted; try again."
        ) from None
    except BaseException:
        jobs.upload_failed(job.job_id, "The upload failed.")
        raise
    if size_bytes == 0:
        jobs.upload_failed(job.job_id, "The upload was empty.")
        raise ServiceError("video-invalid", 422, "Empty upload", "The video file was empty.")
    jobs.start(job.job_id, video, started_at)
    current = jobs.get(job.job_id)
    return job_out(current if current is not None else job)


@router.get("/videos/{job_id}")
def video_job(
    jobs: Jobs,
    job_id: Annotated[str, Path(pattern=JOB_ID_PATTERN)],
) -> VideoJobOut:
    job = jobs.get(job_id)
    if job is None:
        raise ServiceError(
            "video-not-found",
            404,
            "Video job not found",
            "No such upload; the service forgets uploads when it restarts.",
        )
    return job_out(job)


def _too_large() -> ServiceError:
    return ServiceError(
        "video-invalid",
        413,
        "Video too large",
        f"Videos can be at most {MAX_VIDEO_BYTES // 1024**3} GiB; record a shorter one.",
    )
