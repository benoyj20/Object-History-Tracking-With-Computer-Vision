"""Lining up two photos of the counter from the counter itself: SIFT keypoints and a homography.

A handheld camera looking down at a counter shifts, turns, zooms, and tilts between photos.
Points on the countertop, a plane, are then related by a homography (a perspective
transform); a shift-rotate-zoom (`camera_alignment`) cannot model the tilt, and with only the
5 to 8 detected objects as reference points it leaves most of them unexplained.

This module instead uses the background:

1. Each photo is shrunk to `WORKING_LONG_SIDE_PX` and SIFT keypoints are found outside every
   detection box, since the objects are exactly what may have moved.
2. Keypoints are matched to their nearest neighbour in the other photo when it is clearly
   nearer than the second nearest (`MATCH_RATIO`) and the match holds both ways.
3. RANSAC repeatedly fits a homography to four random matches by the normalised direct linear
   transform (the null vector of a 2n x 9 system, from its SVD) and keeps the hypothesis that
   carries the most matches to within `KEYPOINT_INLIER_DISTANCE`. The random generator is
   seeded, so results repeat exactly. The winner is refit on all its inliers.
4. The result is refused, and the two photos treated as not lined up, when too few matches
   agree (`MIN_KEYPOINT_INLIERS`, `MIN_KEYPOINT_INLIER_FRACTION`) or the homography is not a
   plausible camera move (the photo would be flipped, folded, or zoomed past
   `MAX_ALIGNMENT_ZOOM`).

Matches off the countertop (a backsplash, a wall) lie on other planes; RANSAC follows the plane
with the most agreeing matches, which on these photos is normally the counter.

Points are in units of the photo's long side, as elsewhere in tracking, so thresholds do not
depend on the camera's resolution.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass

import cv2
import numpy as np
import numpy.typing as npt
from PIL import Image

from objhist_core import BoundingBox
from objhist_tracking.camera_alignment import MAX_ALIGNMENT_ZOOM, Point
from objhist_tracking.tracker import TrackerInputError

WORKING_LONG_SIDE_PX = 1280
"""Photos are shrunk to this long side before finding keypoints: the detector's own input size,
large enough for counter texture and fast enough for a few hundred photos."""

MAX_KEYPOINTS = 4000
"""SIFT keeps at most this many of the strongest keypoints per photo, bounding matching time."""

MATCH_RATIO = 0.75
"""A match is kept when its descriptor distance is below this fraction of the second-nearest
candidate's (Lowe's ratio test), dropping repetitive texture such as tiles that match
everywhere equally well."""

KEYPOINT_INLIER_DISTANCE = 0.004
"""How close, in long-side units, a carried keypoint must land to its match to support a
homography (about 5 px at `WORKING_LONG_SIDE_PX`). Provisional."""

MIN_KEYPOINT_INLIERS = 15
"""Matches that must agree before a homography is trusted. Four always fit exactly, so the rest
are the evidence. Close-ups of a plain counter leave little background: on the second- and
third-kitchen sessions (2026-12-11) detection boxes covered 50-85% of each photo and consecutive
photos had a median of 18-54 agreeing matches, so a minimum of 40 left most pairs unaligned.
Provisional."""

MIN_KEYPOINT_INLIER_FRACTION = 0.5
"""Share of the ratio-tested matches that must agree. With few matches, a high share is what
separates a real fit from a chance one; on all sessions measured on 2026-12-11 the accepted
pairs had a median share of 70-95%. Provisional."""

RANSAC_MAX_ITERATIONS = 2000
RANSAC_CONFIDENCE = 0.999
"""RANSAC stops early once a hypothesis this likely to be the best has been drawn, given the
best inlier share so far, and in any case after `RANSAC_MAX_ITERATIONS` draws."""

RANSAC_SEED = 0
"""Seed of RANSAC's random sampling, so a history can be regenerated exactly."""


