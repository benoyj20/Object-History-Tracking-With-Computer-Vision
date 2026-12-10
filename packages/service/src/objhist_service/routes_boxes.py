"""Every photo's detector boxes in one session, for the page's placement heatmap.

`GET /sessions/{session_id}/boxes` returns each photo's boxes in the same format and order as
`/snapshot` objects. With `aligned=true`, each photo's boxes are also mapped into the session's
first photo's frame, correcting for the handheld camera moving between photos. The camera
movement is estimated from the boxes alone with the tracking package's
`objhist_tracking.camera_alignment.estimate_alignment` (a similarity transform fitted to
same-class box centres, in units of the photo's long side), directly from each photo onto the
first photo rather than chained through the photos in between, so errors do not accumulate.
A photo whose movement cannot be estimated (too few objects line up) is reported as not aligned
and has no mapped boxes; nothing is guessed for it.

These models are a contract with the web app's zod schema (apps/web/lib/session-boxes.ts).
"""

from typing import Annotated

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict

from objhist_assistant.history_reader import HistoryReader, Photo
from objhist_assistant.spatial import PlacedObject, place_objects
from objhist_tracking.camera_alignment import (
    AlignmentSettings,
    SimilarityTransform,
    estimate_alignment,
)

from .errors import PROBLEM_RESPONSES, ServiceError
from .routes import History, SessionId
from .schemas import PhotoRef, SnapshotObject, photo_ref, snapshot_object

BOX_DECIMALS = 3
"""Mapped box edges are rounded like `/snapshot` boxes (objhist_assistant.spatial)."""

router = APIRouter(responses=PROBLEM_RESPONSES)


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class ReferenceBox(_Model):
    """Box edges in the first photo's frame, as fractions of its width and height. Not clipped:
    a value outside 0-1 means the box lay (partly) outside the first photo's view. The mapped
    box stays axis-aligned: its centre is moved by the camera transform and its size scaled by
    the transform's zoom, ignoring the (small) rotation of a handheld camera."""

    left: float
    top: float
    right: float
    bottom: float


class AlignmentUsed(_Model):
    """The camera-alignment thresholds this response was computed with
    (objhist_tracking.camera_alignment)."""

    inlier_distance: float
    """Long-side units."""
    min_inliers: int
    max_zoom: float


class PhotoBoxes(_Model):
    photo: PhotoRef
    photo_index: int
    """Zero-based position in the session."""
    width_px: int
    height_px: int
    """0 when the history does not know the photo's size; it then has no boxes, as in
    `/snapshot`."""
    objects: list[SnapshotObject]
    """The detector's boxes in this photo, exactly as `/snapshot` gives them."""
    aligned: bool | None
    """Whether the camera movement from this photo onto the first photo was found; always
    true for the first photo itself. None when alignment was not requested."""
    alignment_inliers: int | None
    """How many objects lined up to support the alignment; None for the first photo and for
    photos that were not aligned."""
    reference_boxes: list[ReferenceBox] | None
    """`objects`' boxes in the first photo's frame, in the same order; None when this photo
    was not aligned or alignment was not requested."""


class SessionBoxesOut(_Model):
    session_id: str
    aligned: bool
    """Whether alignment to the first photo was requested."""
    reference_photo: PhotoRef
    """The session's first photo, whose frame `reference_boxes` are in."""
    alignment: AlignmentUsed | None
    """The thresholds used when alignment was requested."""
    photos: list[PhotoBoxes]


