"""`GET /spot` over the synthetic demo history, where the camera does not move.

Morning (10 photos, 09:00-09:54, 6 minutes apart): one cup is taken away after photo 3, a
spoon is put down after photo 6, and the knife is taken away after photo 8 (photos numbered
from 1, so photo 3 has index 2).
"""

from fastapi.testclient import TestClient

MORNING = "2026-12-01-0900"
EVENING = "2026-12-01-1830"


def _photo(session: str, number: int) -> str:
    return f"{session}/{number:06d}.jpg"


def _box(client: TestClient, photo_id: str, label: str) -> int:
    """The box's index in `/snapshot`'s objects, which is what `/spot` takes."""
    objects = client.get("/snapshot", params={"photo_id": photo_id}).json()["objects"]
    return next(i for i, item in enumerate(objects) if item["label"] == label)


def _spot(client: TestClient, photo_id: str, label: str) -> dict:
    box = _box(client, photo_id, label)
    response = client.get("/spot", params={"photo_id": photo_id, "box": str(box)})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["label"] == label and body["box"] == box
    return body


def _index(value: dict | None) -> int | None:
    return None if value is None else value["photo_index"]


def test_a_cup_taken_away_after_photo_3(client: TestClient) -> None:
    body = _spot(client, _photo(MORNING, 1), "cup 2")

    assert body["class_name"] == "cup"
    assert body["session_photo_count"] == 10
    assert _index(body["first_seen"]) == 0 and body["before_first"] is None
    assert body["earlier"]["stop"] == "session_edge"
    assert _index(body["last_seen"]) == 2 and _index(body["after_last"]) == 3
    assert body["later"]["stop"] == "absent"
    assert [_index(p) for p in body["later"]["not_detected"]] == [3, 4]
    assert body["missed"] == []


def test_a_spoon_put_down_after_photo_6(client: TestClient) -> None:
    body = _spot(client, _photo(MORNING, 10), "spoon 1")

    assert _index(body["before_first"]) == 5 and _index(body["first_seen"]) == 6
    assert body["earlier"]["stop"] == "absent"
    assert body["earlier"]["not_detected"][0]["photo"]["captured_at"] == (
        "2026-12-01T09:30:00-05:00"
    )
    assert _index(body["last_seen"]) == 9 and body["after_last"] is None
    assert body["later"]["stop"] == "session_edge"


def test_a_knife_taken_away_after_photo_8(client: TestClient) -> None:
    body = _spot(client, _photo(MORNING, 4), "knife 1")

    assert _index(body["first_seen"]) == 0 and body["earlier"]["stop"] == "session_edge"
    assert _index(body["last_seen"]) == 7 and _index(body["after_last"]) == 8
    assert body["later"]["stop"] == "absent"


def test_a_cup_that_stays_reaches_both_ends_of_the_session(client: TestClient) -> None:
    body = _spot(client, _photo(MORNING, 7), "cup 1")

    assert _index(body["first_seen"]) == 0 and _index(body["last_seen"]) == 9
    assert body["earlier"]["stop"] == body["later"]["stop"] == "session_edge"
    assert body["method"] == "spot-aligned-centre-v1"
    assert body["miss_tolerance_photos"] == 1


def test_evening_session_is_answered_on_its_own(client: TestClient) -> None:
    # The second cup is put down after photo 3; the morning's photos are never consulted.
    body = _spot(client, _photo(EVENING, 6), "cup 2")

    assert body["session_photo_count"] == 6
    assert _index(body["before_first"]) == 2 and _index(body["first_seen"]) == 3
    assert body["first_seen"]["photo"]["session_id"] == EVENING


def test_unknown_photo_and_box_are_not_found(client: TestClient) -> None:
    photo = client.get("/spot", params={"photo_id": _photo(MORNING, 99), "box": "0"})
    box = client.get("/spot", params={"photo_id": _photo(MORNING, 1), "box": "6"})

    assert photo.status_code == 404 and photo.json()["type"] == "not-found"
    assert box.status_code == 404 and box.json()["title"] == "Box not found"
    assert photo.headers["content-type"].startswith("application/problem+json")


def test_invalid_parameters_are_rejected(client: TestClient) -> None:
    for params in (
        {"photo_id": _photo(MORNING, 1), "box": "-1"},
        {"photo_id": _photo(MORNING, 1), "box": "first"},
        {"photo_id": _photo(MORNING, 1)},
        {"box": "0"},
        {"photo_id": "", "box": "0"},
    ):
        response = client.get("/spot", params=params)
        assert response.status_code == 422, params
        assert response.json()["type"] == "invalid-request"