@dataclass(frozen=True)
class KeypointSettings:
    working_long_side_px: int = WORKING_LONG_SIDE_PX
    max_keypoints: int = MAX_KEYPOINTS
    match_ratio: float = MATCH_RATIO
    inlier_distance: float = KEYPOINT_INLIER_DISTANCE
    min_inliers: int = MIN_KEYPOINT_INLIERS
    min_inlier_fraction: float = MIN_KEYPOINT_INLIER_FRACTION
    max_zoom: float = MAX_ALIGNMENT_ZOOM
    ransac_max_iterations: int = RANSAC_MAX_ITERATIONS
    ransac_confidence: float = RANSAC_CONFIDENCE
    ransac_seed: int = RANSAC_SEED

    def __post_init__(self) -> None:
        checks = {
            "working_long_side_px": self.working_long_side_px > 0,
            "max_keypoints": self.max_keypoints > 0,
            "match_ratio": 0 < self.match_ratio < 1,
            "inlier_distance": math.isfinite(self.inlier_distance) and self.inlier_distance > 0,
            "min_inliers": self.min_inliers >= 4,
            "min_inlier_fraction": 0 <= self.min_inlier_fraction <= 1,
            "max_zoom": math.isfinite(self.max_zoom) and self.max_zoom >= 1,
            "ransac_max_iterations": self.ransac_max_iterations > 0,
            "ransac_confidence": 0 < self.ransac_confidence < 1,
        }
        invalid = [name for name, ok in checks.items() if not ok]
        if invalid:
            raise TrackerInputError(f"invalid keypoint alignment settings: {', '.join(invalid)}")

    def as_record(self) -> dict[str, str | float | int]:
        return {
            "keypoint_detector": "sift",
            "keypoint_working_long_side_px": self.working_long_side_px,
            "keypoint_max_keypoints": self.max_keypoints,
            "keypoint_match_ratio": self.match_ratio,
            "keypoint_inlier_distance": self.inlier_distance,
            "keypoint_min_inliers": self.min_inliers,
            "keypoint_min_inlier_fraction": self.min_inlier_fraction,
            "keypoint_max_zoom": self.max_zoom,
            "keypoint_ransac_max_iterations": self.ransac_max_iterations,
            "keypoint_ransac_confidence": self.ransac_confidence,
            "keypoint_ransac_seed": self.ransac_seed,
        }


@dataclass(frozen=True)
class Homography:
    """Maps a point (x, y) to the perspective division of `matrix @ (x, y, 1)`."""

    matrix: tuple[tuple[float, float, float], ...]

    @staticmethod
    def from_array(array: npt.NDArray[np.float64]) -> "Homography":
        normalised = array / array[2, 2]
        return Homography(tuple(tuple(float(v) for v in row) for row in normalised))

    def as_array(self) -> npt.NDArray[np.float64]:
        return np.array(self.matrix, dtype=np.float64)

    def apply(self, point: Point) -> Point:
        (x,), (y,) = _transform(self.as_array(), np.array([point], dtype=np.float64)).T
        return (float(x), float(y))

    def after(self, first: "Homography") -> "Homography":
        """The homography that applies `first`, then this one."""
        return Homography.from_array(self.as_array() @ first.as_array())


IDENTITY = Homography(((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)))


@dataclass(frozen=True, eq=False)
class PhotoKeypoints:
    """A photo's background keypoints, in long-side units of the full photo."""

    points: npt.NDArray[np.float64]
    """Shape (n, 2)."""
    descriptors: npt.NDArray[np.float32]
    """Shape (n, 128), SIFT descriptors in the order of `points`."""
    extent: Point
    """The photo's width and height in long-side units: (1, h/w) or (w/h, 1)."""


@dataclass(frozen=True)
class KeypointAlignment:
    transform: Homography
    """Carries points of the earlier photo onto the later one."""
    inlier_count: int
    match_count: int


