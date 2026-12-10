"""`GET /sessions/{id}/boxes` over the synthetic demo history, and the camera-movement mapping
on synthetic boxes. The demo camera does not move, so aligned boxes match the photo's own."""

import pytest
from fastapi.testclient import TestClient

from objhist_assistant.spatial import Box, place_objects
from objhist_service.routes_boxes import Placed, _align
from objhist_tracking.camera_alignment import AlignmentSettings

MORNING = "2026-12-01-0900"
WIDTH_PX, HEIGHT_PX = 1600, 1200


def test_boxes_match_the_snapshot_of_each_photo(client: TestClient) -> None:
    response = client.get(f"/sessions/{MORNING}/boxes")

    assert response.status_code == 200
    body = response.json()
    assert body["aligned"] is False and body["alignment"] is None
    assert body["reference_photo"]["photo_id"] == f"{MORNING}/000001.jpg"
    assert [p["photo_index"] for p in body["photos"]] == list(range(10))
    seventh = body["photos"][6]
    snapshot = client.get("/snapshot", params={"photo_id": f"{MORNING}/000007.jpg"}).json()
    assert seventh["photo"] == snapshot["photo"]
    assert seventh["objects"] == snapshot["objects"]
    assert (seventh["width_px"], seventh["height_px"]) == (WIDTH_PX, HEIGHT_PX)
    for photo in body["photos"]:
        assert photo["aligned"] is None
        assert photo["alignment_inliers"] is None
        assert photo["reference_boxes"] is None


def test_aligned_boxes_of_a_still_camera_stay_put(client: TestClient) -> None:
    body = client.get(f"/sessions/{MORNING}/boxes", params={"aligned": "true"}).json()

    assert body["aligned"] is True
    assert body["alignment"] == {"inlier_distance": 0.04, "min_inliers": 3, "max_zoom": 2.0}
    first = body["photos"][0]
    assert first["aligned"] is True and first["alignment_inliers"] is None
    assert first["reference_boxes"] == [o["box"] for o in first["objects"]]
    for photo in body["photos"]:
        assert photo["aligned"] is True
        assert len(photo["reference_boxes"]) == len(photo["objects"])
        for mapped, item in zip(photo["reference_boxes"], photo["objects"], strict=True):
            for edge in ("left", "top", "right", "bottom"):
                # The demo jitters boxes by up to 4 px; nothing moves further.
                assert mapped[edge] == pytest.approx(item["box"][edge], abs=0.005)
    assert all(p["alignment_inliers"] >= 3 for p in body["photos"][1:])


def test_unknown_session_is_not_found(client: TestClient) -> None:
    response = client.get("/sessions/2020-01-01-0000/boxes")

    assert response.status_code == 404
    assert response.json()["type"] == "not-found"


def test_malformed_session_and_flag_are_rejected(client: TestClient) -> None:
    assert client.get("/sessions/-bad/boxes").status_code == 422
    assert client.get(f"/sessions/{MORNING}/boxes", params={"aligned": "maybe"}).status_code == 422


def _placed(boxes: list[tuple[str, float, float, float, float]]) -> Placed:
    return (
        place_objects([Box(name, 0.9, *edges) for name, *edges in boxes], WIDTH_PX, HEIGHT_PX),
        WIDTH_PX,
        HEIGHT_PX,
    )


REFERENCE = [
    ("cup", 200.0, 300.0, 400.0, 500.0),
    ("plate", 700.0, 400.0, 1100.0, 800.0),
    ("fork", 1300.0, 600.0, 1360.0, 1000.0),
]


def test_a_shifted_camera_is_mapped_back_onto_the_first_photo() -> None:
    shift_px = 80.0
    moved = [(name, x0 + shift_px, y0, x1 + shift_px, y1) for name, x0, y0, x1, y1 in REFERENCE]

    result = _align(1, _placed(moved), _placed(REFERENCE), AlignmentSettings())

    assert result["aligned"] is True
    assert result["alignment_inliers"] == 3
    reference = _placed(REFERENCE)[0]
    mapped = result["reference_boxes"]
    assert isinstance(mapped, list)
    # place_objects orders boxes left to right in both photos, so the order matches.
    for box, original in zip(mapped, reference, strict=True):
        assert box.left == pytest.approx(original.left, abs=0.002)
        assert box.top == pytest.approx(original.top, abs=0.002)
        assert box.right == pytest.approx(original.right, abs=0.002)
        assert box.bottom == pytest.approx(original.bottom, abs=0.002)


def test_a_photo_with_too_few_matching_objects_is_not_aligned() -> None:
    two_objects = REFERENCE[:2]

    result = _align(1, _placed(two_objects), _placed(REFERENCE), AlignmentSettings())

    assert result == {"aligned": False, "alignment_inliers": None, "reference_boxes": None}


def test_a_photo_without_a_known_size_is_not_aligned() -> None:
    result = _align(1, ((), 0, 0), _placed(REFERENCE), AlignmentSettings())

    assert result["aligned"] is False
