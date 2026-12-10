"""Synthetic per-class counts through the change-probability model.

Changes come from the real counting tracker over the same counts, so each test scores exactly
the events `class_counter` would record. `session("1111000", fork="1111111")` is one cup count
per photo (a string of digits), plus steady classes that give the rate estimate photos to
work with.
"""

from datetime import UTC, datetime, timedelta
from itertools import count

import pytest

from objhist_core import BoundingBox
from objhist_tracking.class_counter import CountSettings, count_classes
from objhist_tracking.count_probability import (
    COUNT_PROBABILITY_MOTION_VERSION,
    COUNT_PROBABILITY_VERSION,
    MIN_ERROR_RATE,
    ChangeToScore,
    CountProbabilityError,
    ProbabilitySettings,
    SessionProbabilities,
    estimate_error_rates,
    score_changes,
)
from objhist_tracking.tracker import TrackerDetection, TrackerFrame

START = datetime(2026, 10, 18, 13, 30, tzinfo=UTC)
GAP = timedelta(minutes=6)
BOX = BoundingBox(x_min=10, y_min=10, x_max=50, y_max=50)
STEADY = {"plate": "1", "glass": "1", "knife": "1", "spoon": "1"}
"""Classes that never change, as in the demo, so rates come from the session."""


def counts_of(digits: str) -> list[int]:
    return [int(digit) for digit in digits]


def tracker_changes(times: list[datetime], detected: dict[str, list[int]]) -> list[ChangeToScore]:
    ids = count(1)
    frames = [
        TrackerFrame(
            frame_id=f"f{index}",
            captured_at=moment,
            image_width_px=100,
            image_height_px=100,
            detections=tuple(
                TrackerDetection(next(ids), name, 0.9, BOX)
                for name, counts in detected.items()
                for _ in range(counts[index])
            ),
        )
        for index, moment in enumerate(times)
    ]
    result = count_classes(frames, CountSettings(min_confidence=0.25))
    return [
        ChangeToScore(
            event.class_name,
            event.count_before,
            event.count_after,
            int(event.frame_before_id[1:]),
            int(event.frame_after_id[1:]),
        )
        for event in result.events
        if event.frame_before_id is not None
    ]


def session(
    cups: str, *, gap: timedelta = GAP, settings: ProbabilitySettings | None = None, **other: str
) -> SessionProbabilities:
    photos = len(cups)
    times = [START + gap * index for index in range(photos)]
    detected = {"cup": counts_of(cups)}
    for name, digits in {**STEADY, **other}.items():
        detected[name] = counts_of(digits * photos if len(digits) == 1 else digits)
    return score_changes(times, detected, tracker_changes(times, detected), settings)


def test_clean_step_change_is_very_likely_real() -> None:
    result = session("2222211111")

    (change,) = result.changes
    assert (change.change.count_before, change.change.count_after) == (2, 1)
    assert change.probability_real > 0.95
    assert result.version == COUNT_PROBABILITY_VERSION


def test_two_photo_dip_that_returns_is_likely_missed_detection() -> None:
    """At the provided sessions' spacing (about 15 s), taking a cup away and putting it back
    within half a minute is much rarer than a 2-photo miss."""
    result = session("1111001111", gap=timedelta(seconds=15))

    removed, added = result.changes
    assert (removed.change.count_after, added.change.count_after) == (0, 1)
    assert removed.probability_real < 0.2
    assert added.probability_real < 0.2


def test_longer_held_change_is_more_likely_real() -> None:
    held_two = session("11111111" + "00").changes[0].probability_real
    held_six = session("1111" + "000000").changes[0].probability_real

    assert held_six > held_two
    assert held_six > 0.99


def test_short_photo_gaps_make_a_brief_change_less_likely() -> None:
    """Over a few seconds a real removal and return is rarer than over six minutes each."""
    slow = session("1111001111", gap=timedelta(minutes=30)).changes[0].probability_real
    fast = session("1111001111", gap=timedelta(seconds=10)).changes[0].probability_real

    assert fast < slow


def test_noisy_session_raises_the_miss_rate_and_lowers_confidence() -> None:
    quiet = session("11111111111100000000")
    noisy = session(
        "11111111111100000000",
        plate="11011101101110111011",
        glass="10111011101101110111",
    )

    assert noisy.rates.miss_rate > quiet.rates.miss_rate
    assert noisy.rates.miss_rate_source == "session"
    assert noisy.changes[0].probability_real < quiet.changes[0].probability_real


def test_gap_probabilities_cover_the_window_and_peak_in_the_interval() -> None:
    result = session("2222211111")

    (change,) = result.changes
    gaps = [(gap.after_index, gap.by_index) for gap in change.gaps]
    # One gap before the interval (3-4), the interval (4-5), and the confirming run (5-6).
    assert gaps == [(3, 4), (4, 5), (5, 6)]
    best = max(change.gaps, key=lambda gap: gap.probability)
    assert (best.after_index, best.by_index) == (4, 5)
    assert best.probability > 0.9


