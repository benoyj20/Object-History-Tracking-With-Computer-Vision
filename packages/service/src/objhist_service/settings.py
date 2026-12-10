"""Service settings, read from the environment and the repository's `.env` file.

Real environment variables win over `.env`. The `.env` file is resolved from the repository
root rather than the working directory, so the service finds it however it is started.
"""

import re
from pathlib import Path
from typing import Annotated

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[4]
"""packages/service/src/objhist_service/settings.py -> the repository root."""

VIDEO_SESSION_PREFIX = "video-"
"""Sessions made from an uploaded video (objhist_detection.video_frames names them so)."""
VIDEO_CAMERA_MOVING_SHARE = 0.4
"""`objhist_detection.video_frames.CAMERA_MOVING_SHARE`: a still limit must stay below it."""
DEFAULT_VIDEO_WEIGHTS = Path(
    "runs/detect/yolo26s-counter-random-relabeled-flipud-2026-10-28-1280-e15/weights/best.pt"
)
"""The weights of the `default` preset's detector (docs/detector-results.md)."""

DEFAULT_ALLOWED_HOSTS = ("127.0.0.1", "localhost")
"""The service only answers on the loopback interface; other Host headers are refused so a
DNS-rebinding page cannot reach it."""


class ServiceSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="OBJHIST_",
        env_file=REPO_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    data_dir: Path = Path("data")
    """`OBJHIST_DATA_DIR`; relative paths are taken from the repository root."""
    history_path: Path | None = None
    """`OBJHIST_HISTORY_PATH`; default `<data_dir>/histories/history.sqlite`."""
    sequences_dir: Path | None = None
    """`OBJHIST_SEQUENCES_DIR`; default `<data_dir>/raw/sequences`, where photos live as
    `<session_id>/<file>` (the frame ID)."""
    thumbnail_dir: Path | None = None
    """`OBJHIST_THUMBNAIL_DIR`; default `<data_dir>/interim/web-thumbnails`. Downscaled photos
    without metadata are cached here; it is under the Git-ignored data folder."""
    session_names_path: Path | None = None
    """`OBJHIST_SESSION_NAMES_PATH`; default `session-names.json` next to the history. The
    service's own file of session display names (session_names.py); the history is not
    changed when a session is renamed."""
    assistant_preset: str | None = None
    """`OBJHIST_ASSISTANT_PRESET`: the data version the page and the assistant read."""
    llm_model: str | None = None
    """`OBJHIST_LLM_MODEL`: the Claude model."""
    anthropic_api_key: Annotated[SecretStr | None, Field(validation_alias="ANTHROPIC_API_KEY")] = (
        None
    )
    """`ANTHROPIC_API_KEY`. Without it the service falls back to the SDK's credential chain
    (for example a profile saved by `ant auth login`)."""
    allowed_hosts: tuple[str, ...] = DEFAULT_ALLOWED_HOSTS
    mlflow_tracking_uri: str | None = None
    """`OBJHIST_MLFLOW_TRACKING_URI`: when set, every question is traced to this MLflow store
    (tracing.py). A relative `sqlite:///` path is taken from the repository root."""
    video_sessions_dir: Path | None = None
    """`OBJHIST_VIDEO_SESSIONS_DIR`; default `<data_dir>/raw/video-sessions`: the still
    frames of uploaded videos, one folder per `video-` session. Kept apart from the sequences
    folder so the labelling tools never put a video into a dataset split by themselves."""
    uploads_dir: Path | None = None
    """`OBJHIST_UPLOADS_DIR`; default `<data_dir>/uploads/videos`: each uploaded video as
    sent, with its job log."""
    video_weights: Path = DEFAULT_VIDEO_WEIGHTS
    """`OBJHIST_VIDEO_WEIGHTS`: the detector run on uploaded videos. It must be the served
    preset's detector, or the new session would not be shown; the job checks this."""
    video_device: str = "0"
    """`OBJHIST_VIDEO_DEVICE`: the CUDA device index for the detector, or `cpu`."""
    video_still_motion_share: float | None = None
    """`OBJHIST_VIDEO_STILL_MOTION_SHARE`: the share of the picture that may move while the
    counter still counts as still, passed to `objhist_detection.video_frames`. Unset keeps
    the frame picker's own default (2.5%)."""

    @field_validator("anthropic_api_key")
    @classmethod
    def _blank_key_is_unset(cls, value: SecretStr | None) -> SecretStr | None:
        if value is None or not value.get_secret_value().strip():
            return None
        return value

    @field_validator("video_device")
    @classmethod
    def _plain_device(cls, value: str) -> str:
        # Passed to the detector's command line as one argument; keep it to what it accepts.
        if not re.fullmatch(r"cpu|mps|\d{1,2}(,\d{1,2})*", value.strip()):
            raise ValueError("OBJHIST_VIDEO_DEVICE must be a CUDA device index, cpu or mps")
        return value.strip()

    @field_validator("video_still_motion_share")
    @classmethod
    def _still_share_in_range(cls, value: float | None) -> float | None:
        # The frame picker's own range: above 0, below its camera-moving share. The service
        # does not import the detection package, so the bound is repeated here to fail at
        # startup rather than on the first upload.
        if value is not None and not 0 < value < VIDEO_CAMERA_MOVING_SHARE:
            raise ValueError(
                "OBJHIST_VIDEO_STILL_MOTION_SHARE must be above 0 and below "
                f"{VIDEO_CAMERA_MOVING_SHARE}"
            )
        return value

    @field_validator("assistant_preset", "llm_model", "mlflow_tracking_uri")
    @classmethod
    def _blank_is_unset(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None

    def _under_data(self, path: Path | None, default: Path) -> Path:
        chosen = path if path is not None else self.resolved_data_dir / default
        return chosen if chosen.is_absolute() else REPO_ROOT / chosen

    @property
    def resolved_data_dir(self) -> Path:
        return self.data_dir if self.data_dir.is_absolute() else REPO_ROOT / self.data_dir

    @property
    def resolved_history_path(self) -> Path:
        return self._under_data(self.history_path, Path("histories/history.sqlite"))

    @property
    def resolved_sequences_dir(self) -> Path:
        return self._under_data(self.sequences_dir, Path("raw/sequences"))

    @property
    def resolved_thumbnail_dir(self) -> Path:
        return self._under_data(self.thumbnail_dir, Path("interim/web-thumbnails"))

    @property
    def resolved_session_names_path(self) -> Path:
        if self.session_names_path is None:
            return self.resolved_history_path.parent / "session-names.json"
        path = self.session_names_path
        return path if path.is_absolute() else REPO_ROOT / path

    @property
    def resolved_video_sessions_dir(self) -> Path:
        return self._under_data(self.video_sessions_dir, Path("raw/video-sessions"))

    @property
    def resolved_uploads_dir(self) -> Path:
        return self._under_data(self.uploads_dir, Path("uploads/videos"))

    @property
    def resolved_video_detections_dir(self) -> Path:
        """Where the detector writes uploaded videos' detections (one file per session)."""
        return self.resolved_data_dir / "interim" / "detections-video"

    @property
    def resolved_history_backups_dir(self) -> Path:
        """A copy of the history is saved here before each video is imported into it."""
        return self.resolved_history_path.parent / "backups"

    @property
    def resolved_video_weights(self) -> Path:
        return (
            self.video_weights
            if self.video_weights.is_absolute()
            else REPO_ROOT / self.video_weights
        )

    def photo_root(self, session_id: str) -> Path:
        """The folder a session's photos live in: video sessions have their own."""
        if session_id.startswith(VIDEO_SESSION_PREFIX):
            return self.resolved_video_sessions_dir
        return self.resolved_sequences_dir
