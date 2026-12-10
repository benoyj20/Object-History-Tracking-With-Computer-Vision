"""How long a detected object of one class has been at one spot on the counter.

This is a `git blame` for a spot, not an identity: it never claims the cup in photo 4 is the
cup in photo 7, only that some box of the same class sat at the same place on the counter.
Starting from one box in one photo, it walks the session's photos backwards and forwards:

1. Each neighbouring pair of photos is lined up with `estimate_alignment` (tracking's camera
   movement estimate, a similarity transform fitted to box centres in units of the photo's
   long side), and the spot is carried into the next photo with that transform.
2. The spot is "seen" in a photo when a box of the same class has its centre within
   `SPOT_MATCH_DISTANCE` of the carried spot. The spot then moves to that box's centre, as
   the tracker follows an object's latest sighting: re-anchoring keeps small alignment errors
   from adding up over many photos into a false "not here". The cost is that an object nudged
   less than `SPOT_MATCH_DISTANCE` in every photo would be followed; that is a slow creep the
   detector cannot tell from jitter anyway.
3. A photo without such a box is a miss. Up to `SPOT_MISS_TOLERANCE_PHOTOS` misses in a row
   are bridged when the spot is seen again further out (the detector misses objects, and a
   hand can be in the way); one more in a row ends the walk on that side as "absent". A gap
   that long is never reported as "still here".

The walk on a side also stops at the session's first or last photo, when a pair of photos
cannot be lined up (the camera moved too much, or too few objects matched), and when the
carried spot falls outside the next photo. Then the history cannot tell what happened beyond
that photo, and the answer says so instead of guessing. Misses just before such a stop are
not bridged and not called "absent": they are reported as photos in which it was not
detected, which alone do not show it was gone.

Snapshots are sparse, so a start or end is an interval between two photos, never an instant:
with an "absent" stop before the first sighting, the object was put at the spot between
`before_first` and `first_seen`; with an "absent" stop after the last, it left the spot (was
moved, taken away, or hidden for several photos) between `last_seen` and `after_last`.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Literal

from objhist_assistant.history_reader import HistoryReader, Photo, PhotoDetections
from objhist_assistant.spatial import Box, PlacedObject, place_objects
from objhist_tracking.camera_alignment import (
    ALIGNMENT_INLIER_DISTANCE,
    AlignmentSettings,
    Point,
    estimate_alignment,
)

SPOT_HISTORY_VERSION = "spot-aligned-centre-v1"
"""Changes whenever the matching, tolerance, or stopping rules change."""

SPOT_MATCH_DISTANCE = ALIGNMENT_INLIER_DISTANCE
"""How close, in long-side units, a same-class box centre must be to the carried spot to count
as "at this spot". The same question the alignment asks of its inliers (did an object land
where the camera move says it should), so the same distance: below the usual spacing of
neighbouring cutlery, so a fork beside a fork is a different spot; above detector jitter and
the alignment's own residual, so a still object is not lost."""

SPOT_MISS_TOLERANCE_PHOTOS = 1
"""Photos in a row in which no box is at the spot that are still bridged as a missed detection
when it is seen again further out. With 1, a single missed photo between two sightings counts
as still here, and 2 in a row end the stay. Matches the counting tracker's rule that a change
must hold for 2 photos in a row before it is confirmed."""

SpotStop = Literal["session_edge", "absent", "alignment_failed", "out_of_view"]
"""Why the walk stopped on one side:

- `session_edge`: there are no more photos in the session on this side.
- `absent`: no same-class box at the spot in `SPOT_MISS_TOLERANCE_PHOTOS + 1` photos in a row.
- `alignment_failed`: the next photo could not be lined up with this one (the camera moved too
  much, or too few objects matched), so the spot cannot be followed into it.
- `out_of_view`: the spot, carried into the next photo, falls outside that photo.
"""


@dataclass(frozen=True)
class SpotSettings:
    match_distance: float = SPOT_MATCH_DISTANCE
    miss_tolerance_photos: int = SPOT_MISS_TOLERANCE_PHOTOS
    alignment: AlignmentSettings = field(default_factory=AlignmentSettings)

    def __post_init__(self) -> None:
        if not math.isfinite(self.match_distance) or self.match_distance <= 0:
            raise ValueError(f"match_distance {self.match_distance} must be a positive number")
        if self.miss_tolerance_photos < 0:
            raise ValueError(f"miss_tolerance_photos {self.miss_tolerance_photos} must be >= 0")


