"""Lining photos up from background keypoints, on synthetic textures and point sets."""

from datetime import UTC, datetime, timedelta

import cv2
import numpy as np
import numpy.typing as npt
import pytest
from PIL import Image

from objhist_core import BoundingBox
from objhist_tracking.class_moves import camera_moves
from objhist_tracking.keypoint_alignment import (
    IDENTITY,
    Homography,
    KeypointSettings,
    PhotoKeypoints,
    estimate_homography,
    fit_homography,
    photo_keypoints,
)
from objhist_tracking.tracker import TrackerDetection, TrackerFrame, TrackerInputError

SETTINGS = KeypointSettings()
WIDTH_PX, HEIGHT_PX = 800, 600

# A camera tilt: a little rotation, zoom, shift, and perspective, in long-side units.
TILT = np.array([[0.97, -0.05, 0.03], [0.04, 0.95, 0.02], [0.08, -0.05, 1.0]], dtype=np.float64)


def texture(seed: int = 1) -> Image.Image:
    """A counter-like random texture with corners and blobs for SIFT to find."""
    rng = np.random.default_rng(seed)
    blocks = rng.integers(0, 256, size=(HEIGHT_PX // 10, WIDTH_PX // 10), dtype=np.uint8)
    image = cv2.resize(blocks, (WIDTH_PX, HEIGHT_PX), interpolation=cv2.INTER_NEAREST)
    return Image.fromarray(cv2.GaussianBlur(image, (5, 5), 1.0)).convert("RGB")


def warp(photo: Image.Image, long_side_matrix: npt.NDArray[np.float64]) -> Image.Image:
    """The photo as seen after a camera move given in long-side units."""
    to_px = np.diag([WIDTH_PX, WIDTH_PX, 1.0])
    pixel_matrix = to_px @ long_side_matrix @ np.linalg.inv(to_px)
    warped = cv2.warpPerspective(np.asarray(photo), pixel_matrix, (WIDTH_PX, HEIGHT_PX))
    return Image.fromarray(warped)


def keypoints(
    points: npt.NDArray[np.float64], descriptors: npt.NDArray[np.float32]
) -> PhotoKeypoints:
    return PhotoKeypoints(points, descriptors, (1.0, 0.75))


def apply(
    matrix: npt.NDArray[np.float64], points: npt.NDArray[np.float64]
) -> npt.NDArray[np.float64]:
    homogeneous = np.hstack([points, np.ones((len(points), 1))]) @ matrix.T
    return homogeneous[:, :2] / homogeneous[:, 2:3]


def matched_sets(
    count: int, outliers: int, matrix: npt.NDArray[np.float64]
) -> tuple[PhotoKeypoints, PhotoKeypoints]:
    """Two keypoint sets whose descriptors match one to one; the first `outliers` matches land
    at random places instead of where `matrix` carries them."""
    rng = np.random.default_rng(7)
    points = rng.uniform([0.05, 0.05], [0.95, 0.7], size=(count, 2))
    carried = apply(matrix, points)
    carried[:outliers] = rng.uniform([0.05, 0.05], [0.95, 0.7], size=(outliers, 2))
    descriptors = rng.uniform(0, 255, size=(count, 128)).astype(np.float32)
    return keypoints(points, descriptors), keypoints(carried, descriptors)


def test_fit_recovers_an_exact_homography() -> None:
    source = np.array([[0.1, 0.1], [0.9, 0.1], [0.9, 0.7], [0.1, 0.7], [0.5, 0.4], [0.3, 0.6]])

    fitted = fit_homography(source, apply(TILT, source))

    assert fitted is not None
    np.testing.assert_allclose(fitted, TILT / TILT[2, 2], atol=1e-9)


def test_fit_refuses_collinear_points() -> None:
    source = np.array([[0.1, 0.1], [0.2, 0.2], [0.3, 0.3], [0.4, 0.4], [0.5, 0.5]])

    assert fit_homography(source, source) is None


def test_ransac_ignores_outlying_matches() -> None:
    earlier, later = matched_sets(count=60, outliers=20, matrix=TILT)

    alignment = estimate_homography(earlier, later, SETTINGS)

    assert alignment is not None
    assert (alignment.inlier_count, alignment.match_count) == (40, 60)
    np.testing.assert_allclose(alignment.transform.as_array(), TILT, atol=1e-6)


def test_ransac_is_repeatable() -> None:
    earlier, later = matched_sets(count=60, outliers=25, matrix=TILT)

    assert estimate_homography(earlier, later, SETTINGS) == estimate_homography(
        earlier, later, SETTINGS
    )


def test_too_few_agreeing_matches_cannot_be_lined_up() -> None:
    earlier, later = matched_sets(count=40, outliers=26, matrix=TILT)

    # 14 agree: below the 15 needed, and below half of the matches.
    assert estimate_homography(earlier, later, SETTINGS) is None


def test_a_minority_of_agreeing_matches_cannot_be_lined_up() -> None:
    earlier, later = matched_sets(count=100, outliers=55, matrix=TILT)

    assert estimate_homography(earlier, later, SETTINGS) is None


def test_a_mirrored_photo_is_not_a_camera_move() -> None:
    mirror = np.array([[-1.0, 0.0, 1.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]])
    earlier, later = matched_sets(count=60, outliers=0, matrix=mirror)

    assert estimate_homography(earlier, later, SETTINGS) is None


def test_a_zoom_past_the_limit_is_not_a_camera_move() -> None:
    zoom = np.diag([3.0, 3.0, 1.0])
    earlier, later = matched_sets(count=60, outliers=0, matrix=zoom)

    assert estimate_homography(earlier, later, SETTINGS) is None


def test_keypoints_inside_boxes_are_ignored() -> None:
    box = BoundingBox(x_min=200, y_min=100, x_max=600, y_max=500)

    found = photo_keypoints(texture(), [box], SETTINGS)

    pixels = found.points * WIDTH_PX
    inside = (
        (pixels[:, 0] > 202) & (pixels[:, 0] < 598) & (pixels[:, 1] > 102) & (pixels[:, 1] < 498)
    )
    assert len(found.points) > 50
    assert not inside.any()
    assert found.extent == (1.0, 0.75)


def test_photos_are_lined_up_from_their_texture() -> None:
    photo = texture()

    alignment = estimate_homography(
        photo_keypoints(photo, [], SETTINGS),
        photo_keypoints(warp(photo, TILT), [], SETTINGS),
        SETTINGS,
    )

    assert alignment is not None
    for point in [(0.3, 0.3), (0.7, 0.5), (0.5, 0.6)]:
        expected = apply(TILT, np.array([point]))[0]
        assert alignment.transform.apply(point) == pytest.approx(tuple(expected), abs=0.003)


def test_unrelated_photos_cannot_be_lined_up() -> None:
    assert (
        estimate_homography(
            photo_keypoints(texture(1), [], SETTINGS),
            photo_keypoints(texture(2), [], SETTINGS),
            SETTINGS,
        )
        is None
    )


def test_homographies_compose() -> None:
    shift = Homography(((1.0, 0.0, 0.1), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)))
    zoom = Homography(((2.0, 0.0, 0.0), (0.0, 2.0, 0.0), (0.0, 0.0, 1.0)))

    assert zoom.after(shift).apply((0.2, 0.3)) == pytest.approx((0.6, 0.6))
    assert IDENTITY.apply((0.2, 0.3)) == (0.2, 0.3)


def test_settings_are_validated() -> None:
    with pytest.raises(TrackerInputError, match="match_ratio, min_inliers"):
        KeypointSettings(match_ratio=1.5, min_inliers=3)


def frame(index: int, boxes: tuple[BoundingBox, ...] = ()) -> TrackerFrame:
    return TrackerFrame(
        f"s/f{index}.jpg",
        datetime(2026, 10, 18, 13, 30, tzinfo=UTC) + timedelta(seconds=15 * index),
        WIDTH_PX,
        HEIGHT_PX,
        tuple(TrackerDetection(index * 10 + i, "cup", 0.9, box) for i, box in enumerate(boxes)),
    )


def test_camera_moves_follow_each_photo_pair() -> None:
    photo = texture()
    photos = {"s/f0.jpg": photo, "s/f1.jpg": photo, "s/f2.jpg": texture(2)}

    moves = camera_moves([frame(0), frame(1), frame(2)], photos.__getitem__, SETTINGS)

    assert len(moves) == 2
    assert moves[0] is not None
    assert moves[0].apply((0.4, 0.4)) == pytest.approx((0.4, 0.4), abs=0.002)
    assert moves[1] is None


def test_a_photo_of_another_size_than_its_detections_is_refused() -> None:
    photos = {"s/f0.jpg": texture(), "s/f1.jpg": texture().resize((400, 300))}

    with pytest.raises(TrackerInputError, match="s/f1.jpg is 400x300 px"):
        camera_moves([frame(0), frame(1)], photos.__getitem__, SETTINGS)