def photo_keypoints(
    photo: Image.Image, boxes: Sequence[BoundingBox], settings: KeypointSettings
) -> PhotoKeypoints:
    """SIFT keypoints of an upright photo, ignoring everything inside the given boxes (pixel
    coordinates of the full photo)."""
    long_side_px = max(photo.width, photo.height)
    scale = min(1.0, settings.working_long_side_px / long_side_px)
    size = (max(1, round(photo.width * scale)), max(1, round(photo.height * scale)))
    gray = np.asarray(photo.convert("L").resize(size, Image.Resampling.LANCZOS), dtype=np.uint8)
    mask = np.full(gray.shape, 255, dtype=np.uint8)
    for box in boxes:
        left, top = math.floor(box.x_min * scale), math.floor(box.y_min * scale)
        right, bottom = math.ceil(box.x_max * scale), math.ceil(box.y_max * scale)
        mask[max(0, top) : max(0, bottom), max(0, left) : max(0, right)] = 0
    sift = cv2.SIFT_create(nfeatures=settings.max_keypoints)
    keypoints, descriptors = sift.detectAndCompute(gray, mask)
    working_long_side = max(size)
    points = np.array([kp.pt for kp in keypoints], dtype=np.float64).reshape(-1, 2)
    return PhotoKeypoints(
        points=points / working_long_side,
        descriptors=(
            np.zeros((0, 128), dtype=np.float32)
            if descriptors is None
            else descriptors.astype(np.float32)
        ),
        extent=(photo.width / long_side_px, photo.height / long_side_px),
    )


def match_keypoints(
    earlier: PhotoKeypoints, later: PhotoKeypoints, match_ratio: float
) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.float64]]:
    """Corresponding points (earlier, later), each of shape (n, 2), from mutual nearest
    neighbours that pass the ratio test."""
    empty = np.zeros((0, 2), dtype=np.float64)
    if len(earlier.descriptors) < 2 or len(later.descriptors) < 2:
        return empty, empty
    matcher = cv2.BFMatcher(cv2.NORM_L2)
    forward = matcher.knnMatch(earlier.descriptors, later.descriptors, k=2)
    backward = matcher.knnMatch(later.descriptors, earlier.descriptors, k=1)
    best_back = {pair[0].queryIdx: pair[0].trainIdx for pair in backward if pair}
    pairs = [
        (best.queryIdx, best.trainIdx)
        for best, second in (m for m in forward if len(m) == 2)
        if best.distance < match_ratio * second.distance
        and best_back.get(best.trainIdx) == best.queryIdx
    ]
    if not pairs:
        return empty, empty
    earlier_index, later_index = (np.array(column) for column in zip(*pairs, strict=True))
    return earlier.points[earlier_index], later.points[later_index]


def fit_homography(
    source: npt.NDArray[np.float64], target: npt.NDArray[np.float64]
) -> npt.NDArray[np.float64] | None:
    """The least-squares homography carrying four or more `source` points onto `target`, by
    the normalised direct linear transform, or None for degenerate point sets."""
    if len(source) < 4:
        return None
    source_norm, source_points = _normalise(source)
    target_norm, target_points = _normalise(target)
    if source_norm is None or target_norm is None:
        return None
    x, y = source_points[:, 0], source_points[:, 1]
    u, v = target_points[:, 0], target_points[:, 1]
    zeros, ones = np.zeros_like(x), np.ones_like(x)
    rows = np.concatenate(
        [
            np.stack([-x, -y, -ones, zeros, zeros, zeros, u * x, u * y, u], axis=1),
            np.stack([zeros, zeros, zeros, -x, -y, -ones, v * x, v * y, v], axis=1),
        ]
    )
    _, singular_values, vt = np.linalg.svd(rows)
    # A rank below 8 (collinear points) leaves no unique null vector.
    if singular_values[7] <= 1e-9 * singular_values[0]:
        return None
    normalised = vt[-1].reshape(3, 3)
    matrix = np.linalg.inv(target_norm) @ normalised @ source_norm
    if abs(matrix[2, 2]) < 1e-12:
        return None
    return matrix / matrix[2, 2]


