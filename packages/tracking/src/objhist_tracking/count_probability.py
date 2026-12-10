"""How likely each confirmed count change is to be real: a model estimate, not a measurement.

The counting tracker (`class_counter`, ADR 0007) records a change once a new per-class count
holds in 2 photos in a row. That rule cannot say how sure it is: a cup taken away and never
seen again looks the same to it as a fork the detector missed in 2 photos. This module scores
each recorded change with a probability that the true count really changed, from the same
per-photo detected counts the tracker read. It is pure: it reads nothing, writes nothing, and
leaves the tracker, its events, and the stored history unchanged.

Model, per class (one hidden Markov model; ADR 0009):

- Hidden state per photo: the true count `n` (0 to one more than the largest count involved)
  and the detector's error `o`, which is -1 (one item missed), 0 (counted right) or +1 (one
  item doubled, or a false box). The detected count is `n + o`; any other detected count has
  the small `outlier_probability`, so a count off by two never makes a path impossible.
- The true count changes between consecutive photos with a probability that grows with the
  time between them (a Poisson process at `change_rate_per_hour` per class, bounded below and
  above), split between larger and smaller counts, one item at a time being most likely.
  For a session cut from a video (ADR 0010), time says little: things change within seconds
  while someone handles them, and not at all while the picture is still. The caller can then
  say which gaps had motion (`motion_gaps`): a gap with motion gets the upper bound, a still
  gap the lower bound, and the result's version is `count-prob-v1-motion`.
- Detector errors form their own Markov chain: from "counted right" a miss starts with
  `miss_rate` and a double with `double_rate` per photo; an error carries on to the next photo
  with `miss_persistence` / `double_persistence`. This is the main change from a textbook HMM
  with independent per-photo errors. Misses are not independent in practice: a hand, a cloth or
  the framing hides an item for several photos (ADR 0007 notes misses of 2 to 4 photos in the
  second-kitchen sessions), and independent errors would call every 2-photo dip a real
  removal and return.
- Error rates come from the session itself when it has enough evidence: the share of photos
  where one class's count dips (or rises) by one for exactly one photo between two photos that
  agree. Such a blip is almost always a detector error, so in this model it happens with
  probability `miss_rate * (1 - miss_persistence)`, which gives `miss_rate`. Classes are pooled
  (one class alone has too few photos), and estimates are kept within named floors and caps.
  With too few photos the named defaults are used; the result records which.
- Persistence is not estimated: a longer dip that returns could be an error or a real change,
  which is exactly what is being scored, so estimating persistence from such dips would assume
  the answer. It is a named default.

For a change from `count_before` (last seen at photo `a`) to `count_after` (confirmed from
photo `b` for `change_confirmation_frames` photos, ending at photo `e`), `probability_real` is
the posterior probability, by forward-backward over the whole session, that the true count was
`count_before` at photo `a` and `count_after` at photo `e`: the count really changed between
them and was still changed at the end of the confirming run. Per-gap probabilities give the
posterior probability that the true count moved in the change's direction across each photo
gap of a window (the interval, one gap before it, and the confirming run). They are not
conditioned on the change being real and need not add up to `probability_real`, because the
true count can move more than once.

Assumptions and limits: errors are at most one item per photo per class (larger ones fall to
the outlier term); a miss of one cup among three is as likely as a miss of the only cup;
classes are independent; parameters other than the error rates are provisional defaults chosen
by reasoning about kitchen use, not fitted or checked on a held-out split. The probabilities
are model estimates and must be shown as such.
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from itertools import pairwise
from typing import Literal

import numpy as np
import numpy.typing as npt

from objhist_tracking.class_counter import CHANGE_CONFIRMATION_FRAMES

COUNT_PROBABILITY_VERSION = "count-prob-v1"
COUNT_PROBABILITY_MOTION_VERSION = "count-prob-v1-motion"
"""The same model with per-gap change chances from the video's motion instead of time."""
GapPrior = Literal["time", "motion"]
"""Changes whenever the model or any default below changes."""

