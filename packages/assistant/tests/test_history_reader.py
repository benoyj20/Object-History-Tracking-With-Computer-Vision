"""Read-only answers from the synthetic two-session history (see conftest.py)."""

import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING

import pytest

from objhist_assistant.history_reader import (
    REQUIRED_SCHEMA_VERSION,
    HistoryReader,
    HistoryReaderError,
    move_camera,
    open_history_readonly,
)
from objhist_tracking.history_store import apply_migrations, load_migrations

if TYPE_CHECKING:
    # Test modules cannot import conftest at run time (importlib mode); type checkers can.
    from conftest import Scenario

MINUTE = timedelta(minutes=1)


def test_missing_history_is_refused(tmp_path: Path) -> None:
    missing = tmp_path / "missing.sqlite"

    with pytest.raises(HistoryReaderError, match="no history"):
        open_history_readonly(missing)
    assert not missing.exists()


def test_history_without_count_events_is_refused(tmp_path: Path) -> None:
    path = tmp_path / "old.sqlite"
    with closing(sqlite3.connect(path, autocommit=False)) as connection:
        apply_migrations(connection, load_migrations()[: REQUIRED_SCHEMA_VERSION - 1])

    with pytest.raises(HistoryReaderError, match="schema version 3"):
        open_history_readonly(path)


def test_file_that_is_not_a_history_is_refused(tmp_path: Path) -> None:
    path = tmp_path / "notes.sqlite"
    path.write_text("not a database", encoding="utf-8")

    with pytest.raises(HistoryReaderError, match="not a usable history"):
        open_history_readonly(path)


def test_history_is_opened_read_only(readonly: sqlite3.Connection) -> None:
    with pytest.raises(sqlite3.OperationalError, match="readonly"):
        readonly.execute("DELETE FROM class_count_events")


def test_sessions_are_summarized_in_local_time(scenario: "Scenario", reader: HistoryReader) -> None:
    morning, afternoon = reader.sessions()

    assert (morning.session_id, morning.photo_count) == (scenario.morning, 7)
    assert morning.first_photo.captured_at == scenario.morning_photo(0)
    assert morning.last_photo.captured_at.isoformat() == "2026-10-18T11:00:00-04:00"
    assert (afternoon.session_id, afternoon.photo_count) == (scenario.afternoon, 2)


def test_class_names_cover_every_counted_class(reader: HistoryReader) -> None:
    assert reader.class_names() == ("cup", "fork", "knife", "plate")


def test_counts_as_of_the_latest_photo(scenario: "Scenario", reader: HistoryReader) -> None:
    result = reader.counts_at(None)

    assert result.status == "within_session"
    assert result.as_of is not None
    assert result.as_of.captured_at == scenario.afternoon_photo(1)
    assert result.counts == {"plate": 1}
    assert result.next_photo is None


def test_counts_inside_a_session(scenario: "Scenario", reader: HistoryReader) -> None:
    result = reader.counts_at(scenario.morning_photo(3) + MINUTE)

    assert result.status == "within_session"
    assert result.counts == {"cup": 1, "fork": 1}
    assert result.changes_in_progress == ()