def test_probabilities_are_in_range_and_deterministic() -> None:
    first = session("2232211101112221", fork="1110111101110111")
    second = session("2232211101112221", fork="1110111101110111")

    assert first == second
    for change in first.changes:
        assert 0 <= change.probability_real <= 1
        assert all(0 <= gap.probability <= 1 for gap in change.gaps)


def test_change_at_the_first_gap_has_no_gap_before_it() -> None:
    result = session("0111111111")

    (change,) = result.changes
    assert change.gaps[0].after_index == 0


def test_rates_use_defaults_with_too_few_photos() -> None:
    rates = estimate_error_rates({"cup": [1, 1, 1]})

    assert rates.miss_rate_source == "default"
    assert rates.double_rate_source == "default"
    assert rates.miss_opportunities == 1


def test_rates_without_any_blip_are_floored() -> None:
    rates = estimate_error_rates({name: [1] * 20 for name in ("cup", "plate", "fork")})

    assert rates.miss_rate_source == "session"
    assert rates.miss_rate == MIN_ERROR_RATE
    assert rates.single_photo_misses == 0


def test_changes_that_do_not_match_the_counts_are_rejected() -> None:
    times = [START + GAP * index for index in range(4)]
    with pytest.raises(CountProbabilityError, match="does not match"):
        score_changes(times, {"cup": [1, 1, 0, 0]}, [ChangeToScore("cup", 2, 0, 1, 2)])


@pytest.mark.parametrize(
    ("times", "detected", "message"),
    [
        ([], {}, "at least one photo"),
        ([START.replace(tzinfo=None)], {"cup": [1]}, "no UTC offset"),
        ([START, START - GAP], {"cup": [1, 1]}, "capture order"),
        ([START], {"cup": [1, 1]}, "2 counts for 1 photos"),
    ],
)
def test_invalid_sessions_are_rejected(
    times: list[datetime], detected: dict[str, list[int]], message: str
) -> None:
    with pytest.raises(CountProbabilityError, match=message):
        score_changes(times, detected, [])


def test_change_outside_the_session_is_rejected() -> None:
    times = [START, START + GAP]
    with pytest.raises(CountProbabilityError, match="outside the session"):
        score_changes(times, {"cup": [1, 0]}, [ChangeToScore("cup", 1, 0, 1, 2)])


def video_session(
    plates: str, moved: str, **other: str
) -> tuple[SessionProbabilities, SessionProbabilities]:
    """A session cut from a video: photos a second or two apart, `moved` saying which gaps
    had motion ("1") and which were still ("0"). Returns the scores by motion and by time."""
    photos = len(plates)
    times = [START + timedelta(seconds=1.5) * index for index in range(photos)]
    detected = {"plate": counts_of(plates)}
    for name, digits in {"cup": "2", "glass": "1", "knife": "1", **other}.items():
        detected[name] = counts_of(digits * photos if len(digits) == 1 else digits)
    changes = tracker_changes(times, detected)
    gaps = [flag == "1" for flag in moved]
    return (
        score_changes(times, detected, changes, motion_gaps=gaps),
        score_changes(times, detected, changes),
    )


def test_a_plate_taken_away_and_put_back_while_the_video_moved_is_real() -> None:
    """Seconds apart, time alone calls a two-photo dip a missed detection; motion on both
    sides of the still frames without the plate says someone took it and brought it back."""
    by_motion, by_time = video_session(
        "1" * 30 + "00" + "1" * 30, "0" * 29 + "1" + "0" + "1" + "0" * 29
    )

    removed, returned = by_motion.changes
    assert (removed.change.count_before, removed.change.count_after) == (1, 0)
    assert removed.probability_real > 0.9
    assert returned.probability_real > 0.9
    assert by_motion.version == COUNT_PROBABILITY_MOTION_VERSION
    assert by_motion.gap_prior == "motion"
    assert all(change.probability_real < 0.1 for change in by_time.changes)
    assert by_time.version == COUNT_PROBABILITY_VERSION


def test_a_count_that_changes_while_the_picture_stayed_still_is_a_detector_error() -> None:
    """Nothing moved around the dip, so the plate cannot have left."""
    by_motion, _ = video_session("1" * 30 + "00" + "1" * 30, "0" * 61)

    assert all(change.probability_real < 0.05 for change in by_motion.changes)


def test_motion_gaps_must_cover_every_gap() -> None:
    times = [START + timedelta(seconds=index) for index in range(3)]
    with pytest.raises(CountProbabilityError, match="2 motion gaps for 3 photos|1 motion gaps"):
        score_changes(times, {"cup": [1, 1, 1]}, [], motion_gaps=[True])