CHANGE_RATE_PER_HOUR = 2.0
"""Expected true count changes per class per hour while photos are taken: someone using the
kitchen moves a given kind of item now and then, not every minute. Provisional."""
MIN_CHANGE_PROBABILITY_PER_GAP = 0.001
"""Photos can share a capture time (coarse EXIF), and a change is still possible between them."""
MAX_CHANGE_PROBABILITY_PER_GAP = 0.5
"""After a long gap a change is likely but never certain."""
EXTRA_ITEM_FACTOR = 0.1
"""A change by k items is this many times as likely as one by k - 1 items."""

DEFAULT_MISS_RATE = 0.03
"""Per photo, the chance a correctly counted class starts being counted one short. With
`MISS_PERSISTENCE` this gives a one-photo dip in about 2% of photos, near what ADR 0007 saw
(counts differed in 1-5% of photos, almost always for one photo)."""
DEFAULT_DOUBLE_RATE = 0.01
"""Per photo, the chance a class starts being counted one too many (a doubled or false box);
rarer than misses on the provided sessions."""
MIN_ERROR_RATE = 0.005
"""Floor for estimated rates: a session without a single blip does not prove the detector
never errs."""
MAX_ERROR_RATE = 0.25
"""Cap for estimated rates, so a very noisy session still leaves room for real changes."""
MIN_RATE_OPPORTUNITIES = 30
"""Fewer photo positions than this (pooled over classes) and the defaults are used."""
MISS_PERSISTENCE = 0.3
"""Chance a miss carries on into the next photo (occlusion, framing). ADR 0007 found almost
every count difference lasted one photo, yet misses of 2 to 4 photos do occur; 0.3 makes a
miss last 1.4 photos on average and a 3-photo miss about 1 in 10 misses. Not estimated (see
the module docstring). Provisional; the results are sensitive to it on short photo gaps."""
DOUBLE_PERSISTENCE = 0.3
"""As `MISS_PERSISTENCE`, for doubled or false boxes (a reflection stays while the camera
does)."""
OUTLIER_PROBABILITY = 0.001
"""Chance of a detected count that is neither the true count nor one off from it."""
WINDOW_GAPS_BEFORE_INTERVAL = 1
"""Photo gaps before the recorded interval included in the per-gap probabilities."""

RateSource = Literal["session", "default"]
_OFFSETS = (-1, 0, 1)


class CountProbabilityError(ValueError):
    """The counts or changes given cannot be scored as they are."""


