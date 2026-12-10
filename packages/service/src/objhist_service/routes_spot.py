"""`GET /spot`: how long a box of one class has been at one spot (objhist_assistant.spot_history).

The response models live here rather than in `schemas.py` so this endpoint can be read, and
changed, on its own. They are still a shared contract with the web app's zod schema in
`apps/web/lib/spot.ts`; regenerate the recorded fixtures with
`uv run python -m objhist_service.export_fixtures` after changing them.
"""

from typing import Annotated

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict

from objhist_assistant.history_reader import Photo
from objhist_assistant.spatial import place_objects
from objhist_assistant.spot_history import (
    SPOT_HISTORY_VERSION,
    SpotHistory,
    SpotNotFoundError,
    SpotSide,
    SpotStop,
    spot_history,
)

from .errors import PROBLEM_RESPONSES, ServiceError
from .routes import History
from .schemas import PhotoRef, photo_ref

MAX_BOX_INDEX = 999
"""Far more boxes than any photo has; bounds the parameter, not the photo."""

router = APIRouter(responses=PROBLEM_RESPONSES)


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class SpotPhoto(_Model):
    photo: PhotoRef
    photo_index: int
    """Zero-based position in its session, as `/snapshot`'s `photo_index`."""


class SpotSideOut(_Model):
    stop: SpotStop
    """`session_edge`: no more photos on this side. `absent`: no same-class box at the spot in
    `miss_tolerance_photos + 1` photos in a row. `alignment_failed`: the next photo could not
    be lined up with this one (the camera moved too much, or too few objects matched).
    `out_of_view`: the spot falls outside the next photo."""
    checked_through: SpotPhoto
    """The outermost photo on this side checked for the spot."""
    not_detected: list[SpotPhoto]
    """Photos past the outermost sighting, nearest first, with no same-class box at the spot.
    Only with `absent` do they show it was gone; otherwise it may still have been there."""
    lost_at: SpotPhoto | None
    """With `alignment_failed` or `out_of_view`: the photo the spot could not be followed into."""


class SpotOut(_Model):
    method: str
    """The rules' version (`spot_history.SPOT_HISTORY_VERSION`)."""
    match_distance: float
    """How close a same-class box centre must be, in units of the photo's long side."""
    miss_tolerance_photos: int
    """Missed photos in a row still bridged between two sightings."""
    photo: SpotPhoto
    """The photo asked about."""
    box: int
    """The box asked about: its index in `/snapshot`'s `objects` for this photo."""
    label: str
    """That box's label in this photo ("cup 1"); not an identity across photos."""
    class_name: str
    session_photo_count: int
    first_seen: SpotPhoto
    before_first: SpotPhoto | None
    """The photo just before `first_seen`; with `earlier.stop == "absent"` the object was put
    at the spot between the two. None when `first_seen` is the session's first photo."""
    last_seen: SpotPhoto
    after_last: SpotPhoto | None
    """The photo just after `last_seen`; with `later.stop == "absent"` it left the spot between
    the two. None when `last_seen` is the session's last photo."""
    missed: list[SpotPhoto]
    """Photos between `first_seen` and `last_seen` where the detector missed it, bridged."""
    earlier: SpotSideOut
    later: SpotSideOut


PhotoId = Annotated[str, Query(min_length=1, max_length=300, description="A frame ID.")]
BoxIndex = Annotated[
    int, Query(ge=0, le=MAX_BOX_INDEX, description="Index in `/snapshot`'s `objects`.")
]


@router.get("/spot", tags=["history"])
def spot(history: History, photo_id: PhotoId, box: BoxIndex) -> SpotOut:
    """How long a box of this class has been at this box's spot, in this photo's session.

    Same class and same place after correcting for camera movement; no identities. Each end
    is an interval between two photos, or says why the history cannot tell."""
    reader = history.reader
    found = reader.photo_detections_of(photo_id)
    if found is None:
        raise ServiceError("not-found", 404, "Photo not found", "No such photo here.")
    if box >= len(found.boxes):
        raise ServiceError(
            "not-found",
            404,
            "Box not found",
            f"This photo has {len(found.boxes)} boxes; box {box} is not one of them.",
        )
    try:
        result = spot_history(reader, photo_id, box)
    except SpotNotFoundError as error:
        raise ServiceError("not-found", 404, "Box not found", f"{error}.") from error
    placed = place_objects(list(found.boxes), found.image_width_px, found.image_height_px)
    return spot_out(result, box, placed[box].label)


def spot_out(result: SpotHistory, box: int, label: str) -> SpotOut:
    position = {photo.frame_id: index for index, photo in enumerate(result.session_photos)}

    def ref(photo: Photo) -> SpotPhoto:
        return SpotPhoto(photo=photo_ref(photo), photo_index=position[photo.frame_id])

    def optional(photo: Photo | None) -> SpotPhoto | None:
        return None if photo is None else ref(photo)

    def side(found: SpotSide) -> SpotSideOut:
        return SpotSideOut(
            stop=found.stop,
            checked_through=ref(found.checked_through),
            not_detected=[ref(p) for p in found.not_detected],
            lost_at=optional(found.lost_at),
        )

    return SpotOut(
        method=SPOT_HISTORY_VERSION,
        match_distance=result.settings.match_distance,
        miss_tolerance_photos=result.settings.miss_tolerance_photos,
        photo=ref(result.photo),
        box=box,
        label=label,
        class_name=result.class_name,
        session_photo_count=len(result.session_photos),
        first_seen=ref(result.first_seen),
        before_first=optional(result.before_first),
        last_seen=ref(result.last_seen),
        after_last=optional(result.after_last),
        missed=[ref(p) for p in result.missed],
        earlier=side(result.earlier),
        later=side(result.later),
    )
