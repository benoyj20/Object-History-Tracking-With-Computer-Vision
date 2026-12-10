"""Every photo's detector boxes in one session, for the page's placement heatmap.

`GET /sessions/{session_id}/boxes` returns each photo's boxes in the same format and order as
`/snapshot` objects. With `aligned=true`, each photo's boxes are also mapped into the session's
first photo's frame, correcting for the camera moving between photos. The camera movement is
estimated from the boxes alone with the tracking package's
`objhist_tracking.camera_alignment.estimate_alignment` (a similarity transform fitted to
same-class box centres, in units of the photo's long side).

Each photo is aligned onto the last photo before it that was aligned, and that photo's own
transform carries the result on into the first photo's frame. Neighbouring photos share most
objects, so they line up reliably; aligning every photo straight onto the first one failed once
most objects had changed (2026-12-10: on a video from a still camera, fits turning the picture
upside down won with 3 same-class "matches"). Two settings stop errors from piling up along the
chain: a still camera is reported as not moving rather than fitted to detector jitter, and
rotations beyond `MAX_ALIGNMENT_ROTATION_DEGREES` are refused. When a photo does not line up with
the photo before it, it is aligned straight onto the first photo instead. A photo whose movement
cannot be estimated either way is reported as not aligned and has no mapped boxes; nothing is
guessed for it, and the next photo is aligned onto the last one that was.

These models are a contract with the web app's zod schema (apps/web/lib/session-boxes.ts).
"""

from typing import Annotated

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict

from objhist_assistant.history_reader import HistoryReader, Photo
from objhist_assistant.spatial import PlacedObject, place_objects
from objhist_tracking.camera_alignment import (
    MAX_ALIGNMENT_ROTATION_DEGREES,
    NO_MOVEMENT,
    STILL_CAMERA_DISTANCE,
    AlignmentSettings,
    SimilarityTransform,
    estimate_alignment,
)

from .errors import PROBLEM_RESPONSES, ServiceError
from .routes import History, SessionId
from .schemas import PhotoRef, SnapshotObject, photo_ref, snapshot_object

BOX_DECIMALS = 3
"""Mapped box edges are rounded like `/snapshot` boxes (objhist_assistant.spatial)."""

BOXES_ALIGNMENT = AlignmentSettings(
    max_rotation_degrees=MAX_ALIGNMENT_ROTATION_DEGREES,
    still_camera_distance=STILL_CAMERA_DISTANCE,
)
"""Alignment along the chain of photos: bounded rotation, and a still camera stays still."""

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
    max_rotation_degrees: float | None
    """None when any rotation is accepted."""
    still_camera_distance: float | None
    """Long-side units; None when the fit is always used."""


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
    """Whether the camera movement from this photo into the first photo's frame was found;
    always true for the first photo itself. None when alignment was not requested."""
    alignment_inliers: int | None
    """How many objects lined up with the photo it was aligned onto (the last aligned photo
    before it, or else the first photo); None for the first photo and for photos that were not
    aligned."""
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
    settings = BOXES_ALIGNMENT
    not_requested: dict[str, object] = {
        "aligned": None,
        "alignment_inliers": None,
        "reference_boxes": None,
    }
    alignments = _align_session(placed, settings) if aligned else [not_requested] * len(placed)
    out = []
    for index, (photo, (objects, width_px, height_px), alignment_fields) in enumerate(
        zip(photos, placed, alignments, strict=True)
    ):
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
                max_rotation_degrees=settings.max_rotation_degrees,
                still_camera_distance=settings.still_camera_distance,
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


def _align_session(placed: list[Placed], settings: AlignmentSettings) -> list[dict[str, object]]:
    """Every photo's alignment fields, in order (see the module docstring for the chain)."""
    reference = placed[0]
    objects, width_px, _ = reference
    out: list[dict[str, object]] = [
        {
            "aligned": True,
            "alignment_inliers": None,
            "reference_boxes": [
                ReferenceBox(left=p.left, top=p.top, right=p.right, bottom=p.bottom)
                for p in objects
            ],
        }
    ]
    last_aligned: tuple[Placed, SimilarityTransform] | None = (
        (reference, NO_MOVEMENT) if width_px > 0 else None
    )
    for photo in placed[1:]:
        found = _to_reference(photo, last_aligned, reference, settings)
        if found is None:
            out.append({"aligned": False, "alignment_inliers": None, "reference_boxes": None})
            continue
        transform, inliers = found
        last_aligned = (photo, transform)
        out.append(
            {
                "aligned": True,
                "alignment_inliers": inliers,
                "reference_boxes": [
                    _map_box(p, transform, photo[1:], reference[1:]) for p in photo[0]
                ],
            }
        )
    return out


def _to_reference(
    photo: Placed,
    last_aligned: tuple[Placed, SimilarityTransform] | None,
    reference: Placed,
    settings: AlignmentSettings,
) -> tuple[SimilarityTransform, int] | None:
    """The transform from `photo` into the first photo's frame, and how many objects lined up
    for it: through the last aligned photo if possible, else straight onto the first photo."""
    if photo[1] <= 0 or reference[1] <= 0:
        return None
    points = _long_side_points(photo)
    if last_aligned is not None:
        previous, previous_transform = last_aligned
        step = estimate_alignment(points, _long_side_points(previous), settings)
        if step is not None:
            return previous_transform.after(step.transform), step.inlier_count
    direct = estimate_alignment(points, _long_side_points(reference), settings)
    if direct is None:
        return None
    return direct.transform, direct.inlier_count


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
