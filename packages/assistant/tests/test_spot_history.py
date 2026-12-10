"""How long a box has been at its spot, on synthetic photos (no history, no images).

A scene is a few objects at known positions on a 1000 x 750 px photo; "moving the camera"
shifts every box by the same amount, which the walk must undo with the alignment.
"""

from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest

from objhist_assistant.history_reader import Photo, PhotoDetections
from objhist_assistant.spatial import Box, place_objects
from objhist_assistant.spot_history import (
    SPOT_MATCH_DISTANCE,
    SPOT_MISS_TOLERANCE_PHOTOS,
    SpotHistory,
    SpotNotFoundError,
    SpotSettings,
    snapshot_box,
    trace_spot,
)
from objhist_tracking.camera_alignment import ALIGNMENT_INLIER_DISTANCE

WIDTH_PX, HEIGHT_PX = 1000, 750
START = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
SETTINGS = SpotSettings()

# Centre positions in pixels; boxes are 40 px squares around them.
SCENE: dict[str, tuple[str, tuple[float, float]]] = {
    "cup": ("cup", (200, 200)),
    "plate": ("plate", (500, 400)),
    "glass": ("glass", (800, 150)),
    "fork": ("fork", (300, 600)),
    "knife": ("knife", (650, 600)),
}


def _box(class_name: str, centre: tuple[float, float], shift_px: float = 0.0) -> Box:
    x, y = centre[0] + shift_px, centre[1]
    return Box(class_name, 0.9, x - 20, y - 20, x + 20, y + 20)


def _photos(*contents: tuple[list[str], float]) -> list[PhotoDetections]:
    """One photo per (object names, camera shift in px), 6 minutes apart."""
    return [
        PhotoDetections(
            "within_session",
            Photo(f"s/p{index}.jpg", "s", START + index * timedelta(minutes=6)),
            None,
            WIDTH_PX,
            HEIGHT_PX,
            tuple(_box(*SCENE[name], shift_px) for name in names),
        )
        for index, (names, shift_px) in enumerate(contents)
    ]


ALL = list(SCENE)
NO_CUP = [name for name in ALL if name != "cup"]


def _trace(photos: list[PhotoDetections], index: int, name: str = "cup") -> SpotHistory:
    box = next(b for b in photos[index].boxes if b.class_name == SCENE[name][0])
    return trace_spot(photos, index, box, SETTINGS)


def _indices(history: SpotHistory, photos: tuple[Photo, ...]) -> list[int]:
    return [history.session_photos.index(photo) for photo in photos]


def test_constants_are_the_documented_ones() -> None:
    assert SPOT_MATCH_DISTANCE == ALIGNMENT_INLIER_DISTANCE
    assert SPOT_MISS_TOLERANCE_PHOTOS == 1


def test_present_throughout_reaches_both_session_edges() -> None:
    photos = _photos(*[(ALL, 0.0)] * 4)

    history = _trace(photos, 2)

    assert history.first_seen == photos[0].photo and history.before_first is None
    assert history.last_seen == photos[3].photo and history.after_last is None
    assert history.earlier.stop == history.later.stop == "session_edge"
    assert history.missed == ()
    assert history.earlier.not_detected == history.later.not_detected == ()
    assert history.earlier.checked_through == photos[0].photo


def test_asked_in_the_first_photo_has_no_earlier_photo() -> None:
    photos = _photos((ALL, 0.0), (ALL, 0.0))

    history = _trace(photos, 0)

    assert history.first_seen == history.photo == photos[0].photo
    assert history.before_first is None
    assert history.earlier.stop == "session_edge"
    assert history.earlier.checked_through == photos[0].photo


def test_placement_is_an_interval_after_two_photos_without_it() -> None:
    photos = _photos((NO_CUP, 0.0), (NO_CUP, 0.0), (ALL, 0.0), (ALL, 0.0))

    history = _trace(photos, 3)

    assert history.first_seen == photos[2].photo
    assert history.before_first == photos[1].photo
    assert history.earlier.stop == "absent"
    assert _indices(history, history.earlier.not_detected) == [1, 0]


def test_camera_shift_is_undone_by_the_alignment() -> None:
    # Each photo is 60 px (0.06 long sides) further right: more than the match distance, so
    # only the alignment can keep the cup at its spot.
    shifts = [0.0, 60.0, 120.0, 180.0]
    photos = _photos(*[(ALL, shift) for shift in shifts])

    history = _trace(photos, 3)

    assert history.first_seen == photos[0].photo
    assert history.earlier.stop == "session_edge"
    assert history.missed == ()