def estimate_homography(
    earlier: PhotoKeypoints, later: PhotoKeypoints, settings: KeypointSettings
) -> KeypointAlignment | None:
    """The camera move between two photos, or None when they cannot be lined up."""
    source, target = match_keypoints(earlier, later, settings.match_ratio)
    match_count = len(source)
    if match_count < settings.min_inliers:
        return None
    rng = np.random.default_rng(settings.ransac_seed)
    best_inliers: npt.NDArray[np.bool_] | None = None
    iterations_needed = settings.ransac_max_iterations
    iteration = 0
    while iteration < iterations_needed:
        iteration += 1
        sample = rng.choice(match_count, size=4, replace=False)
        matrix = fit_homography(source[sample], target[sample])
        if matrix is None or not _plausible(matrix, earlier.extent, settings.max_zoom):
            continue
        inliers = _inliers(matrix, source, target, settings.inlier_distance)
        if best_inliers is None or inliers.sum() > best_inliers.sum():
            best_inliers = inliers
            iterations_needed = min(
                settings.ransac_max_iterations,
                _iterations_for(inliers.mean(), settings.ransac_confidence),
            )
    if best_inliers is None:
        return None
    matrix = fit_homography(source[best_inliers], target[best_inliers])
    if matrix is None or not _plausible(matrix, earlier.extent, settings.max_zoom):
        return None
    inliers = _inliers(matrix, source, target, settings.inlier_distance)
    inlier_count = int(inliers.sum())
    if (
        inlier_count < settings.min_inliers
        or inlier_count < settings.min_inlier_fraction * match_count
    ):
        return None
    return KeypointAlignment(Homography.from_array(matrix), inlier_count, match_count)


def _normalise(
    points: npt.NDArray[np.float64],
) -> tuple[npt.NDArray[np.float64] | None, npt.NDArray[np.float64]]:
    """Hartley normalisation: centroid at the origin, mean distance from it sqrt(2)."""
    centroid = points.mean(axis=0)
    mean_distance = float(np.linalg.norm(points - centroid, axis=1).mean())
    if mean_distance <= 1e-12:
        return None, points
    scale = math.sqrt(2) / mean_distance
    matrix = np.array(
        [[scale, 0, -scale * centroid[0]], [0, scale, -scale * centroid[1]], [0, 0, 1]],
        dtype=np.float64,
    )
    return matrix, (points - centroid) * scale


def _transform(
    matrix: npt.NDArray[np.float64], points: npt.NDArray[np.float64]
) -> npt.NDArray[np.float64]:
    homogeneous = np.hstack([points, np.ones((len(points), 1))]) @ matrix.T
    return homogeneous[:, :2] / homogeneous[:, 2:3]


def _inliers(
    matrix: npt.NDArray[np.float64],
    source: npt.NDArray[np.float64],
    target: npt.NDArray[np.float64],
    inlier_distance: float,
) -> npt.NDArray[np.bool_]:
    with np.errstate(divide="ignore", invalid="ignore"):
        errors = np.linalg.norm(_transform(matrix, source) - target, axis=1)
    return np.nan_to_num(errors, nan=np.inf) < inlier_distance


def _plausible(matrix: npt.NDArray[np.float64], extent: Point, max_zoom: float) -> bool:
    """Whether the homography could be a camera move: the photo's corners stay in front of the
    camera, keep their order (no flip or fold), and its area changes by at most `max_zoom`
    squared."""
    width, height = extent
    corners = np.array([[0, 0], [width, 0], [width, height], [0, height]], dtype=np.float64)
    depths = np.hstack([corners, np.ones((4, 1))]) @ matrix[2]
    if np.any(depths <= 0):
        return False
    mapped = _transform(matrix, corners)
    edges = np.roll(mapped, -1, axis=0) - mapped
    turns = (
        edges[:, 0] * np.roll(edges, -1, axis=0)[:, 1]
        - edges[:, 1] * np.roll(edges, -1, axis=0)[:, 0]
    )
    if not np.all(turns > 0):
        return False
    area = 0.5 * float(
        np.sum(mapped[:, 0] * np.roll(mapped, -1, axis=0)[:, 1])
        - np.sum(mapped[:, 1] * np.roll(mapped, -1, axis=0)[:, 0])
    )
    area_ratio = area / (width * height)
    return 1 / max_zoom**2 <= area_ratio <= max_zoom**2


def _iterations_for(inlier_share: float, confidence: float) -> int:
    """Draws needed to pick four inliers at least once with the given confidence."""
    all_inliers = inlier_share**4
    if all_inliers >= 1:
        return 1
    if all_inliers <= 0:
        return 2**31
    return math.ceil(math.log(1 - confidence) / math.log(1 - all_inliers))