@dataclass(frozen=True)
class ProbabilitySettings:
    change_rate_per_hour: float = CHANGE_RATE_PER_HOUR
    min_change_probability_per_gap: float = MIN_CHANGE_PROBABILITY_PER_GAP
    max_change_probability_per_gap: float = MAX_CHANGE_PROBABILITY_PER_GAP
    extra_item_factor: float = EXTRA_ITEM_FACTOR
    default_miss_rate: float = DEFAULT_MISS_RATE
    default_double_rate: float = DEFAULT_DOUBLE_RATE
    min_error_rate: float = MIN_ERROR_RATE
    max_error_rate: float = MAX_ERROR_RATE
    min_rate_opportunities: int = MIN_RATE_OPPORTUNITIES
    miss_persistence: float = MISS_PERSISTENCE
    double_persistence: float = DOUBLE_PERSISTENCE
    outlier_probability: float = OUTLIER_PROBABILITY
    change_confirmation_frames: int = CHANGE_CONFIRMATION_FRAMES
    """Must match the tracker run that produced the changes."""
    window_gaps_before_interval: int = WINDOW_GAPS_BEFORE_INTERVAL

    def __post_init__(self) -> None:
        probabilities = {
            "min_change_probability_per_gap": self.min_change_probability_per_gap,
            "max_change_probability_per_gap": self.max_change_probability_per_gap,
            "extra_item_factor": self.extra_item_factor,
            "default_miss_rate": self.default_miss_rate,
            "default_double_rate": self.default_double_rate,
            "min_error_rate": self.min_error_rate,
            "max_error_rate": self.max_error_rate,
            "outlier_probability": self.outlier_probability,
        }
        for name, value in probabilities.items():
            if not (math.isfinite(value) and 0 < value < 1):
                raise CountProbabilityError(f"{name} {value} must be between 0 and 1")
        for name, value in {
            "miss_persistence": self.miss_persistence,
            "double_persistence": self.double_persistence,
        }.items():
            if not (math.isfinite(value) and 0 <= value < 1):
                raise CountProbabilityError(f"{name} {value} must be in 0..1, below 1")
        if self.min_change_probability_per_gap > self.max_change_probability_per_gap:
            raise CountProbabilityError("the change probability floor is above its cap")
        if self.min_error_rate > self.max_error_rate:
            raise CountProbabilityError("the error rate floor is above its cap")
        if self.max_error_rate * 2 >= 1:
            raise CountProbabilityError("max_error_rate must leave room for correct counts")
        if not (math.isfinite(self.change_rate_per_hour) and self.change_rate_per_hour >= 0):
            raise CountProbabilityError("change_rate_per_hour must be finite and not negative")
        if self.change_confirmation_frames < 1 or self.window_gaps_before_interval < 0:
            raise CountProbabilityError("frame counts must not be negative")

    @property
    def version(self) -> str:
        return COUNT_PROBABILITY_VERSION

    def as_record(self) -> dict[str, str | float | int]:
        """Everything that decided the result."""
        return {
            "version": self.version,
            "change_rate_per_hour": self.change_rate_per_hour,
            "min_change_probability_per_gap": self.min_change_probability_per_gap,
            "max_change_probability_per_gap": self.max_change_probability_per_gap,
            "extra_item_factor": self.extra_item_factor,
            "default_miss_rate": self.default_miss_rate,
            "default_double_rate": self.default_double_rate,
            "min_error_rate": self.min_error_rate,
            "max_error_rate": self.max_error_rate,
            "min_rate_opportunities": self.min_rate_opportunities,
            "miss_persistence": self.miss_persistence,
            "double_persistence": self.double_persistence,
            "outlier_probability": self.outlier_probability,
            "change_confirmation_frames": self.change_confirmation_frames,
            "window_gaps_before_interval": self.window_gaps_before_interval,
        }


@dataclass(frozen=True)
class DetectorErrorRates:
    miss_rate: float
    """Per photo, the chance a correctly counted class starts being counted one short."""
    double_rate: float
    """Per photo, the chance a correctly counted class starts being counted one too many."""
    miss_rate_source: RateSource
    double_rate_source: RateSource
    single_photo_misses: int
    """One-photo dips by one item between two photos that agree, pooled over classes."""
    miss_opportunities: int
    """Photo positions where such a dip could be seen (agreeing neighbours, at least 1 item)."""
    single_photo_doubles: int
    double_opportunities: int


@dataclass(frozen=True)
class ChangeToScore:
    """One recorded added or removed change, by photo position within the session."""

    class_name: str
    count_before: int
    count_after: int
    before_index: int
    """The last photo that showed `count_before` (the tracker's `frame_before_id`)."""
    by_index: int
    """The first photo of the confirming run (the tracker's `frame_after_id`)."""

    @property
    def rose(self) -> bool:
        return self.count_after > self.count_before


@dataclass(frozen=True)
class GapProbability:
    after_index: int
    by_index: int
    """`after_index + 1`: the gap between two consecutive photos."""
    probability: float
    """Posterior probability that the true count moved in the change's direction here."""


@dataclass(frozen=True)
class ChangeProbability:
    change: ChangeToScore
    probability_real: float
    gaps: tuple[GapProbability, ...]


