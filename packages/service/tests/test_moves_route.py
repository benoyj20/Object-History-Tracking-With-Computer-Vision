"""`GET /sessions/{id}/moves` and `GET /move-trails` over the synthetic demo history.

Evening (6 photos, 5 minutes apart, numbered from 1): the glass is moved from the back right
to the front left after photo 4, with nothing else moving. Moves assume a fixed camera, so the
old spot drawn in photo 5 is where the glass stood in photo 4. Nothing moves in the morning.
The demo counts each session twice; the second run (`class-count-v2`) records moves.
"""

import json
import shutil
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import TYPE_CHECKING

from fastapi.testclient import TestClient

from objhist_service.demo import DemoHistory

if TYPE_CHECKING:
    # Test modules cannot import conftest at run time (importlib mode); type checkers can.
    from conftest import Service

MORNING = "2026-12-01-0900"
EVENING = "2026-12-01-1830"
POSITION_TOLERANCE = 0.001
"""Fractions of the photo: both ends are rounded to three decimals."""


def _photo(session: str, number: int) -> str:
    return f"{session}/{number:06d}.jpg"


def _with_moves_settings(demo: DemoHistory, history: Path, settings: dict[str, object]) -> None:
    """A copy of the history whose moves runs recorded `settings`."""
    shutil.copy(demo.history_path, history)
    with closing(sqlite3.connect(history)) as connection, connection:
        connection.execute(
            "UPDATE tracker_runs SET settings_json = ? WHERE tracker_version = 'class-count-v2'",
            (json.dumps(settings),),
        )


def test_the_glass_move_is_listed_with_both_photos_and_boxes(client: TestClient) -> None:
    response = client.get(f"/sessions/{EVENING}/moves")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "recorded"
    assert body["min_move_distance"] == 0.08
    assert body["camera"] == "fixed"
    (move,) = body["moves"]
    assert move["class_name"] == "glass"
    assert move["before"]["photo"]["photo_id"] == _photo(EVENING, 4)
    assert move["after"]["photo"]["photo_id"] == _photo(EVENING, 5)
    assert (move["before"]["photo_index"], move["after"]["photo_index"]) == (3, 4)
    assert move["distance_long_sides"] > 0.5


def test_move_boxes_are_the_snapshot_boxes(client: TestClient) -> None:
    (move,) = client.get(f"/sessions/{EVENING}/moves").json()["moves"]

    for end in (move["before"], move["after"]):
        objects = client.get("/snapshot", params={"photo_id": end["photo"]["photo_id"]}).json()[
            "objects"
        ]
        shown = objects[end["box"]]
        assert shown["class_name"] == "glass"
        assert shown["label"] == end["label"]
        assert shown["box"] == end["position"]


def test_a_session_where_nothing_moved_has_no_moves(client: TestClient) -> None:
    body = client.get(f"/sessions/{MORNING}/moves").json()

    assert body["status"] == "recorded"
    assert body["moves"] == []


def test_unknown_session_is_not_found(client: TestClient) -> None:
    response = client.get("/sessions/2026-01-01-0000/moves")

    assert response.status_code == 404
    assert response.json()["type"] == "not-found"


def test_without_a_moves_run_moves_are_not_recorded(
    demo: DemoHistory, tmp_path: Path, service: "Service"
) -> None:
    history = tmp_path / "history.sqlite"
    shutil.copy(demo.history_path, history)
    with closing(sqlite3.connect(history)) as connection, connection:
        connection.execute("DELETE FROM class_move_events")
        connection.execute("DELETE FROM tracker_runs WHERE tracker_version = 'class-count-v2'")
    with service.client(history_path=history) as client:
        body = client.get(f"/sessions/{EVENING}/moves").json()

    assert body == {
        "session_id": EVENING,
        "status": "not_recorded",
        "tracker_run_id": None,
        "min_move_distance": None,
        "camera": None,
        "moves": [],
    }


def test_a_run_from_before_the_fixed_camera_says_it_lined_photos_up(
    demo: DemoHistory, tmp_path: Path, service: "Service"
) -> None:
    history = tmp_path / "history.sqlite"
    _with_moves_settings(
        demo,
        history,
        {"min_move_distance": 0.08, "keypoint_detector": "sift", "min_confidence": 0.25},
    )
    with service.client(history_path=history) as client:
        body = client.get(f"/sessions/{EVENING}/moves").json()

    assert body["camera"] == "lined_up"


def test_a_run_recording_no_camera_assumption_is_refused(
    demo: DemoHistory, tmp_path: Path, service: "Service"
) -> None:
    history = tmp_path / "history.sqlite"
    _with_moves_settings(demo, history, {"min_move_distance": 0.08, "min_confidence": 0.25})
    with service.client(history_path=history) as client:
        response = client.get(f"/sessions/{EVENING}/moves")

    assert response.status_code == 500
    assert response.json()["type"] == "history-inconsistent"


def test_trail_draws_the_old_spot_where_it_stood(client: TestClient) -> None:
    (move,) = client.get(f"/sessions/{EVENING}/moves").json()["moves"]

    response = client.get("/move-trails", params={"photo_id": _photo(EVENING, 5)})

    assert response.status_code == 200, response.text
    (trail,) = response.json()["trails"]
    assert trail["move"] == move
    for edge in ("left", "top", "right", "bottom"):
        assert abs(trail["from_box"][edge] - move["before"]["position"][edge]) <= POSITION_TOLERANCE


def test_a_photo_no_move_arrived_in_has_no_trails(client: TestClient) -> None:
    body = client.get("/move-trails", params={"photo_id": _photo(EVENING, 4)}).json()

    assert body["photo"]["photo_id"] == _photo(EVENING, 4)
    assert body["trails"] == []


def test_trail_needs_no_photo_file(demo: DemoHistory, tmp_path: Path, service: "Service") -> None:
    photos = tmp_path / "sequences"
    shutil.copytree(demo.sequences_dir, photos)
    (photos / _photo(EVENING, 4)).unlink()
    with service.client(sequences_dir=photos) as client:
        (trail,) = client.get("/move-trails", params={"photo_id": _photo(EVENING, 5)}).json()[
            "trails"
        ]

    assert trail["from_box"] is not None


def test_trail_between_photos_of_different_sizes_is_not_drawn(
    demo: DemoHistory, tmp_path: Path, service: "Service"
) -> None:
    """Their pixels do not correspond, so no spot in one is a spot in the other."""
    history = tmp_path / "history.sqlite"
    shutil.copy(demo.history_path, history)
    with closing(sqlite3.connect(history)) as connection, connection:
        connection.execute(
            "UPDATE frames SET image_width_px = image_width_px * 2 WHERE frame_id = ?",
            (_photo(EVENING, 4),),
        )
    with service.client(history_path=history) as client:
        (trail,) = client.get("/move-trails", params={"photo_id": _photo(EVENING, 5)}).json()[
            "trails"
        ]

    assert trail["from_box"] is None


def test_trail_for_an_unknown_photo_is_not_found(client: TestClient) -> None:
    response = client.get("/move-trails", params={"photo_id": f"{MORNING}/999999.jpg"})

    assert response.status_code == 404