@dataclass(frozen=True)
class SpotSide:
    """What the walk found on one side (earlier or later) of the asked photo."""

    stop: SpotStop
    checked_through: Photo
    """The outermost photo on this side in which the spot was checked for a box; the asked
    photo when none further out could be."""
    not_detected: tuple[Photo, ...]
    """Photos past the outermost sighting, nearest first, with no same-class box at the spot.
    With `absent` these are the photos that show it gone; with any other stop they are fewer
    and alone do not show it was not there."""
    lost_at: Photo | None
    """With `alignment_failed` or `out_of_view`: the photo the spot could not be followed into.
    None otherwise."""


@dataclass(frozen=True)
class SpotHistory:
    photo: Photo
    """The photo the question was asked about."""
    class_name: str
    session_photos: tuple[Photo, ...]
    """Every processed photo of the photo's session, by time."""
    first_seen: Photo
    """The earliest photo, in the stretch followed, with a same-class box at the spot."""
    before_first: Photo | None
    """The session's photo just before `first_seen`; None when that is the session's first."""
    last_seen: Photo
    """The latest photo, in the stretch followed, with a same-class box at the spot."""
    after_last: Photo | None
    """The session's photo just after `last_seen`; None when that is the session's last."""
    missed: tuple[Photo, ...]
    """Photos between `first_seen` and `last_seen`, by time, in which the detector found no
    same-class box at the spot; bridged as missed detections."""
    earlier: SpotSide
    later: SpotSide
    settings: SpotSettings


class SpotNotFoundError(LookupError):
    """The photo or the box asked about does not exist."""


def spot_history(
    reader: HistoryReader, frame_id: str, box_index: int, settings: SpotSettings | None = None
) -> SpotHistory:
    """How long a box like box `box_index` of photo `frame_id` has been at its spot.

    `box_index` counts boxes in `place_objects` order (left to right), the order of the
    service's `/snapshot` objects, not the detector's order."""
    asked = reader.photo_detections_of(frame_id)
    if asked is None or asked.photo is None:
        raise SpotNotFoundError(f"no photo {frame_id} in this history")
    box = snapshot_box(asked, box_index)
    session = reader.photos(asked.photo.session_id)
    detections = [
        asked if photo == asked.photo else reader.photo_detections_of(photo.frame_id)
        for photo in session
    ]
    loaded = [found for found in detections if found is not None]
    if len(loaded) != len(session):
        # photos() and photo_detections_of() read the same snapshot of the history.
        raise SpotNotFoundError(f"a photo of session {asked.photo.session_id} has no detections")
    return trace_spot(loaded, session.index(asked.photo), box, settings or SpotSettings())


def snapshot_box(detections: PhotoDetections, box_index: int) -> Box:
    """The detector box shown at `box_index` of the photo's `place_objects` list.

    `place_objects` keeps no link to its input, so each box is placed on its own (its edges,
    centre and confidence do not depend on the other boxes) and compared with the placed
    object. Boxes equal after `place_objects` rounding are taken in detector order, which is
    how `place_objects` breaks the tie; they are the same spot either way."""
    if detections.image_width_px <= 0 or detections.image_height_px <= 0:
        raise SpotNotFoundError("the photo's size is unknown, so its boxes have no positions")
    width_px, height_px = detections.image_width_px, detections.image_height_px
    placed = place_objects(list(detections.boxes), width_px, height_px)
    if not 0 <= box_index < len(placed):
        raise SpotNotFoundError(f"no box {box_index} in this photo; it has {len(placed)}")
    wanted = _placement_key(placed[box_index])
    earlier_equal = sum(1 for p in placed[:box_index] if _placement_key(p) == wanted)
    equal = [
        box
        for box in detections.boxes
        if _placement_key(place_objects([box], width_px, height_px)[0]) == wanted
    ]
    return equal[earlier_equal]


