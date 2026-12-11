"""`GET /sessions/{id}/moves` and `GET /move-trails` over the synthetic demo history.

Evening (6 photos, 5 minutes apart, numbered from 1): the glass is moved from the back right
to the front left after photo 4, with nothing else moving. The camera does not move, so the
old spot carried into photo 5 is where the glass stood in photo 4. Nothing moves in the
morning. The demo counts each
session twice; the moves run (`class-count-v2`) lines the drawn photos up from the counter's
speckles.
"""

import shutil
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import TYPE_CHECKING

import pytest
from fastapi.testclient import TestClient

from objhist_service import routes_moves
from objhist_service.demo import DemoHistory
from objhist_service.routes_moves import _Source
from objhist_tracking.keypoint_alignment import Homography

if TYPE_CHECKING:
    # Test modules cannot import conftest at run time (importlib mode); type checkers can.
    from conftest import Service

MORNING = "2026-12-01-0900"
EVENING = "2026-12-01-1830"
POSITION_TOLERANCE = 0.01
"""Fractions of the photo; the trail is fitted to keypoints, not copied."""


def _photo(session: str, number: int) -> str:
    return f"{session}/{number:06d}.jpg"


def _move_glass_from(demo: DemoHistory, history: Path, number: int) -> None:
    """Rewrite the evening move in a copy of the history so it starts at photo `number`,
    where the glass still stood at its old spot."""
    shutil.copy(demo.history_path, history)
    with closing(sqlite3.connect(history)) as connection, connection:
        (detection,) = connection.execute(
            "SELECT b.detection_id FROM class_move_events AS m"
            " JOIN detections AS a ON a.detection_id = m.detection_before_id"
            " JOIN detections AS b ON b.detector_version = a.detector_version"
            " AND b.frame_id = ? AND b.class_name = 'glass'",
            (_photo(EVENING, number),),
        ).fetchone()
        connection.execute(
            "UPDATE class_move_events SET frame_before_id = ?, detection_before_id = ?",
            (_photo(EVENING, number), detection),
        )


def test_the_glass_move_is_listed_with_both_photos_and_boxes(client: TestClient) -> None:
    response = client.get(f"/sessions/{EVENING}/moves")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "recorded"
    assert body["min_move_distance"] == 0.08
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
        "moves": [],
    }


def test_trail_carries_the_old_spot_into_the_new_photo(client: TestClient) -> None:
    (move,) = client.get(f"/sessions/{EVENING}/moves").json()["moves"]

    response = client.get("/move-trails", params={"photo_id": _photo(EVENING, 5)})

    assert response.status_code == 200, response.text
    (trail,) = response.json()["trails"]
    assert trail["move"] == move
    assert trail["lined_up"] == "lined_up"
    for edge in ("left", "top", "right", "bottom"):
        assert abs(trail["from_box"][edge] - move["before"]["position"][edge]) < POSITION_TOLERANCE


def test_a_photo_no_move_arrived_in_has_no_trails(client: TestClient) -> None:
    body = client.get("/move-trails", params={"photo_id": _photo(EVENING, 4)}).json()

    assert body["photo"]["photo_id"] == _photo(EVENING, 4)
    assert body["trails"] == []


def test_trail_without_the_photo_file_is_not_drawn(
    demo: DemoHistory, tmp_path: Path, service: "Service"
) -> None:
    photos = tmp_path / "sequences"
    shutil.copytree(demo.sequences_dir, photos)
    (photos / _photo(EVENING, 4)).unlink()
    with service.client(sequences_dir=photos) as client:
        (trail,) = client.get("/move-trails", params={"photo_id": _photo(EVENING, 5)}).json()[
            "trails"
        ]

    assert trail["lined_up"] == "photo_unavailable"
    assert trail["from_box"] is None


def test_trail_for_an_unknown_photo_is_not_found(client: TestClient) -> None:
    response = client.get("/move-trails", params={"photo_id": f"{MORNING}/999999.jpg"})

    assert response.status_code == 404


@pytest.mark.parametrize(("start", "lined_up"), [(2, "lined_up"), (1, "not_lined_up")])
def test_trails_chain_only_a_bounded_number_of_photo_pairs(
    demo: DemoHistory,
    tmp_path: Path,
    service: "Service",
    monkeypatch: pytest.MonkeyPatch,
    start: int,
    lined_up: str,
) -> None:
    """When the two ends do not line up directly, the trail chains consecutive pairs, but
    never more than MAX_CHAIN_PHOTO_STEPS of them (here 3): photo 2 to 5 is chained, photo
    1 to 5 is refused without lining up any pair in between."""
    real_pair = routes_moves._pair
    lined: list[tuple[str, str]] = []

    def consecutive_only(earlier: _Source, later: _Source) -> Homography | None:
        first, last = int(Path(earlier.path).stem), int(Path(later.path).stem)
        lined.append((Path(earlier.path).stem, Path(later.path).stem))
        return real_pair(earlier, later) if last - first == 1 else None

    monkeypatch.setattr(routes_moves, "MAX_CHAIN_PHOTO_STEPS", 3)
    monkeypatch.setattr(routes_moves, "_pair", consecutive_only)
    history = tmp_path / "history.sqlite"
    _move_glass_from(demo, history, start)
    with service.client(history_path=history) as client:
        (trail,) = client.get("/move-trails", params={"photo_id": _photo(EVENING, 5)}).json()[
            "trails"
        ]

    assert trail["lined_up"] == lined_up
    if lined_up == "lined_up":
        assert len(lined) == 1 + 3
        for edge in ("left", "top", "right", "bottom"):
            assert (
                abs(trail["from_box"][edge] - trail["move"]["before"]["position"][edge])
                < POSITION_TOLERANCE
            )
    else:
        assert lined == [(f"{start:06d}", "000005")]
        assert trail["from_box"] is None