@dataclass(frozen=True)
class SessionProbabilities:
    rates: DetectorErrorRates
    changes: tuple[ChangeProbability, ...]
    """In the order the changes were given."""
    settings: ProbabilitySettings = field(default_factory=ProbabilitySettings)
    gap_prior: GapPrior = "time"
    """Where each gap's chance of a true change came from: the time between photos, or
    whether the video moved between them."""

    @property
    def version(self) -> str:
        if self.gap_prior == "motion":
            return COUNT_PROBABILITY_MOTION_VERSION
        return self.settings.version


def score_changes(
    captured_at: Sequence[datetime],
    detected: Mapping[str, Sequence[int]],
    changes: Sequence[ChangeToScore],
    settings: ProbabilitySettings | None = None,
    motion_gaps: Sequence[bool] | None = None,
) -> SessionProbabilities:
    """Score each change of one session.

    `captured_at` is every processed photo of the session in capture order (timezone-aware);
    `detected` is each class's detected count in every one of those photos, at the counting
    run's confidence threshold. Classes never detected may be left out unless a change names
    them. `motion_gaps`, for a session cut from a video, says for each gap between
    consecutive photos whether the picture moved in it; without it, gaps are judged by
    their length."""
    settings = settings or ProbabilitySettings()
    _check_inputs(captured_at, detected, changes)
    rates = estimate_error_rates(detected, settings)
    if motion_gaps is not None:
        if len(motion_gaps) != len(captured_at) - 1:
            raise CountProbabilityError(
                f"{len(motion_gaps)} motion gaps for {len(captured_at)} photos"
            )
        # Someone handling things: a change is as likely as after a long gap. A still
        # picture: as unlikely as between two photos a moment apart.
        change_probabilities = [
            settings.max_change_probability_per_gap
            if moved
            else settings.min_change_probability_per_gap
            for moved in motion_gaps
        ]
    else:
        gap_seconds = [
            (later - earlier).total_seconds() for earlier, later in pairwise(captured_at)
        ]
        change_probabilities = [_change_probability(seconds, settings) for seconds in gap_seconds]
    models: dict[str, _ClassPosterior] = {}
    scored = []
    for change in changes:
        counts = detected[change.class_name]
        model = models.get(change.class_name)
        if model is None:
            # True counts run to one above anything seen, so every detection could be a miss.
            top = max(
                max(counts),
                *(
                    max(other.count_before, other.count_after)
                    for other in changes
                    if other.class_name == change.class_name
                ),
            )
            model = models[change.class_name] = _ClassPosterior(
                counts, top + 1, change_probabilities, rates, settings
            )
        scored.append(_score(model, change, len(captured_at), settings))
    return SessionProbabilities(
        rates, tuple(scored), settings, "motion" if motion_gaps is not None else "time"
    )


def estimate_error_rates(
    detected: Mapping[str, Sequence[int]], settings: ProbabilitySettings | None = None
) -> DetectorErrorRates:
    """Miss and double rates from one-photo blips in the session's own counts (see the module
    docstring), or the defaults when the session has too few photos."""
    settings = settings or ProbabilitySettings()
    misses = miss_opportunities = doubles = double_opportunities = 0
    for counts in detected.values():
        for previous, current, following in zip(counts, counts[1:], counts[2:], strict=False):
            if previous != following:
                continue
            double_opportunities += 1
            doubles += current == previous + 1
            if previous >= 1:
                miss_opportunities += 1
                misses += current == previous - 1
    miss_rate, miss_source = _rate(
        misses, miss_opportunities, settings.miss_persistence, settings.default_miss_rate, settings
    )
    double_rate, double_source = _rate(
        doubles,
        double_opportunities,
        settings.double_persistence,
        settings.default_double_rate,
        settings,
    )
    return DetectorErrorRates(
        miss_rate=miss_rate,
        double_rate=double_rate,
        miss_rate_source=miss_source,
        double_rate_source=double_source,
        single_photo_misses=misses,
        miss_opportunities=miss_opportunities,
        single_photo_doubles=doubles,
        double_opportunities=double_opportunities,
    )