def trace_spot(
    photos: Sequence[PhotoDetections], index: int, box: Box, settings: SpotSettings
) -> SpotHistory:
    """Walk one session's photos (by time) outwards from `photos[index]`, which shows `box`."""
    asked = photos[index]
    if asked.photo is None:
        raise ValueError("the asked photo has no photo")
    session = tuple(_photo_of(found) for found in photos)
    spot = _centre(box, asked)
    earlier = _walk(photos, index, -1, box.class_name, spot, settings)
    later = _walk(photos, index, +1, box.class_name, spot, settings)
    first, last = earlier.outermost_seen, later.outermost_seen
    return SpotHistory(
        photo=session[index],
        class_name=box.class_name,
        session_photos=session,
        first_seen=session[first],
        before_first=session[first - 1] if first > 0 else None,
        last_seen=session[last],
        after_last=session[last + 1] if last + 1 < len(session) else None,
        missed=tuple(session[i] for i in sorted(earlier.bridged + later.bridged)),
        earlier=earlier.side(session),
        later=later.side(session),
        settings=settings,
    )


@dataclass(frozen=True)
class _Walk:
    stop: SpotStop
    outermost_seen: int
    checked_through: int
    not_detected: list[int]
    bridged: list[int]
    lost_at: int | None

    def side(self, session: tuple[Photo, ...]) -> SpotSide:
        return SpotSide(
            stop=self.stop,
            checked_through=session[self.checked_through],
            not_detected=tuple(session[i] for i in self.not_detected),
            lost_at=None if self.lost_at is None else session[self.lost_at],
        )


def _walk(
    photos: Sequence[PhotoDetections],
    start: int,
    step: Literal[-1, 1],
    class_name: str,
    spot: Point,
    settings: SpotSettings,
) -> _Walk:
    current, outermost_seen = start, start
    pending: list[int] = []  # misses since the outermost sighting, nearest first
    bridged: list[int] = []

    def stopped(stop: SpotStop, lost_at: int | None = None) -> _Walk:
        return _Walk(stop, outermost_seen, current, pending, bridged, lost_at)

    while True:
        following = current + step
        if not 0 <= following < len(photos):
            return stopped("session_edge")
        here, there = photos[current], photos[following]
        if not _has_size(here) or not _has_size(there):
            return stopped("alignment_failed", following)
        alignment = estimate_alignment(_points(here), _points(there), settings.alignment)
        if alignment is None:
            return stopped("alignment_failed", following)
        spot = alignment.transform.apply(spot)
        if not _in_view(spot, there):
            return stopped("out_of_view", following)
        current = following
        match = _nearest(spot, class_name, there, settings.match_distance)
        if match is None:
            pending.append(current)
            if len(pending) > settings.miss_tolerance_photos:
                return stopped("absent")
            continue
        bridged.extend(pending)
        pending = []
        outermost_seen = current
        spot = match


def _photo_of(found: PhotoDetections) -> Photo:
    if found.photo is None:
        raise ValueError("every photo of the session must be a photo")
    return found.photo


def _has_size(found: PhotoDetections) -> bool:
    return found.image_width_px > 0 and found.image_height_px > 0


def _centre(box: Box, found: PhotoDetections) -> Point:
    """Box centre in units of the photo's long side, as the tracker's aligned positions."""
    long_side_px = max(found.image_width_px, found.image_height_px)
    return (
        (box.x_min_px + box.x_max_px) / 2 / long_side_px,
        (box.y_min_px + box.y_max_px) / 2 / long_side_px,
    )


def _points(found: PhotoDetections) -> list[tuple[str, Point]]:
    return [(box.class_name, _centre(box, found)) for box in found.boxes]


def _in_view(spot: Point, found: PhotoDetections) -> bool:
    long_side_px = max(found.image_width_px, found.image_height_px)
    x, y = spot
    return 0 <= x <= found.image_width_px / long_side_px and (
        0 <= y <= found.image_height_px / long_side_px
    )


def _nearest(
    spot: Point, class_name: str, found: PhotoDetections, match_distance: float
) -> Point | None:
    """The centre of the closest same-class box within the distance, if any."""
    centres = [_centre(box, found) for box in found.boxes if box.class_name == class_name]
    close = [(math.dist(spot, centre), centre) for centre in centres]
    within = [item for item in close if item[0] <= match_distance]
    return min(within)[1] if within else None


def _placement_key(placed: PlacedObject) -> tuple[str, float, float, float, float, float]:
    return (
        placed.class_name,
        placed.confidence,
        placed.left,
        placed.top,
        placed.right,
        placed.bottom,
    )