def test_a_single_missed_photo_is_bridged() -> None:
    photos = _photos((ALL, 0.0), (ALL, 0.0), (NO_CUP, 0.0), (ALL, 0.0), (ALL, 0.0))

    history = _trace(photos, 4)

    assert history.first_seen == photos[0].photo
    assert history.earlier.stop == "session_edge"
    assert history.missed == (photos[2].photo,)


def test_a_two_photo_gap_is_never_still_here() -> None:
    photos = _photos((ALL, 0.0), (ALL, 0.0), (NO_CUP, 0.0), (NO_CUP, 0.0), (ALL, 0.0), (ALL, 0.0))

    from_after = _trace(photos, 5)
    from_before = _trace(photos, 0)

    assert from_after.first_seen == photos[4].photo
    assert from_after.before_first == photos[3].photo
    assert from_after.earlier.stop == "absent"
    assert from_after.missed == ()
    assert from_before.last_seen == photos[1].photo
    assert from_before.after_last == photos[2].photo
    assert from_before.later.stop == "absent"
    assert _indices(from_before, from_before.later.not_detected) == [2, 3]


def test_a_miss_at_the_session_edge_is_not_called_absent() -> None:
    photos = _photos((ALL, 0.0), (ALL, 0.0), (NO_CUP, 0.0))

    history = _trace(photos, 0)

    assert history.last_seen == photos[1].photo
    assert history.after_last == photos[2].photo
    assert history.later.stop == "session_edge"
    assert history.later.not_detected == (photos[2].photo,)
    assert history.missed == ()


def test_failed_alignment_stops_instead_of_guessing() -> None:
    # Photo 1 shows only two objects: two points always fit, so they are no evidence of the
    # camera's movement, and the walk cannot go back past photo 2.
    photos = _photos((ALL, 0.0), (["cup", "plate"], 0.0), (ALL, 0.0), (ALL, 0.0))

    history = _trace(photos, 3)

    assert history.first_seen == photos[2].photo
    assert history.before_first == photos[1].photo
    assert history.earlier.stop == "alignment_failed"
    assert history.earlier.lost_at == photos[1].photo
    assert history.earlier.checked_through == photos[2].photo


def test_a_spot_carried_out_of_the_photo_stops_the_walk() -> None:
    # The camera pans 300 px right, so the cup at x=200 would be at x=-100 in the next photo
    # had it been in view; the other objects still pin down the move.
    shifted = {name: (cls, (x - 300, y)) for name, (cls, (x, y)) in SCENE.items() if x > 300}
    photos = _photos((ALL, 0.0), (ALL, 0.0))
    later = PhotoDetections(
        "within_session",
        Photo("s/p2.jpg", "s", START + timedelta(minutes=12)),
        None,
        WIDTH_PX,
        HEIGHT_PX,
        tuple(_box(cls, centre) for cls, centre in shifted.values()),
    )
    photos.append(later)

    history = _trace(photos, 1)

    assert history.last_seen == photos[1].photo
    assert history.later.stop == "out_of_view"
    assert history.later.lost_at == later.photo


def test_another_class_at_the_spot_does_not_count() -> None:
    glass_at_the_cup = _box("glass", SCENE["cup"][1])
    photos = [
        replace(photo, boxes=(*photo.boxes, glass_at_the_cup))
        for photo in _photos((NO_CUP, 0.0), (NO_CUP, 0.0))
    ] + _photos((ALL, 0.0), (ALL, 0.0), (ALL, 0.0))[2:]

    history = _trace(photos, 2)

    assert history.first_seen == photos[2].photo
    assert history.earlier.stop == "absent"


def test_snapshot_box_uses_the_snapshot_order() -> None:
    photo = _photos((ALL, 0.0))[0]
    placed = place_objects(list(photo.boxes), WIDTH_PX, HEIGHT_PX)

    for index, item in enumerate(placed):
        assert snapshot_box(photo, index).class_name == item.class_name
    # Left to right: the cup (x=200) comes before the fork (x=300).
    assert [snapshot_box(photo, i).class_name for i in range(2)] == ["cup", "fork"]


def test_snapshot_box_rejects_an_unknown_index() -> None:
    photo = _photos((ALL, 0.0))[0]

    with pytest.raises(SpotNotFoundError):
        snapshot_box(photo, len(photo.boxes))
    with pytest.raises(SpotNotFoundError):
        snapshot_box(photo, -1)


def test_settings_are_validated() -> None:
    with pytest.raises(ValueError):
        SpotSettings(match_distance=0)
    with pytest.raises(ValueError):
        SpotSettings(miss_tolerance_photos=-1)