def _rate(
    blips: int,
    opportunities: int,
    persistence: float,
    default: float,
    settings: ProbabilitySettings,
) -> tuple[float, RateSource]:
    if opportunities < settings.min_rate_opportunities:
        return default, "default"
    # A one-photo blip is an error that starts and does not carry on.
    estimate = blips / opportunities / (1 - persistence)
    return min(max(estimate, settings.min_error_rate), settings.max_error_rate), "session"


def _change_probability(gap_seconds: float, settings: ProbabilitySettings) -> float:
    probability = -math.expm1(-settings.change_rate_per_hour * gap_seconds / 3600)
    return min(
        max(probability, settings.min_change_probability_per_gap),
        settings.max_change_probability_per_gap,
    )


def _check_inputs(
    captured_at: Sequence[datetime],
    detected: Mapping[str, Sequence[int]],
    changes: Sequence[ChangeToScore],
) -> None:
    if not captured_at:
        raise CountProbabilityError("a session needs at least one photo")
    for moment in captured_at:
        if moment.tzinfo is None or moment.utcoffset() is None:
            raise CountProbabilityError(f"photo time {moment.isoformat()} has no UTC offset")
    for earlier, later in pairwise(captured_at):
        if later < earlier:
            raise CountProbabilityError("photos must be given in capture order")
    for class_name, counts in detected.items():
        if len(counts) != len(captured_at):
            raise CountProbabilityError(
                f"{class_name} has {len(counts)} counts for {len(captured_at)} photos"
            )
        if any(count < 0 for count in counts):
            raise CountProbabilityError(f"{class_name} has a negative count")
    for change in changes:
        counts = detected.get(change.class_name)
        if counts is None:
            raise CountProbabilityError(f"no detected counts for {change.class_name}")
        if (
            change.count_before == change.count_after
            or min(change.count_before, change.count_after) < 0
        ):
            raise CountProbabilityError(f"{change} does not change the count")
        if not 0 <= change.before_index < change.by_index < len(captured_at):
            raise CountProbabilityError(f"{change} has photo positions outside the session")
        # The tracker read these same counts, so a mismatch means the counts are not the ones
        # the change was recorded from (another detector or threshold).
        if (
            counts[change.before_index] != change.count_before
            or counts[change.by_index] != change.count_after
        ):
            raise CountProbabilityError(
                f"{change} does not match the detected counts at its photos"
            )


FloatArray = npt.NDArray[np.float64]


class _ClassPosterior:
    """Scaled forward-backward for one class over joint (true count, detector error) states.

    State `n * 3 + (o + 1)` is true count `n` with error `o`; (0, -1) cannot occur."""

    def __init__(
        self,
        counts: Sequence[int],
        max_count: int,
        change_probabilities: Sequence[float],
        rates: DetectorErrorRates,
        settings: ProbabilitySettings,
    ) -> None:
        self.true_counts = np.repeat(np.arange(max_count + 1), len(_OFFSETS))
        offsets = np.tile(np.array(_OFFSETS), max_count + 1)
        valid = self.true_counts + offsets >= 0
        error_transition = _error_transition(rates, settings)
        self.transitions = [
            _joint_transition(
                _count_transition(max_count, probability, settings.extra_item_factor),
                error_transition,
                valid,
            )
            for probability in change_probabilities
        ]
        shown = self.true_counts + offsets
        other = settings.outlier_probability / (max_count + 1)
        self.emissions = [
            np.where(shown == count, 1 - settings.outlier_probability, other) for count in counts
        ]
        initial = np.kron(np.full(max_count + 1, 1.0), _stationary(rates, settings)) * valid
        self.alpha, self.scale = self._forward(initial / initial.sum())
        self.beta = self._backward()

    def _forward(self, initial: FloatArray) -> tuple[list[FloatArray], list[float]]:
        alpha: list[FloatArray] = []
        scale: list[float] = []
        current = initial * self.emissions[0]
        for t in range(len(self.emissions)):
            if t > 0:
                current = (alpha[-1] @ self.transitions[t - 1]) * self.emissions[t]
            total = float(current.sum())
            alpha.append(current / total)
            scale.append(total)
        return alpha, scale

    def _backward(self) -> list[FloatArray]:
        photos = len(self.emissions)
        beta: list[FloatArray] = [np.ones_like(self.alpha[0]) for _ in range(photos)]
        for t in range(photos - 2, -1, -1):
            beta[t] = (
                self.transitions[t] @ (self.emissions[t + 1] * beta[t + 1]) / self.scale[t + 1]
            )
        return beta

    def joint(self, first: int, first_count: int, last: int, last_count: int) -> float:
        """P(true count is `first_count` at photo `first` and `last_count` at `last`)."""
        current = self.alpha[first] * (self.true_counts == first_count)
        for t in range(first + 1, last + 1):
            current = (current @ self.transitions[t - 1]) * self.emissions[t] / self.scale[t]
        return float((current * self.beta[last] * (self.true_counts == last_count)).sum())

    def moved(self, gap_end: int, rose: bool) -> float:
        """P(true count moved up (`rose`) or down between photos `gap_end - 1` and `gap_end`)."""
        pair = (
            self.alpha[gap_end - 1][:, None]
            * self.transitions[gap_end - 1]
            * (self.emissions[gap_end] * self.beta[gap_end])[None, :]
            / self.scale[gap_end]
        )
        before = self.true_counts[:, None]
        after = self.true_counts[None, :]
        return float(pair[(after > before) if rose else (after < before)].sum())


