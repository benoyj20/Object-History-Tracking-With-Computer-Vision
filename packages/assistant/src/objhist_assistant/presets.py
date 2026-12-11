"""Data-version presets: which tracker runs in the history the assistant answers from.

The history holds many runs per session (other tracker versions, detectors, thresholds, and
reruns). A preset names one tracker version and one detector version, optionally a confidence
threshold, and how to choose among matching runs. Presets are TOML files: the packaged ones live
in `presets/` (`default.toml` is used unless told otherwise), and any other file can be given by
path. `OBJHIST_ASSISTANT_PRESET` selects one by name or path, so the data version changes
without a code change.

A preset is resolved against the history once, at startup, to one tracker run per session.
Resolution fails if nothing matches, so the assistant never answers from an empty selection,
and the resolved runs are recorded with every answer so it can be traced to its data.
"""

import os
import re
import sqlite3
import tomllib
from dataclasses import dataclass
from importlib import resources
from importlib.resources.abc import Traversable
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

PRESET_ENV_VAR = "OBJHIST_ASSISTANT_PRESET"
DEFAULT_PRESET_NAME = "default"
PRESET_NAME_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]*$")
"""Packaged preset names; anything else is treated as a path, never joined onto the package."""

CONFIDENCE_MATCH_TOLERANCE = 1e-9
"""Stored thresholds are REAL; a preset's threshold matches a run's within this tolerance."""


class PresetError(ValueError):
    """A preset cannot be loaded, or matches nothing in the history."""


class Preset(BaseModel):
    """One data version. Only counting tracker runs are supported, because the assistant's
    tools read their class-level events: `class-count-v1` (counts) or `class-count-v2` (counts
    and moves, ADR 0012)."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: Annotated[str, Field(min_length=1)]
    description: str = ""
    tracker_version: Literal["class-count-v1", "class-count-v2"]
    detector_version: Annotated[str, Field(min_length=1)]
    confidence_threshold: Annotated[float | None, Field(ge=0, le=1, allow_inf_nan=False)] = None
    """Only runs made at this threshold; None accepts any."""
    run_choice: Literal["latest"] = "latest"
    """How to choose when a session has several matching runs: `latest` takes the newest."""


@dataclass(frozen=True)
class SessionRun:
    session_id: str
    tracker_run_id: int
    confidence_threshold: float
    created_at: str


@dataclass(frozen=True)
class ResolvedPreset:
    """A preset bound to concrete tracker runs: at most one per session."""

    preset: Preset
    runs: tuple[SessionRun, ...]
    """One per covered session, ordered by session ID."""
    sessions_without_run: tuple[str, ...]
    """Sessions in the history that no matching run covers; the assistant cannot answer
    about them."""

    @property
    def tracker_run_ids(self) -> tuple[int, ...]:
        return tuple(run.tracker_run_id for run in self.runs)

    def as_record(self) -> dict[str, object]:
        """Provenance to record with every answer."""
        return {
            "preset": self.preset.name,
            "tracker_version": self.preset.tracker_version,
            "detector_version": self.preset.detector_version,
            "tracker_run_ids": list(self.tracker_run_ids),
            "sessions_without_run": list(self.sessions_without_run),
        }


def available_presets() -> list[str]:
    """Names of the packaged presets."""
    return sorted(
        entry.name.removesuffix(".toml")
        for entry in _preset_directory().iterdir()
        if entry.name.endswith(".toml")
    )


def load_preset(selection: str | None = None) -> Preset:
    """Load the preset named or located by `selection`, else by `OBJHIST_ASSISTANT_PRESET`,
    else the packaged `default`. A selection that is a packaged name is read from the package;
    anything else is read as a file path."""
    selection = selection or os.environ.get(PRESET_ENV_VAR) or DEFAULT_PRESET_NAME
    if PRESET_NAME_PATTERN.match(selection):
        source = f"packaged preset {selection!r}"
        resource = _preset_directory().joinpath(f"{selection}.toml")
        if not resource.is_file():
            raise PresetError(
                f"no packaged preset named {selection!r}; available: "
                f"{', '.join(available_presets())}, or give a path to a .toml file"
            )
        text = resource.read_text(encoding="utf-8")
    else:
        path = Path(selection)
        source = f"preset file {path}"
        try:
            text = path.read_text(encoding="utf-8")
        except OSError as error:
            raise PresetError(f"cannot read {source}: {error}") from error
    try:
        return Preset.model_validate(tomllib.loads(text))
    except tomllib.TOMLDecodeError as error:
        raise PresetError(f"{source} is not valid TOML: {error}") from error
    except ValidationError as error:
        raise PresetError(f"{source} is not a valid preset: {error}") from error


def resolve_preset(connection: sqlite3.Connection, preset: Preset) -> ResolvedPreset:
    """Bind `preset` to one tracker run per session in the history at `connection`."""
    rows = connection.execute(
        "SELECT session_id, tracker_run_id, confidence_threshold, created_at FROM tracker_runs "
        "WHERE tracker_version = ? AND detector_version = ? "
        "ORDER BY session_id, created_at DESC, tracker_run_id DESC",
        (preset.tracker_version, preset.detector_version),
    ).fetchall()
    chosen: dict[str, SessionRun] = {}
    for session_id, tracker_run_id, confidence_threshold, created_at in rows:
        if session_id in chosen or not _threshold_matches(preset, confidence_threshold):
            continue
        # Rows are newest first within a session, so the first match is the `latest` run.
        chosen[session_id] = SessionRun(
            session_id, tracker_run_id, confidence_threshold, created_at
        )
    if not chosen:
        threshold = (
            "" if preset.confidence_threshold is None else f" at {preset.confidence_threshold}"
        )
        raise PresetError(
            f"preset {preset.name!r} matches no tracker runs: none of version "
            f"{preset.tracker_version} from detector {preset.detector_version}{threshold}; "
            "run python -m objhist_tracking.count_session first or choose another preset"
        )
    all_sessions = [row[0] for row in connection.execute("SELECT session_id FROM sessions")]
    return ResolvedPreset(
        preset=preset,
        runs=tuple(chosen[session_id] for session_id in sorted(chosen)),
        sessions_without_run=tuple(sorted(s for s in all_sessions if s not in chosen)),
    )


def _threshold_matches(preset: Preset, confidence_threshold: float) -> bool:
    if preset.confidence_threshold is None:
        return True
    return abs(confidence_threshold - preset.confidence_threshold) <= CONFIDENCE_MATCH_TOLERANCE


def _preset_directory() -> Traversable:
    return resources.files("objhist_assistant").joinpath("presets")
