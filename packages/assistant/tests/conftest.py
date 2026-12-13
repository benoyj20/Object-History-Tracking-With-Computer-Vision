"""A small synthetic history for the assistant's tests, built with the tracking package's own
import and counting code so the tests use the real schema.

pytest runs in importlib mode, so test modules cannot import from this file; everything they
need comes through the `scenario` fixture.

Two sessions on 2026-10-18 in a -04:00 time zone, photos 15 minutes apart:

- morning (photos p0-p6, 09:30-11:00): two cups and a fork from the start; one cup is taken
  away between 10:00 (p2) and 10:15 (p3); a knife is put down between 10:30 (p4) and 10:45 (p5).
- afternoon (p0-p1, 13:30-13:45): one plate.

`add_moving_session` adds a third session counted with moves (`class-count-v2`).
"""

import sqlite3
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

import cv2
import numpy as np
import pytest
from PIL import Image

from objhist_assistant.history_reader import HistoryReader, open_history_readonly
from objhist_assistant.presets import Preset, resolve_preset
from objhist_core import BoundingBox, Detection, DetectorRun, FrameDetections, SessionDetections
from objhist_tracking.count_session import run_counter
from objhist_tracking.history_store import open_history_store
from objhist_tracking.import_detections import import_session

EASTERN = timezone(timedelta(hours=-4))
PHOTO_INTERVAL = timedelta(minutes=15)

MORNING_PHOTOS = [
    "cup cup fork",
    "cup cup fork",
    "cup cup fork",
    "cup fork",
    "cup fork",
    "cup fork knife",
    "cup fork knife",
]
AFTERNOON_PHOTOS = ["plate", "plate"]


def _session(
    session_id: str, start: datetime, photos: list[str], detector_version: str
) -> SessionDetections:
    """One photo per string of space-separated class names, `PHOTO_INTERVAL` apart. Each name
    takes the next 60 px slot from the left; '_' leaves its slot empty. A name ending in '?' is
    a weak detection (confidence 0.3)."""
    run = DetectorRun(
        version=detector_version,
        weights_sha256="0" * 64,
        class_names=("cup", "fork", "glass", "knife", "plate", "spoon"),
        confidence_threshold=0.25,
        settings={"imgsz": 1280},
        framework_version="test",
    )
    return SessionDetections(
        session_id=session_id,
        created_at=start,
        capture_time_source="exif",
        detector=run,
        frames=tuple(
            FrameDetections(
                frame_id=f"{session_id}/p{index}.jpg",
                captured_at=start + index * PHOTO_INTERVAL,
                image_width_px=1000,
                image_height_px=1000,
                detector_version=detector_version,
                detections=tuple(
                    Detection(
                        class_name=name.rstrip("?"),
                        confidence=0.3 if name.endswith("?") else 0.9,
                        box=BoundingBox(
                            x_min=10 + 60 * slot, y_min=10, x_max=50 + 60 * slot, y_max=50
                        ),
                    )
                    for slot, name in enumerate(names.split())
                    if name != "_"
                ),
            )
            for index, names in enumerate(photos)
        ),
    )


def counter_photo(seed: int) -> Image.Image:
    """A 1000 x 1000 px random texture standing in for the counter, for lining photos up; a
    different seed is a view the camera cannot be followed to."""
    blocks = np.random.default_rng(seed).integers(0, 256, size=(100, 100), dtype=np.uint8)
    image = cv2.resize(blocks, (1000, 1000), interpolation=cv2.INTER_NEAREST)
    return Image.fromarray(cv2.GaussianBlur(image, (5, 5), 1.0)).convert("RGB")


# The fork moves from slot 0 to slot 3 (180 px, 0.18 of the photo) between p0 and p1; the
# camera cannot be followed from p2 to p3, so moves there are unknown.
MOVING_PHOTOS = ["fork plate", "_ plate _ fork", "_ plate _ fork", "fork plate"]


@dataclass(frozen=True)
class Scenario:
    path: Path
    detector: str = "test-detector-000000000000-single1280"
    morning: str = "2026-10-18-0930"
    afternoon: str = "2026-10-18-1330"
    moving: str = "2026-10-18-1600"
    morning_start: datetime = datetime(2026, 10, 18, 9, 30, tzinfo=EASTERN)
    afternoon_start: datetime = datetime(2026, 10, 18, 13, 30, tzinfo=EASTERN)
    moving_start: datetime = datetime(2026, 10, 18, 16, 0, tzinfo=EASTERN)

    def morning_photo(self, index: int) -> datetime:
        return self.morning_start + index * PHOTO_INTERVAL

    def afternoon_photo(self, index: int) -> datetime:
        return self.afternoon_start + index * PHOTO_INTERVAL

    def moving_photo(self, index: int) -> datetime:
        return self.moving_start + index * PHOTO_INTERVAL

    def add_moving_session(self) -> int:
        """Import `MOVING_PHOTOS` and count them with moves; returns the run's ID."""
        last = f"{self.moving}/p{len(MOVING_PHOTOS) - 1}.jpg"
        connection = open_history_store(self.path)
        try:
            import_session(
                connection,
                _session(self.moving, self.moving_start, MOVING_PHOTOS, self.detector),
            )
            summary = run_counter(
                connection,
                self.moving,
                self.detector,
                load_photo=lambda frame_id: counter_photo(2 if frame_id == last else 1),
            )
            return summary.tracker_run_id
        finally:
            connection.close()

    def preset(self, **changes: object) -> Preset:
        values: dict[str, object] = {
            "name": "test",
            "tracker_version": "class-count-v1",
            "detector_version": self.detector,
        }
        values.update(changes)
        return Preset.model_validate(values)

    def add_session(
        self,
        session_id: str,
        start: datetime,
        photos: list[str],
        detector_version: str | None = None,
        count: bool = True,
        min_confidence: float | None = None,
    ) -> int | None:
        """Import another session and, unless `count` is False, count it; returns the
        counting run's ID."""
        version = detector_version or self.detector
        connection = open_history_store(self.path)
        try:
            import_session(connection, _session(session_id, start, photos, version))
            if not count:
                return None
            return run_counter(connection, session_id, version, min_confidence).tracker_run_id
        finally:
            connection.close()

    def count_again(self, session_id: str, min_confidence: float | None = None) -> int:
        connection = open_history_store(self.path)
        try:
            return run_counter(connection, session_id, None, min_confidence).tracker_run_id
        finally:
            connection.close()

    def reader(self, connection: sqlite3.Connection, preset: Preset | None = None) -> HistoryReader:
        return HistoryReader(connection, resolve_preset(connection, preset or self.preset()))


@pytest.fixture
def scenario(tmp_path: Path) -> Scenario:
    """The two-session history, imported and counted once each."""
    built = Scenario(tmp_path / "history.sqlite")
    built.add_session(built.morning, built.morning_start, MORNING_PHOTOS)
    built.add_session(built.afternoon, built.afternoon_start, AFTERNOON_PHOTOS)
    return built


@pytest.fixture
def readonly(scenario: Scenario) -> Iterator[sqlite3.Connection]:
    connection = open_history_readonly(scenario.path)
    yield connection
    connection.close()


@pytest.fixture
def reader(scenario: Scenario, readonly: sqlite3.Connection) -> HistoryReader:
    return scenario.reader(readonly)