def _score(
    model: _ClassPosterior, change: ChangeToScore, photos: int, settings: ProbabilitySettings
) -> ChangeProbability:
    run_end = min(change.by_index + settings.change_confirmation_frames - 1, photos - 1)
    probability = model.joint(change.before_index, change.count_before, run_end, change.count_after)
    first_gap_end = max(1, change.before_index + 1 - settings.window_gaps_before_interval)
    gaps = tuple(
        GapProbability(end - 1, end, _clip(model.moved(end, change.rose)))
        for end in range(first_gap_end, run_end + 1)
    )
    return ChangeProbability(change, _clip(probability), gaps)


def _clip(probability: float) -> float:
    """Rounding can leave a sum of probabilities a hair outside 0..1."""
    return min(max(probability, 0.0), 1.0)


def _error_transition(rates: DetectorErrorRates, settings: ProbabilitySettings) -> FloatArray:
    miss, double = rates.miss_rate, rates.double_rate
    stay_missed, stay_doubled = settings.miss_persistence, settings.double_persistence
    return np.array(
        [
            [stay_missed, 1 - stay_missed, 0.0],
            [miss, 1 - miss - double, double],
            [0.0, 1 - stay_doubled, stay_doubled],
        ]
    )


def _stationary(rates: DetectorErrorRates, settings: ProbabilitySettings) -> FloatArray:
    """The error chain's long-run share of photos in each error state."""
    weights = np.array(
        [
            rates.miss_rate / (1 - settings.miss_persistence),
            1.0,
            rates.double_rate / (1 - settings.double_persistence),
        ]
    )
    return weights / weights.sum()


def _count_transition(max_count: int, change: float, extra_item_factor: float) -> FloatArray:
    size = max_count + 1
    steps = np.abs(np.subtract.outer(np.arange(size), np.arange(size)))
    weights = np.where(steps > 0, extra_item_factor ** (steps - 1.0), 0.0)
    if size == 1:
        return np.ones((1, 1))
    moves = weights / weights.sum(axis=1, keepdims=True) * change
    return moves + np.eye(size) * (1 - change)


def _joint_transition(
    count_transition: FloatArray, error_transition: FloatArray, valid: npt.NDArray[np.bool_]
) -> FloatArray:
    """Count and error move independently; moves into an impossible state (a miss with no
    item) are dropped and the rest renormalized."""
    joint = np.kron(count_transition, error_transition) * valid[None, :]
    return joint / joint.sum(axis=1, keepdims=True)
