"""`GET /sessions/{session_id}/change-confidence`: how likely each recorded change is to be
real, as estimated by `objhist_tracking.count_probability` (ADR 0009).

Read-only, like every other route: the model reads the session's per-photo detected counts
and its recorded changes and returns estimates; it never changes the history or the tracker's
events. The response models live here rather than in `schemas.py` so the feature stays in one
place; they are part of the same contract with the web app (`apps/web/lib/change-confidence.ts`)
and are covered by the recorded fixtures.
"""

import csv
import logging
from pathlib import Path
from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from objhist_assistant.history_reader import CountChange, HistoryReader
from objhist_tracking.count_probability import (
    ChangeToScore,
    CountProbabilityError,
    GapPrior,
    ProbabilitySettings,
    SessionProbabilities,
    score_changes,
)

from .errors import PROBLEM_RESPONSES, ServiceError
from .routes import ALL_EVENTS, History, SessionId, State
from .schemas import PhotoRef, photo_ref
from .settings import VIDEO_SESSION_PREFIX, ServiceSettings

PROBABILITY_DECIMALS = 4
"""Estimates are rounded so recorded fixtures do not depend on the last bits of floating-point
arithmetic on one machine; four places is far finer than the model's accuracy."""

RateSource = Literal["session", "default"]

MOTION_FILENAME = "motion.csv"
MOTION_COLUMNS = ["filename", "after_motion"]
"""Written beside a video session's frames by `objhist_detection.video_frames`: whether the
picture moved between the previous kept frame and each frame."""

_log = logging.getLogger(__name__)

router = APIRouter(responses=PROBLEM_RESPONSES)


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class GapProbabilityOut(_Model):
    after: PhotoRef
    by: PhotoRef
    """The next photo after `after`: one gap between consecutive photos."""
    probability: float = Field(ge=0, le=1)
    """Estimated probability that the true count moved in the change's direction in this gap.
    Not conditioned on the change being real; the gaps need not add up to
    `probability_real`."""


class ChangeConfidenceOut(_Model):
    session_id: str
    class_name: str
    change: Literal["added", "removed"]
    count_before: int
    count_after: int
    happened_after: PhotoRef
    """The last photo with the old count, as in `/events`."""
    happened_by: PhotoRef
    """The first photo of the run that confirmed the new count, as in `/events`."""
    probability_real: float = Field(ge=0, le=1)
    """Estimated probability that the true count was `count_before` at `happened_after` and
    `count_after` at the end of the confirming run, rather than the detector missing or
    doubling an item. A model estimate, not a measurement."""
    gaps: list[GapProbabilityOut]
    """Photo gaps from one before the interval to the end of the confirming run, in order."""


class DetectorErrorRatesOut(_Model):
    miss_rate: float
    """Per photo, the chance a correctly counted class starts being counted one short."""
    double_rate: float
    """Per photo, the chance a correctly counted class starts being counted one too many."""
    miss_rate_source: RateSource
    """`session`: estimated from this session's one-photo dips; `default`: too few photos, so
    the model's default."""
    double_rate_source: RateSource
    single_photo_misses: int
    miss_opportunities: int
    single_photo_doubles: int
    double_opportunities: int


class ChangeConfidenceModelOut(_Model):
    version: str
    gap_prior: GapPrior
    """`time`: a gap's chance of a true change grows with its length, at
    `change_rate_per_hour`. `motion`: a session cut from a video, where a gap in which the
    picture moved gets the model's upper bound and a still gap its lower bound."""
    change_rate_per_hour: float
    """Prior rate of true count changes per class, used when `gap_prior` is `time`."""
    miss_persistence: float
    double_persistence: float
    change_confirmation_frames: int


class SessionChangeConfidence(_Model):
    session_id: str
    model: ChangeConfidenceModelOut
    rates: DetectorErrorRatesOut
    changes: list[ChangeConfidenceOut]
    """Every added or removed change of the session, in the order `/events` gives them;
    counts present from the first photo are not changes and are left out."""