@router.get("/sessions/{session_id}/boxes", tags=["history"])
def session_boxes(
    session_id: SessionId,
    history: History,
    aligned: Annotated[
        bool, Query(description="Also map every photo's boxes into the first photo's frame.")
    ] = False,
) -> SessionBoxesOut:
    """The detector's boxes in every photo of a session, as fractions of each photo, in the
    same format and order as `/snapshot` objects. One photo's boxes can miss or double
    objects."""
    reader = history.reader
    photos = reader.photos(session_id)
    if not photos:
        raise ServiceError(
            "not-found", 404, "Session not found", f"No session {session_id} in this history."
        )
    placed = [_placed(reader, photo) for photo in photos]
    settings = AlignmentSettings()
    reference = placed[0]
    out = []
    for index, (photo, (objects, width_px, height_px)) in enumerate(
        zip(photos, placed, strict=True)
    ):
        alignment_fields: dict[str, object] = {
            "aligned": None,
            "alignment_inliers": None,
            "reference_boxes": None,
        }
        if aligned:
            alignment_fields = _align(index, (objects, width_px, height_px), reference, settings)
        out.append(
            PhotoBoxes.model_validate(
                {
                    "photo": photo_ref(photo),
                    "photo_index": index,
                    "width_px": width_px,
                    "height_px": height_px,
                    "objects": [snapshot_object(p) for p in objects],
                    **alignment_fields,
                }
            )
        )
    return SessionBoxesOut(
        session_id=session_id,
        aligned=aligned,
        reference_photo=photo_ref(photos[0]),
        alignment=(
            AlignmentUsed(
                inlier_distance=settings.inlier_distance,
                min_inliers=settings.min_inliers,
                max_zoom=settings.max_zoom,
            )
            if aligned
            else None
        ),
        photos=out,
    )


Placed = tuple[tuple[PlacedObject, ...], int, int]
"""One photo's placed boxes and its size in pixels."""


def _placed(reader: HistoryReader, photo: Photo) -> Placed:
    found = reader.photo_detections_of(photo.frame_id)
    if found is None:
        # `photos()` lists only photos the reader knows, so this is a broken invariant.
        raise ServiceError(
            "history-unavailable", 503, "History inconsistent", f"{photo.frame_id} vanished."
        )
    width_px, height_px = found.image_width_px, found.image_height_px
    if width_px <= 0 or height_px <= 0:
        return (), 0, 0
    return place_objects(list(found.boxes), width_px, height_px), width_px, height_px


def _long_side_points(placed: Placed) -> list[tuple[str, tuple[float, float]]]:
    """Box centres in units of the photo's long side, as `estimate_alignment` expects."""
    objects, width_px, height_px = placed
    long_side_px = max(width_px, height_px)
    return [
        (
            p.class_name,
            (p.centre_x * width_px / long_side_px, p.centre_y * height_px / long_side_px),
        )
        for p in objects
    ]


def _align(
    index: int, placed: Placed, reference: Placed, settings: AlignmentSettings
) -> dict[str, object]:
    objects, width_px, height_px = placed
    if index == 0:
        return {
            "aligned": True,
            "alignment_inliers": None,
            "reference_boxes": [
                ReferenceBox(left=p.left, top=p.top, right=p.right, bottom=p.bottom)
                for p in objects
            ],
        }
    not_aligned = {"aligned": False, "alignment_inliers": None, "reference_boxes": None}
    if width_px <= 0 or reference[1] <= 0:
        return not_aligned
    found = estimate_alignment(_long_side_points(placed), _long_side_points(reference), settings)
    if found is None:
        return not_aligned
    return {
        "aligned": True,
        "alignment_inliers": found.inlier_count,
        "reference_boxes": [
            _map_box(p, found.transform, (width_px, height_px), reference[1:]) for p in objects
        ],
    }


def _map_box(
    box: PlacedObject,
    transform: SimilarityTransform,
    size_px: tuple[int, int],
    reference_size_px: tuple[int, int],
) -> ReferenceBox:
    """Carry one box from its photo's fractions into the reference photo's fractions."""
    width_px, height_px = size_px
    long_side_px = max(size_px)
    reference_width_px, reference_height_px = reference_size_px
    reference_long_side_px = max(reference_size_px)
    # Fractions of this photo -> long-side units -> moved -> fractions of the reference.
    scale_x = width_px / long_side_px
    scale_y = height_px / long_side_px
    centre_x, centre_y = transform.apply((box.centre_x * scale_x, box.centre_y * scale_y))
    half_width = (box.right - box.left) * scale_x * transform.scale / 2
    half_height = (box.bottom - box.top) * scale_y * transform.scale / 2
    to_x = reference_long_side_px / reference_width_px
    to_y = reference_long_side_px / reference_height_px
    return ReferenceBox(
        left=round((centre_x - half_width) * to_x, BOX_DECIMALS),
        top=round((centre_y - half_height) * to_y, BOX_DECIMALS),
        right=round((centre_x + half_width) * to_x, BOX_DECIMALS),
        bottom=round((centre_y + half_height) * to_y, BOX_DECIMALS),
    )