def test_count_is_uncertain_inside_a_change_interval(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    # Between p2 (10:00) and p3 (10:15) a cup was taken away at some unknown moment.
    result = reader.counts_at(scenario.morning_photo(2) + 5 * MINUTE)

    assert result.counts == {"cup": 2, "fork": 1}
    (change,) = result.changes_in_progress
    assert (change.class_name, change.change, change.count_before, change.count_after) == (
        "cup",
        "removed",
        2,
        1,
    )


def test_counts_between_sessions_are_as_of_the_last_photo(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    result = reader.counts_at(scenario.morning_photo(6) + timedelta(hours=1))

    assert result.status == "after_session_end"
    assert result.as_of is not None
    assert result.as_of.captured_at == scenario.morning_photo(6)
    assert result.counts == {"cup": 1, "fork": 1, "knife": 1}
    assert result.next_photo is not None
    assert result.next_photo.captured_at == scenario.afternoon_photo(0)


def test_time_of_a_sessions_last_photo_is_within_it(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    assert reader.counts_at(scenario.morning_photo(6)).status == "within_session"


def test_counts_before_the_first_photo_are_unknown(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    result = reader.counts_at(scenario.morning_photo(0) - MINUTE)

    assert (result.status, result.as_of, result.counts) == ("before_first_photo", None, {})
    assert result.next_photo is not None
    assert result.next_photo.captured_at == scenario.morning_photo(0)


def test_time_in_another_zone_is_compared_by_instant(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    utc_time = (scenario.morning_photo(3) + MINUTE).astimezone(UTC)

    assert reader.counts_at(utc_time).counts == {"cup": 1, "fork": 1}


def test_time_without_an_offset_is_refused(reader: HistoryReader) -> None:
    with pytest.raises(HistoryReaderError, match="no UTC offset"):
        reader.counts_at(datetime.fromisoformat("2026-10-18T10:00:00"))


def test_events_are_listed_in_time_order_with_intervals(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    page = reader.class_events()

    summary = [(e.class_name, e.change, e.count_before, e.count_after) for e in page.events]
    assert summary == [
        ("cup", "present_at_first_photo", 0, 2),
        ("fork", "present_at_first_photo", 0, 1),
        ("cup", "removed", 2, 1),
        ("knife", "added", 0, 1),
        ("plate", "present_at_first_photo", 0, 1),
    ]
    cup_removed, knife_added = page.events[2], page.events[3]
    assert cup_removed.happened_after is not None
    assert cup_removed.happened_after.captured_at == scenario.morning_photo(2)
    assert cup_removed.happened_by.captured_at == scenario.morning_photo(3)
    assert knife_added.happened_after is not None
    assert knife_added.happened_after.captured_at == scenario.morning_photo(4)
    assert page.events[0].happened_after is None
    assert page.truncated is False


def test_events_filtered_by_class_and_session(scenario: "Scenario", reader: HistoryReader) -> None:
    assert [e.change for e in reader.class_events(class_name="cup").events] == [
        "present_at_first_photo",
        "removed",
    ]
    afternoon = reader.class_events(session_id=scenario.afternoon).events
    assert [e.class_name for e in afternoon] == ["plate"]
    assert reader.class_events(class_name="spoon").events == ()


def test_time_range_keeps_events_whose_interval_overlaps_it(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    # 10:05-10:10 lies inside the cup's 10:00-10:15 interval only.
    page = reader.class_events(
        start=scenario.morning_photo(2) + 5 * MINUTE, end=scenario.morning_photo(2) + 10 * MINUTE
    )

    assert [(e.class_name, e.change) for e in page.events] == [("cup", "removed")]


def test_event_limit_reports_truncation(reader: HistoryReader) -> None:
    page = reader.class_events(limit=2)

    assert len(page.events) == 2
    assert page.truncated is True


def test_photo_detections_use_the_runs_threshold(scenario: "Scenario") -> None:
    evening = scenario.afternoon_start + timedelta(hours=4)
    scenario.add_session("2026-10-18-1730", evening, ["glass glass?"] * 2, min_confidence=0.5)

    with closing(open_history_readonly(scenario.path)) as connection:
        latest = scenario.reader(connection).photo_detections(None)

    assert latest.photo is not None
    assert latest.photo.session_id == "2026-10-18-1730"
    assert [box.class_name for box in latest.boxes] == ["glass"]


def test_photo_detections_at_a_time_use_the_photo_before_it(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    found = reader.photo_detections(scenario.morning_photo(5) + MINUTE)

    assert found.status == "within_session"
    assert found.photo is not None
    assert found.photo.captured_at == scenario.morning_photo(5)
    assert (found.image_width_px, found.image_height_px) == (1000, 1000)
    assert [(b.class_name, b.x_min_px, b.x_max_px) for b in found.boxes] == [
        ("cup", 10, 50),
        ("fork", 70, 110),
        ("knife", 130, 170),
    ]


def test_photo_detections_between_sessions_are_the_last_photo(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    found = reader.photo_detections(scenario.morning_photo(6) + timedelta(hours=1))

    assert found.status == "after_session_end"
    assert found.photo is not None and found.photo.session_id == scenario.morning
    assert found.next_photo is not None
    assert found.next_photo.session_id == scenario.afternoon


def test_photo_detections_before_the_first_photo_are_empty(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    found = reader.photo_detections(scenario.morning_photo(0) - MINUTE)

    assert (found.status, found.photo, found.boxes) == ("before_first_photo", None, ())


def test_photos_lists_one_session_in_time_order(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    photos = reader.photos(scenario.afternoon)

    assert [photo.frame_id for photo in photos] == [
        f"{scenario.afternoon}/p0.jpg",
        f"{scenario.afternoon}/p1.jpg",
    ]
    assert [photo.captured_at for photo in photos] == [
        scenario.afternoon_photo(0),
        scenario.afternoon_photo(1),
    ]
    assert reader.photos("no-such-session") == ()


def test_photo_detections_of_picks_one_photo_by_id(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    frame_id = f"{scenario.morning}/p5.jpg"

    found = reader.photo_detections_of(frame_id)

    assert found is not None
    assert found.photo == reader.photo(frame_id)
    assert found.next_photo is not None
    assert found.next_photo.frame_id == f"{scenario.morning}/p6.jpg"
    assert sorted(box.class_name for box in found.boxes) == ["cup", "fork", "knife"]
    assert reader.photo_detections_of(f"{scenario.morning}/missing.jpg") is None
    assert reader.photo("missing") is None


def test_shared_reader_answers_from_another_thread(scenario: "Scenario") -> None:
    from concurrent.futures import ThreadPoolExecutor

    connection = open_history_readonly(scenario.path, check_same_thread=False)
    try:
        reader = scenario.reader(connection)
        with ThreadPoolExecutor(max_workers=2) as pool:
            sessions = pool.submit(reader.sessions).result()
            boxes = pool.submit(reader.photo_detections, None).result()
    finally:
        connection.close()

    assert [s.session_id for s in sessions] == [scenario.morning, scenario.afternoon]
    assert boxes.photo is not None


def test_shared_reader_answers_overlapping_queries(scenario: "Scenario") -> None:
    """The history service shares one reader across its worker threads, and the web page asks
    for a session's photos, counts and boxes at once. Overlapping queries on one connection
    used to fail ("bad parameter or other API misuse") or return wrong rows."""
    from concurrent.futures import ThreadPoolExecutor

    connection = open_history_readonly(scenario.path, check_same_thread=False)
    try:
        reader = scenario.reader(connection)
        expected_counts = reader.detected_counts(scenario.morning)
        frame_id = f"{scenario.morning}/p5.jpg"
        expected_boxes = reader.photo_detections_of(frame_id)
        with ThreadPoolExecutor(max_workers=8) as pool:
            counts = [pool.submit(reader.detected_counts, scenario.morning) for _ in range(200)]
            boxes = [pool.submit(reader.photo_detections_of, frame_id) for _ in range(200)]
            results = [future.result() for future in counts], [f.result() for f in boxes]
    finally:
        connection.close()

    assert all(found == expected_counts for found in results[0])
    assert all(found == expected_boxes for found in results[1])


def test_a_session_reader_sees_only_that_session(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    morning = reader.for_session(scenario.morning)

    assert [s.session_id for s in morning.sessions()] == [scenario.morning]
    assert {c.session_id for c in morning.class_events().events} == {scenario.morning}
    assert morning.photos(scenario.afternoon) == ()
    assert morning.photo(f"{scenario.afternoon}/p0.jpg") is None
    assert reader.photo(f"{scenario.afternoon}/p0.jpg") is not None
    assert [run.session_id for run in morning.resolved.runs] == [scenario.morning]
    assert morning.resolved.sessions_without_run == ()


def test_now_in_a_session_reader_is_that_sessions_last_photo(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    morning = reader.for_session(scenario.morning)

    latest = morning.counts_at(None)
    assert latest.as_of is not None
    assert latest.as_of.captured_at == scenario.morning_photo(6)
    assert latest.counts == {"cup": 1, "fork": 1, "knife": 1}
    # After the morning ended, the afternoon is not the next photo: it is out of view.
    later = morning.counts_at(scenario.afternoon_photo(1))
    assert later.status == "after_session_end"
    assert later.next_photo is None
    assert morning.photo_detections(None).photo == latest.as_of


def test_a_session_reader_leaves_the_full_reader_unchanged(
    scenario: "Scenario", reader: HistoryReader
) -> None:
    reader.for_session(scenario.morning)

    assert len(reader.sessions()) == 2


def test_a_session_reader_for_an_unknown_session_is_refused(reader: HistoryReader) -> None:
    with pytest.raises(KeyError, match="no-such-session"):
        reader.for_session("no-such-session")


# Moves ----------------------------------------------------------------------------------------


def moves_reader(scenario: "Scenario", connection: sqlite3.Connection) -> HistoryReader:
    return scenario.reader(connection, scenario.preset(tracker_version="class-count-v2"))


def test_counts_only_data_records_no_moves(reader: HistoryReader) -> None:
    page = reader.moves()

    assert not reader.records_moves
    assert (page.recorded, page.moves) == (False, ())


def test_moves_are_read_with_their_interval_and_regions(scenario: "Scenario") -> None:
    scenario.add_moving_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        reader = moves_reader(scenario, connection)
        page = reader.moves()

    assert reader.records_moves and page.recorded
    there, back = page.moves
    assert (there.session_id, there.class_name) == (scenario.moving, "fork")
    assert there.happened_after.captured_at == scenario.moving_photo(0)
    assert there.happened_by.captured_at == scenario.moving_photo(1)
    assert (there.from_region, there.to_region) == ("top left", "top left")
    assert there.distance == pytest.approx(0.18)
    assert back.happened_after.captured_at == scenario.moving_photo(2)
    assert back.happened_by.captured_at == scenario.moving_photo(3)
    assert page.moved_counts == {"fork": 2}
    assert not page.truncated


def test_moves_filtered_by_class_session_and_time(scenario: "Scenario") -> None:
    scenario.add_moving_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        reader = moves_reader(scenario, connection)

        assert reader.moves(class_name="cup").moves == ()
        assert reader.moves(class_name="cup").moved_counts == {}
        assert reader.moves(session_id=scenario.morning).moves == ()
        early = reader.moves(end=scenario.moving_photo(0)).moves
        late = reader.moves(start=scenario.moving_photo(2)).moves
        assert [m.happened_by.captured_at for m in early] == [scenario.moving_photo(1)]
        assert [m.happened_by.captured_at for m in late] == [scenario.moving_photo(3)]


def test_move_limit_counts_every_match(scenario: "Scenario") -> None:
    scenario.add_moving_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        page = moves_reader(scenario, connection).moves(limit=0)

    assert (page.moves, page.truncated, page.moved_counts) == ((), True, {"fork": 2})


def test_a_session_reader_keeps_that_sessions_moves(scenario: "Scenario") -> None:
    scenario.add_moving_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        page = moves_reader(scenario, connection).for_session(scenario.moving).moves()

    assert [m.class_name for m in page.moves] == ["fork", "fork"]


def test_counts_data_reads_each_sessions_matching_moves_run(scenario: "Scenario") -> None:
    # The console's Moves tab reads this run too: the assistant must not call these moves
    # unrecorded because the preset's own runs are counts only.
    swap = scenario.add_swap_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        reader = scenario.reader(connection)
        page = reader.moves()
        swap_only = reader.moves(session_id=swap)
        morning_only = reader.moves(session_id=scenario.morning)

    assert reader.resolved.preset.tracker_version == "class-count-v1"
    assert reader.records_moves and page.recorded
    assert sorted(m.class_name for m in page.moves) == ["cup", "fork"]
    assert {(m.session_id, m.camera) for m in page.moves} == {(swap, "fixed")}
    assert set(page.sessions_not_recorded) == {scenario.morning, scenario.afternoon}
    assert (swap_only.recorded, swap_only.sessions_not_recorded) == (True, ())
    assert (morning_only.recorded, morning_only.moves) == (False, ())
    assert morning_only.sessions_not_recorded == (scenario.morning,)


def test_moves_in_a_time_range_name_only_its_unrecorded_sessions(scenario: "Scenario") -> None:
    swap = scenario.add_swap_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        reader = scenario.reader(connection)
        swap_start = reader.photos(swap)[0].captured_at
        page = reader.moves(start=swap_start)

    assert page.recorded
    assert page.sessions_not_recorded == ()


def test_a_session_reader_keeps_only_its_moves_run(scenario: "Scenario") -> None:
    scenario.add_swap_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        morning = scenario.reader(connection).for_session(scenario.morning)

    assert not morning.records_moves
    assert morning.moves().recorded is False


@pytest.mark.parametrize(
    ("settings", "camera"),
    [
        ({"camera": "fixed", "min_move_distance": 0.08}, "fixed"),
        ({"keypoint_detector": "sift", "min_move_distance": 0.08}, "lined_up"),
    ],
)
def test_move_camera_reads_the_runs_assumption(
    settings: dict[str, str | float | int], camera: str
) -> None:
    assert move_camera(settings, 7) == camera


def test_move_camera_refuses_a_run_with_no_assumption() -> None:
    with pytest.raises(HistoryReaderError, match="moves run 7 records no camera"):
        move_camera({"min_move_distance": 0.08}, 7)


def test_moves_data_leaves_counting_sessions_without_a_run(scenario: "Scenario") -> None:
    scenario.add_moving_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        reader = moves_reader(scenario, connection)

    assert [s.session_id for s in reader.sessions()] == [scenario.moving]
    assert set(reader.resolved.sessions_without_run) == {scenario.morning, scenario.afternoon}


def test_moves_are_read_with_their_photos_and_boxes(scenario: "Scenario") -> None:
    session_id = scenario.add_swap_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        reader = scenario.reader(connection)
        found = reader.class_moves(session_id)
        photos = reader.photos(session_id)

        assert found.status == "recorded"
        assert found.settings["min_move_distance"] == 0.08
        assert sorted(move.class_name for move in found.moves) == ["cup", "fork"]
        for move in found.moves:
            assert (move.before.photo, move.after.photo) == (photos[1], photos[2])
            assert (move.before.photo_index, move.after.photo_index) == (1, 2)
            assert move.distance_long_sides == pytest.approx(0.18)
            for end in (move.before, move.after):
                boxes = reader.photo_detections_of(end.photo.frame_id)
                assert boxes is not None
                assert boxes.boxes[end.box_index].class_name == move.class_name


def test_a_session_counted_without_moves_has_none_recorded(scenario: "Scenario") -> None:
    session_id = scenario.add_swap_session(moves=False)
    with closing(open_history_readonly(scenario.path)) as connection:
        found = scenario.reader(connection).class_moves(session_id)

    assert (found.status, found.tracker_run_id, found.moves) == ("not_recorded", None, ())


def test_moves_from_other_detections_are_not_used(scenario: "Scenario") -> None:
    """A moves run at another confidence threshold counted other boxes than the run the
    preset chose, so its box numbers would point at the wrong boxes."""
    session_id = scenario.add_swap_session(min_confidence=0.5)
    with closing(open_history_readonly(scenario.path)) as connection:
        found = scenario.reader(connection).class_moves(session_id)

    assert found.status == "not_recorded"


def test_moves_of_an_uncovered_session_raise_key_error(reader: HistoryReader) -> None:
    with pytest.raises(KeyError):
        reader.class_moves("2026-01-01-0000")


def test_move_count_matches_the_listed_moves(scenario: "Scenario") -> None:
    recorded = scenario.add_swap_session()
    with closing(open_history_readonly(scenario.path)) as connection:
        reader = scenario.reader(connection)

        assert reader.move_count(recorded) == len(reader.class_moves(recorded).moves) == 2


@pytest.mark.parametrize(("min_confidence", "moves"), [(None, False), (0.5, True)])
def test_move_count_is_none_when_moves_were_not_recorded(
    scenario: "Scenario", min_confidence: float | None, moves: bool
) -> None:
    """No moves run, or one made from other detections: neither counts."""
    session_id = scenario.add_swap_session(min_confidence=min_confidence, moves=moves)
    with closing(open_history_readonly(scenario.path)) as connection:
        assert scenario.reader(connection).move_count(session_id) is None


def test_move_count_of_an_uncovered_session_raises_key_error(reader: HistoryReader) -> None:
    with pytest.raises(KeyError):
        reader.move_count("2026-01-01-0000")
