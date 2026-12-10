"""Loading data-version presets and binding them to tracker runs."""

import sqlite3
from contextlib import closing
from datetime import timedelta
from pathlib import Path
from typing import TYPE_CHECKING

import pytest

from objhist_assistant.history_reader import open_history_readonly
from objhist_assistant.presets import (
    PRESET_ENV_VAR,
    PresetError,
    available_presets,
    load_preset,
    resolve_preset,
)

if TYPE_CHECKING:
    # Test modules cannot import conftest at run time (importlib mode); type checkers can.
    from conftest import Scenario

VALID_PRESET = """
name = "mine"
tracker_version = "class-count-v1"
detector_version = "some-detector"
"""


def write(tmp_path: Path, text: str, name: str = "preset.toml") -> Path:
    path = tmp_path / name
    path.write_text(text, encoding="utf-8")
    return path


def test_packaged_default_is_a_counting_preset(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(PRESET_ENV_VAR, raising=False)

    preset = load_preset()

    assert "default" in available_presets()
    assert (preset.name, preset.tracker_version, preset.run_choice) == (
        "default",
        "class-count-v1",
        "latest",
    )


def test_environment_variable_selects_a_preset_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(PRESET_ENV_VAR, str(write(tmp_path, VALID_PRESET)))

    assert load_preset().name == "mine"


def test_explicit_selection_wins_over_the_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(PRESET_ENV_VAR, "no-such-preset")

    assert load_preset(str(write(tmp_path, VALID_PRESET))).name == "mine"


def test_unknown_packaged_name_lists_the_available_ones() -> None:
    with pytest.raises(PresetError, match="available: default"):
        load_preset("no-such-preset")


def test_name_that_looks_like_a_path_is_never_joined_onto_the_package(tmp_path: Path) -> None:
    with pytest.raises(PresetError, match="cannot read preset file"):
        load_preset("../presets/default")


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("name = ", "not valid TOML"),
        (VALID_PRESET + 'colour = "blue"\n', "not a valid preset"),
        (VALID_PRESET.replace("class-count-v1", "position-centre-v1"), "not a valid preset"),
        (VALID_PRESET + "confidence_threshold = 1.5\n", "not a valid preset"),
        (VALID_PRESET + 'run_choice = "oldest"\n', "not a valid preset"),
    ],
)
def test_invalid_presets_are_refused(tmp_path: Path, text: str, message: str) -> None:
    with pytest.raises(PresetError, match=message):
        load_preset(str(write(tmp_path, text)))


def test_resolves_one_run_per_session(scenario: "Scenario", readonly: sqlite3.Connection) -> None:
    resolved = resolve_preset(readonly, scenario.preset())

    assert [run.session_id for run in resolved.runs] == [scenario.morning, scenario.afternoon]
    assert resolved.sessions_without_run == ()
    assert resolved.as_record() == {
        "preset": "test",
        "tracker_version": "class-count-v1",
        "detector_version": scenario.detector,
        "tracker_run_ids": list(resolved.tracker_run_ids),
        "sessions_without_run": [],
    }


def test_latest_run_is_chosen(scenario: "Scenario") -> None:
    newer = scenario.count_again(scenario.morning)

    with closing(open_history_readonly(scenario.path)) as connection:
        resolved = resolve_preset(connection, scenario.preset())

    morning = next(run for run in resolved.runs if run.session_id == scenario.morning)
    assert morning.tracker_run_id == newer


def test_threshold_selects_only_runs_made_at_it(scenario: "Scenario") -> None:
    stricter = scenario.count_again(scenario.morning, min_confidence=0.5)

    with closing(open_history_readonly(scenario.path)) as connection:
        at_half = resolve_preset(connection, scenario.preset(confidence_threshold=0.5))
        at_default = resolve_preset(connection, scenario.preset(confidence_threshold=0.25))

    assert at_half.tracker_run_ids == (stricter,)
    assert at_half.sessions_without_run == (scenario.afternoon,)
    assert stricter not in at_default.tracker_run_ids


def test_sessions_never_counted_are_reported(scenario: "Scenario") -> None:
    later = scenario.afternoon_start + timedelta(days=1)
    scenario.add_session("2026-10-19-1330", later, ["cup"], count=False)

    with closing(open_history_readonly(scenario.path)) as connection:
        resolved = resolve_preset(connection, scenario.preset())

    assert resolved.sessions_without_run == ("2026-10-19-1330",)


def test_preset_matching_nothing_is_refused(
    scenario: "Scenario", readonly: sqlite3.Connection
) -> None:
    with pytest.raises(PresetError, match="matches no tracker runs"):
        resolve_preset(readonly, scenario.preset(detector_version="other-detector"))
