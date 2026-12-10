"""Estimating how the handheld camera moved between photos, from the detected boxes alone.

The counter is roughly a plane, and most objects stay put between photos, so the same
transform carries most tracked objects' positions onto the new photo's boxes. This module
fits a similarity transform (shift, rotation, uniform zoom) to box centres:

1. Candidate correspondences are all pairs of a tracked object and a new box of the same class.
2. Every two candidates with distinct points define a transform. Each is scored by how many
   objects it carries to within `inlier_distance` of a distinct same-class box. Trying every
   hypothesis instead of a random sample (RANSAC) keeps results repeatable; with 5 to 8
   objects per photo there are at most a few thousand hypotheses.
3. The best hypothesis is refit by least squares (Umeyama) on its inliers.
4. Optionally (`still_camera_distance`), "no movement" replaces the fit when it lines up as many
   objects with only detector jitter between them.

Hypotheses with an implausible zoom are skipped, and, if `max_rotation_degrees` is set, those
turning the picture further than that.

Objects that were really added, removed, or moved do not line up and so do not bend the
estimate. A similarity transform does not model perspective (tilting the camera); that needs
four or more well-spread points per photo, which a few objects rarely give reliably.

Positions are in units of the photo's long side, so a rotation does not distort them.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from itertools import combinations

import numpy as np
import numpy.typing as npt

ALIGNMENT_INLIER_DISTANCE = 0.04
"""How close, in long-side units, a carried-over object must land to a box to support a
transform. Provisional: below the usual spacing of neighbouring cutlery, above detector jitter."""

MIN_ALIGNMENT_INLIERS = 3
"""Objects that must line up before a transform is trusted. Two points always fit exactly,
so two are no evidence at all."""

MAX_ALIGNMENT_ZOOM = 2.0
"""Largest zoom in or out between consecutive photos accepted as camera movement."""

MAX_ALIGNMENT_ROTATION_DEGREES = 45.0
"""A bound on the camera's rotation between two photos of a counter, for callers that opt in
(`AlignmentSettings.max_rotation_degrees`). Without one, three same-class objects can "line up"
under a picture turned upside down once most of the counter has changed (found 2026-12-10 on a
video session from a still camera: fits of about 180 degrees won with 3 inliers). Provisional."""

STILL_CAMERA_DISTANCE = 0.01
"""How close, on average in long-side units, the boxes of two photos must already be for "the
camera did not move" to be preferred over a fitted transform, for callers that opt in
(`AlignmentSettings.still_camera_distance`). Fitting to a still camera's detector jitter gives
small spurious zooms and shifts, which add up when photos are aligned one after another.
Measured 2026-12-10 over consecutive photo pairs where "no movement" lines up as many objects
as the fit: the video session from a camera on a stand had a median of 0.003; the handheld
photo sessions, whose camera really moves slightly, medians of 0.012-0.031. Provisional."""

Point = tuple[float, float]
Points = npt.NDArray[np.float64]


@dataclass(frozen=True)
class AlignmentSettings:
    inlier_distance: float = ALIGNMENT_INLIER_DISTANCE
    min_inliers: int = MIN_ALIGNMENT_INLIERS
    max_zoom: float = MAX_ALIGNMENT_ZOOM
    max_rotation_degrees: float | None = None
    """Largest rotation either way accepted as camera movement; None accepts any."""
    still_camera_distance: float | None = None
    """When set, "no movement" is reported instead of the fit if it lines up at least as many
    objects and their mean distance is at most this; None always reports the fit."""

    def __post_init__(self) -> None:
        if not math.isfinite(self.inlier_distance) or self.inlier_distance <= 0:
            raise ValueError(f"inlier_distance {self.inlier_distance} must be a positive number")
        if self.min_inliers < 2:
            raise ValueError(f"min_inliers {self.min_inliers} must be at least 2")
        if not math.isfinite(self.max_zoom) or self.max_zoom < 1:
            raise ValueError(f"max_zoom {self.max_zoom} must be 1 or more")
        if self.max_rotation_degrees is not None and not 0 < self.max_rotation_degrees <= 180:
            raise ValueError(
                f"max_rotation_degrees {self.max_rotation_degrees} must be above 0 and at most 180"
            )
        if (
            self.still_camera_distance is not None
            and not 0 < self.still_camera_distance <= self.inlier_distance
        ):
            raise ValueError(
                f"still_camera_distance {self.still_camera_distance} must be above 0 and at most "
                f"inlier_distance {self.inlier_distance}"
            )


@dataclass(frozen=True)
class SimilarityTransform:
    """Maps a point p to `scale * R(rotation) @ p + (shift_x, shift_y)`."""

    scale: float
    rotation_radians: float
    shift_x: float
    shift_y: float

    def apply(self, point: Point) -> Point:
        cos, sin = math.cos(self.rotation_radians), math.sin(self.rotation_radians)
        x, y = point
        return (
            self.scale * (cos * x - sin * y) + self.shift_x,
            self.scale * (sin * x + cos * y) + self.shift_y,
        )

    def after(self, first: "SimilarityTransform") -> "SimilarityTransform":
        """The transform that applies `first`, then this one."""
        shift_x, shift_y = self.apply((first.shift_x, first.shift_y))
        return SimilarityTransform(
            scale=self.scale * first.scale,
            rotation_radians=math.remainder(
                self.rotation_radians + first.rotation_radians, math.tau
            ),
            shift_x=shift_x,
            shift_y=shift_y,
        )


NO_MOVEMENT = SimilarityTransform(scale=1.0, rotation_radians=0.0, shift_x=0.0, shift_y=0.0)


@dataclass(frozen=True)
class Alignment:
    transform: SimilarityTransform
    inlier_count: int


def estimate_alignment(
    source: Sequence[tuple[str, Point]],
    target: Sequence[tuple[str, Point]],
    settings: AlignmentSettings,
) -> Alignment | None:
    """The camera movement carrying `source` (class, position) onto `target`, or None when
    too few objects line up or the zoom is implausible."""
    candidates = [
        (s, t)
        for s, (source_class, _) in enumerate(source)
        for t, (target_class, _) in enumerate(target)
        if source_class == target_class
    ]
    best: tuple[int, float, list[tuple[int, int]]] | None = None
    for (s1, t1), (s2, t2) in combinations(candidates, 2):
        if s1 == s2 or t1 == t2:
            continue
        transform = fit_similarity(
            np.array([source[s1][1], source[s2][1]]), np.array([target[t1][1], target[t2][1]])
        )
        if transform is None or not _plausible(transform, settings):
            continue
        inliers, residual = _inliers(transform, source, target, settings.inlier_distance)
        if best is None or (len(inliers), -residual) > (len(best[2]), -best[1]):
            best = (len(inliers), residual, inliers)
    if best is None or best[0] < settings.min_inliers:
        return None
    pairs = best[2]
    refined = fit_similarity(
        np.array([source[s][1] for s, _ in pairs]), np.array([target[t][1] for _, t in pairs])
    )
    if refined is None or not _plausible(refined, settings):
        return None
    inliers, _ = _inliers(refined, source, target, settings.inlier_distance)
    if len(inliers) < settings.min_inliers:
        return None
    if settings.still_camera_distance is not None:
        still, still_total = _inliers(NO_MOVEMENT, source, target, settings.inlier_distance)
        if (
            len(still) >= len(inliers)
            and still_total / len(still) <= settings.still_camera_distance
        ):
            return Alignment(NO_MOVEMENT, len(still))
    return Alignment(refined, len(inliers))


def fit_similarity(source: Points, target: Points) -> SimilarityTransform | None:
    """Least-squares similarity transform (Umeyama, without reflection) from at least two
    corresponding points; None when the source points coincide."""
    source_mean, target_mean = source.mean(axis=0), target.mean(axis=0)
    source_centred, target_centred = source - source_mean, target - target_mean
    source_variance = float((source_centred**2).sum() / len(source))
    if source_variance < 1e-12:
        return None
    covariance = target_centred.T @ source_centred / len(source)
    u, singular_values, vt = np.linalg.svd(covariance)
    reflection = np.diag([1.0, float(np.sign(np.linalg.det(u) * np.linalg.det(vt)) or 1.0)])
    rotation = u @ reflection @ vt
    scale = float(np.trace(np.diag(singular_values) @ reflection) / source_variance)
    shift = target_mean - scale * rotation @ source_mean
    return SimilarityTransform(
        scale=scale,
        rotation_radians=math.atan2(rotation[1, 0], rotation[0, 0]),
        shift_x=float(shift[0]),
        shift_y=float(shift[1]),
    )


def _plausible(transform: SimilarityTransform, settings: AlignmentSettings) -> bool:
    if not 1 / settings.max_zoom <= transform.scale <= settings.max_zoom:
        return False
    return (
        settings.max_rotation_degrees is None
        or abs(math.degrees(transform.rotation_radians)) <= settings.max_rotation_degrees
    )


def _inliers(
    transform: SimilarityTransform,
    source: Sequence[tuple[str, Point]],
    target: Sequence[tuple[str, Point]],
    inlier_distance: float,
) -> tuple[list[tuple[int, int]], float]:
    """Source-target pairs within the distance, one-to-one, closest first; and their total
    distance, which breaks ties between hypotheses with as many inliers."""
    moved = [transform.apply(point) for _, point in source]
    close = sorted(
        (math.dist(moved[s], target_point), s, t)
        for s, (source_class, _) in enumerate(source)
        for t, (target_class, target_point) in enumerate(target)
        if source_class == target_class and math.dist(moved[s], target_point) <= inlier_distance
    )
    used_source: set[int] = set()
    used_target: set[int] = set()
    pairs: list[tuple[int, int]] = []
    total = 0.0
    for distance, s, t in close:
        if s in used_source or t in used_target:
            continue
        used_source.add(s)
        used_target.add(t)
        pairs.append((s, t))
        total += distance
    return pairs, total