@router.get("/sessions/{session_id}/change-confidence", tags=["history"])
def session_change_confidence(
    session_id: SessionId, history: History, state: State
) -> SessionChangeConfidence:
    """Estimated probability that each added or removed change of a session is real, from a
    hidden Markov model of the true counts and the detector's misses and doubles (ADR 0009).
    Estimates only; the recorded history and its events are unchanged."""
    reader = history.reader
    photos = reader.photos(session_id)
    if not photos:
        raise ServiceError(
            "not-found", 404, "Session not found", f"No session {session_id} in this history."
        )
    changes, result = session_probabilities(
        reader, session_id, motion=video_motion(state.settings, session_id)
    )
    return SessionChangeConfidence(
        session_id=session_id,
        model=ChangeConfidenceModelOut(
            version=result.version,
            gap_prior=result.gap_prior,
            change_rate_per_hour=result.settings.change_rate_per_hour,
            miss_persistence=result.settings.miss_persistence,
            double_persistence=result.settings.double_persistence,
            change_confirmation_frames=result.settings.change_confirmation_frames,
        ),
        rates=DetectorErrorRatesOut(
            miss_rate=_rounded(result.rates.miss_rate),
            double_rate=_rounded(result.rates.double_rate),
            miss_rate_source=result.rates.miss_rate_source,
            double_rate_source=result.rates.double_rate_source,
            single_photo_misses=result.rates.single_photo_misses,
            miss_opportunities=result.rates.miss_opportunities,
            single_photo_doubles=result.rates.single_photo_doubles,
            double_opportunities=result.rates.double_opportunities,
        ),
        changes=[
            ChangeConfidenceOut(
                session_id=change.session_id,
                class_name=change.class_name,
                change="added" if scored.change.rose else "removed",
                count_before=change.count_before,
                count_after=change.count_after,
                happened_after=photo_ref(photos[scored.change.before_index]),
                happened_by=photo_ref(change.happened_by),
                probability_real=_rounded(scored.probability_real),
                gaps=[
                    GapProbabilityOut(
                        after=photo_ref(photos[gap.after_index]),
                        by=photo_ref(photos[gap.by_index]),
                        probability=_rounded(gap.probability),
                    )
                    for gap in scored.gaps
                ],
            )
            for change, scored in zip(changes, result.changes, strict=True)
        ],
    )


def video_motion(settings: ServiceSettings, session_id: str) -> dict[str, bool] | None:
    """For a session cut from a video, whether the picture moved just before each frame
    (by file name), from the frames' `motion.csv`; None for photo sessions or without the
    file, and gaps are then judged by time."""
    if not session_id.startswith(VIDEO_SESSION_PREFIX):
        return None
    return _read_motion(settings.photo_root(session_id) / session_id / MOTION_FILENAME)


def _read_motion(path: Path) -> dict[str, bool] | None:
    try:
        with path.open(encoding="utf-8", newline="") as file:
            rows = list(csv.reader(file))
    except FileNotFoundError:
        return None
    except (OSError, UnicodeDecodeError) as error:
        _log.warning("cannot read %s: %s", path, error)
        return None
    if (
        not rows
        or rows[0] != MOTION_COLUMNS
        or any(len(row) != 2 or row[1] not in ("0", "1") for row in rows[1:])
    ):
        _log.warning("%s is not a motion file", path)
        return None
    return {name: flag == "1" for name, flag in rows[1:]}


def session_probabilities(
    reader: HistoryReader,
    session_id: str,
    settings: ProbabilitySettings | None = None,
    motion: dict[str, bool] | None = None,
) -> tuple[list[CountChange], SessionProbabilities]:
    """The session's added and removed changes, in `/events` order, and the model's scores
    for them. Raises ServiceError when the counts and changes disagree."""
    detected = reader.detected_counts(session_id)
    names = [found.photo.frame_id.partition("/")[2] for found in detected]
    motion_gaps = None
    if motion is not None:
        if all(name in motion for name in names[1:]):
            motion_gaps = [motion[name] for name in names[1:]]
        else:
            _log.warning("the motion file of %s does not cover every photo", session_id)
    position = {found.photo.frame_id: index for index, found in enumerate(detected)}
    classes = sorted({name for found in detected for name in found.counts})
    counts = {name: [found.counts.get(name, 0) for found in detected] for name in classes}
    changes = [
        change
        for change in reader.class_events(session_id=session_id, limit=ALL_EVENTS).events
        if change.change != "present_at_first_photo" and change.happened_after is not None
    ]
    try:
        to_score = [
            ChangeToScore(
                class_name=change.class_name,
                count_before=change.count_before,
                count_after=change.count_after,
                before_index=position[change.happened_after.frame_id],
                by_index=position[change.happened_by.frame_id],
            )
            for change in changes
            if change.happened_after is not None
        ]
        result = score_changes(
            [found.photo.captured_at for found in detected],
            counts,
            to_score,
            settings,
            motion_gaps=motion_gaps,
        )
    except (KeyError, CountProbabilityError) as error:
        # The reader checked that events name this session's photos, so this means the
        # detected counts are not the ones the changes were recorded from.
        raise ServiceError(
            "history-unavailable",
            503,
            "Change confidence unavailable",
            f"The session's detected counts do not match its recorded changes: {error}",
        ) from error
    return changes, result


def _rounded(probability: float) -> float:
    return round(probability, PROBABILITY_DECIMALS)
