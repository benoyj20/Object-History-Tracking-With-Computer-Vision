"""Uploading a video and turning it into a session. The frame search and the detector are
replaced by a scripted runner (no video decoding, no model); the history steps run the real
import and counting commands in-process, on a fresh copy of the synthetic demo history."""

import json
import sys
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import TextIO

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from objhist_service.demo import (
    DEMO_DETECTOR_VERSION,
    MORNING,
    DemoHistory,
    DemoSession,
    _detections,
    _filename,
    build_demo,
    draw_photo,
)
from objhist_service.settings import ServiceSettings
from objhist_service.videos import NO_START_TIME_EXIT_CODE, run_command
from objhist_tracking import count_session, import_detections

SESSION_ID = "video-2026-12-09-143005"
STARTED = datetime(2026, 12, 9, 14, 30, 5, tzinfo=timezone(timedelta(hours=-5)))
VIDEO_BYTES = b"\x00\x00\x00\x18ftypmp42" + bytes(100_000)
"""Bigger than the service's 16 KiB limit for other requests."""
PHOTOS = (MORNING, (*MORNING, "spoon"), (*MORNING, "spoon"))
MOVED_BEFORE = (True, True, False)
"""Per frame, whether the picture moved just before it: the spoon is put down in the moving
gap before the second frame, and nothing moves before the third."""


@dataclass
class ScriptedPipeline:
    """Stands in for the child processes: writes what each step would write."""

    sessions_dir: Path
    detections_dir: Path
    detector_version: str = DEMO_DETECTOR_VERSION
    frames_error: str | None = None
    frames_exit_code: int = 1
    write_motion: bool = True
    moves_exit_code: int | None = None
    """Set to make the `--moves` counting run fail with this exit code."""
    hold: threading.Event | None = None
    calls: list[list[str]] = field(default_factory=list)

    def __call__(
        self,
        args: list[str],
        *,
        timeout_seconds: float,
        on_line: Callable[[str], None],
        log: TextIO,
    ) -> tuple[int, str]:
        assert args[0] == sys.executable and args[1] == "-m"
        assert timeout_seconds > 0
        self.calls.append(args)
        module, rest = args[2], args[3:]
        if module == "objhist_detection.video_frames":
            if self.hold is not None:
                self.hold.wait(10)
            if self.frames_error is not None:
                return self.frames_exit_code, f"error: {self.frames_error}"
            session_dir = self.sessions_dir / SESSION_ID
            session_dir.mkdir(parents=True)
            rows = ["filename,captured_at"]
            for index, names in enumerate(PHOTOS):
                draw_photo(names, seed=index).save(session_dir / _filename(index), "JPEG")
                rows.append(
                    f"{_filename(index)},{(STARTED + timedelta(seconds=5 * index)).isoformat()}"
                )
            (session_dir / "manifest.csv").write_text("\n".join(rows) + "\n", encoding="utf-8")
            if self.write_motion:
                motion = ["filename,after_motion"] + [
                    f"{_filename(index)},{int(moved)}" for index, moved in enumerate(MOVED_BEFORE)
                ]
                (session_dir / "motion.csv").write_text("\n".join(motion) + "\n", encoding="utf-8")
            on_line("progress 0 15")
            on_line("progress 14 15")
            result = {
                "session_id": SESSION_ID,
                "frame_count": 3,
                "video_seconds": 15.0,
                "started_at": STARTED.isoformat(),
                "start_time_source": "apple-creationdate",
            }
            on_line(f"result {json.dumps(result)}")
            return 0, ""
        if module == "objhist_detection.detect":
            session = _detections(DemoSession(SESSION_ID, STARTED, timedelta(seconds=5), PHOTOS))
            session = session.model_copy(update={"capture_time_source": "manifest"})
            out = self.detections_dir / self.detector_version / f"{SESSION_ID}.json"
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(session.model_dump_json(), encoding="utf-8")
            return 0, ""
        if module == "objhist_tracking.import_detections":
            return import_detections.main(rest), ""
        if module == "objhist_tracking.count_session":
            if "--moves" in rest and self.moves_exit_code is not None:
                return self.moves_exit_code, "error: photo cannot be read"
            return count_session.main(rest), ""
        raise AssertionError(f"unexpected step {module}")


@dataclass
class VideoService:
    client: TestClient
    pipeline: ScriptedPipeline
    data_dir: Path
    demo: DemoHistory

    def upload(self, body: bytes = VIDEO_BYTES, **params: str) -> dict[str, object]:
        response = self.client.post(
            "/videos",
            params={"filename": "IMG_0420.MOV", **params},
            content=body,
            headers={"content-type": "video/quicktime"},
        )
        assert response.status_code == 202, response.text
        return response.json()

    def finish(self, job_id: str) -> dict[str, object]:
        assert self.client.app.state.service.videos.wait_idle(20)
        return self.client.get(f"/videos/{job_id}").json()


@pytest.fixture
def videos(service, tmp_path: Path) -> VideoService:
    demo = build_demo(tmp_path / "fresh-demo", images=False)
    data_dir = tmp_path / "data"
    pipeline = ScriptedPipeline(
        sessions_dir=data_dir / "raw" / "video-sessions",
        detections_dir=data_dir / "interim" / "detections-video",
    )
    service.demo = demo
    client = service.client(video_runner=pipeline, sequences_dir=demo.sequences_dir)
    with client:
        yield VideoService(client, pipeline, data_dir, demo)


def test_an_uploaded_video_becomes_a_session_without_a_restart(videos: VideoService) -> None:
    before = videos.client.get("/sessions").json()["sessions"]
    assert all(s["session_id"] != SESSION_ID for s in before)

    job = videos.upload()
    assert job["stage"] in ("finding_frames", "detecting", "saving", "done")
    done = videos.finish(str(job["job_id"]))

    assert done["stage"] == "done", done
    assert done["session_id"] == SESSION_ID
    assert done["frame_count"] == 3
    assert done["video_seconds"] == 15
    assert done["start_time_source"] == "apple-creationdate"
    assert done["uploaded_bytes"] == len(VIDEO_BYTES)
    sessions = videos.client.get("/sessions").json()["sessions"]
    assert SESSION_ID in [s["session_id"] for s in sessions]
    events = videos.client.get("/events", params={"session_id": SESSION_ID}).json()["events"]
    changes = [(e["class_name"], e["change"]) for e in events]
    assert ("spoon", "added") in changes
    assert all(change != "removed" for _, change in changes)
    photo = videos.client.get(f"/photos/{SESSION_ID}/{_filename(0)}", params={"size": "640"})
    assert photo.status_code == 200
    assert photo.headers["content-type"] == "image/webp"
    assert list((videos.data_dir / "uploads" / "videos" / str(job["job_id"])).iterdir())
    assert len(list(videos.demo.history_path.parent.glob("backups/history-*.sqlite"))) == 1


def test_the_pipeline_runs_the_served_detector_on_the_video_folder(
    videos: VideoService,
) -> None:
    videos.finish(str(videos.upload(started_at=STARTED.isoformat())["job_id"]))

    frames, detect, imported, counted, moved = videos.pipeline.calls
    assert "--started-at" in frames and STARTED.isoformat() in frames
    # Unset, the frame picker keeps its own still limit.
    assert "--still-motion-share" not in frames
    assert detect[detect.index("--session") + 1] == SESSION_ID
    assert "--no-tiled" in detect
    assert detect[detect.index("--sequences-dir") + 1].endswith("video-sessions")
    assert counted[counted.index("--detector") + 1] == DEMO_DETECTOR_VERSION
    assert "--moves" not in counted
    # The moves run reads the same detections, and lines up the video's own frames.
    assert moved[: len(counted) - 2] == counted[:-2]
    assert "--moves" in moved
    assert moved[moved.index("--sequences-dir") + 1].endswith("video-sessions")
    assert imported[-2:] == ["--history", str(videos.demo.history_path)]


def test_a_configured_still_limit_is_passed_to_the_frame_picker(service, tmp_path: Path) -> None:
    demo = build_demo(tmp_path / "fresh-demo", images=False)
    data_dir = tmp_path / "data"
    pipeline = ScriptedPipeline(
        sessions_dir=data_dir / "raw" / "video-sessions",
        detections_dir=data_dir / "interim" / "detections-video",
    )
    client = service.client(
        video_runner=pipeline, sequences_dir=demo.sequences_dir, video_still_motion_share=0.025
    )
    with client:
        videos = VideoService(client, pipeline, data_dir, demo)
        videos.finish(str(videos.upload(started_at=STARTED.isoformat())["job_id"]))

    frames = pipeline.calls[0]
    assert frames[frames.index("--still-motion-share") + 1] == "0.025"


@pytest.mark.parametrize("share", [0.0, 0.4, 1.0])
def test_a_still_limit_outside_its_range_is_refused_at_startup(share: float) -> None:
    with pytest.raises(ValidationError, match="OBJHIST_VIDEO_STILL_MOTION_SHARE"):
        ServiceSettings.model_validate({"video_still_motion_share": share})


def test_a_failed_frame_search_says_what_to_do_and_frees_the_worker(
    videos: VideoService,
) -> None:
    videos.pipeline.frames_error = "found 1 still moment, need at least 2; keep the phone still"
    failed = videos.finish(str(videos.upload()["job_id"]))

    assert failed["stage"] == "failed"
    assert failed["failed_stage"] == "finding_frames"
    assert failed["error"] == "Found 1 still moment, need at least 2; keep the phone still."
    videos.pipeline.frames_error = None
    assert videos.finish(str(videos.upload()["job_id"]))["stage"] == "done"


def test_weights_that_are_not_the_served_detector_are_caught(videos: VideoService) -> None:
    videos.pipeline.detector_version = "some-other-run-123456789abc-single1280-merged"
    failed = videos.finish(str(videos.upload()["job_id"]))

    assert failed["stage"] == "failed"
    assert failed["failed_stage"] == "detecting"
    assert "not the detector the page shows" in str(failed["error"])
    # Nothing reached the history, so the frames are removed and the video can be re-sent.
    assert not (videos.pipeline.sessions_dir / SESSION_ID).exists()
    sessions = videos.client.get("/sessions").json()["sessions"]
    assert SESSION_ID not in [s["session_id"] for s in sessions]


def test_one_video_at_a_time(videos: VideoService) -> None:
    videos.pipeline.hold = threading.Event()
    first = videos.upload()
    busy = videos.client.post(
        "/videos",
        params={"filename": "second.mp4"},
        content=VIDEO_BYTES,
        headers={"content-type": "video/mp4"},
    )
    videos.pipeline.hold.set()

    assert busy.status_code == 409
    assert busy.json()["type"] == "video-busy"
    assert busy.headers["retry-after"] == "30"
    assert videos.finish(str(first["job_id"]))["stage"] == "done"


@pytest.mark.parametrize(
    ("content_type", "body", "status"),
    [("image/jpeg", VIDEO_BYTES, 415), ("video/mp4", b"", 422)],
    ids=["not-a-video", "empty"],
)
def test_bad_uploads_are_refused(
    videos: VideoService, content_type: str, body: bytes, status: int
) -> None:
    response = videos.client.post(
        "/videos",
        params={"filename": "a.mp4"},
        content=body,
        headers={"content-type": content_type},
    )
    assert response.status_code == status
    assert response.json()["type"] == "video-invalid"
    assert videos.pipeline.calls == []


def test_unknown_and_malformed_jobs(videos: VideoService) -> None:
    missing = videos.client.get(f"/videos/{'0' * 32}")
    assert missing.status_code == 404
    assert missing.json()["type"] == "video-not-found"
    assert videos.client.get("/videos/..%2Fsecrets").status_code in (404, 422)


def test_other_requests_keep_the_small_body_limit(videos: VideoService) -> None:
    response = videos.client.post(
        "/ask", content=b"x" * 20_000, headers={"content-type": "application/json"}
    )
    assert response.status_code == 413


def test_run_command_returns_output_and_stops_at_the_timeout(tmp_path: Path) -> None:
    lines: list[str] = []
    log_path = tmp_path / "job.log"
    with log_path.open("w", encoding="utf-8") as log:
        code, last = run_command(
            [sys.executable, "-c", "import sys; print('progress 1 2'); sys.exit('error: no')"],
            timeout_seconds=30,
            on_line=lines.append,
            log=log,
        )
        assert (code, last, lines) == (1, "error: no", ["progress 1 2"])
        code, last = run_command(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            timeout_seconds=0.5,
            on_line=lines.append,
            log=log,
        )
    assert code != 0
    assert "longer than" in last
    assert "stopped after" in log_path.read_text(encoding="utf-8")


def spoon_confidence(videos: VideoService) -> tuple[str, float]:
    done = videos.finish(str(videos.upload()["job_id"]))
    assert done["stage"] == "done", done
    body = videos.client.get(f"/sessions/{SESSION_ID}/change-confidence").json()
    (spoon,) = [c for c in body["changes"] if c["class_name"] == "spoon"]
    return body["model"]["gap_prior"], spoon["probability_real"]


def test_a_change_across_motion_in_a_video_is_likely_real(videos: VideoService) -> None:
    # Regression: video frames are seconds apart, and the time-based prior made every
    # change in them look like a missed detection (about 1% likely).
    gap_prior, probability = spoon_confidence(videos)

    assert gap_prior == "motion"
    assert probability > 0.9


def test_a_video_without_its_motion_file_falls_back_to_time(videos: VideoService) -> None:
    videos.pipeline.write_motion = False
    gap_prior, probability = spoon_confidence(videos)

    assert gap_prior == "time"
    assert probability < 0.5


NO_START_TIME = "the video does not say when it was recorded; enter the time recording started"


def test_a_video_without_a_start_time_asks_for_one_and_can_be_sent_again(
    videos: VideoService,
) -> None:
    videos.pipeline.frames_error = NO_START_TIME
    videos.pipeline.frames_exit_code = NO_START_TIME_EXIT_CODE
    failed = videos.finish(str(videos.upload()["job_id"]))

    assert failed["stage"] == "failed"
    assert failed["failure_reason"] == "start_time_missing"
    assert failed["error"] == (
        "The video does not say when it was recorded; enter the time recording started."
    )
    # The same video, sent again with the time the person entered.
    videos.pipeline.frames_error = None
    done = videos.finish(str(videos.upload(started_at=STARTED.isoformat())["job_id"]))
    assert done["stage"] == "done"
    assert done["failure_reason"] is None
    frames = videos.pipeline.calls[-5]
    assert frames[frames.index("--started-at") + 1] == STARTED.isoformat()


def test_other_frame_failures_have_no_reason(videos: VideoService) -> None:
    videos.pipeline.frames_error = "the video has no frames that could be read"
    failed = videos.finish(str(videos.upload()["job_id"]))

    assert failed["failure_reason"] is None


def test_a_name_sent_with_the_video_names_the_new_session(videos: VideoService) -> None:
    job = videos.upload(name="  Breakfast clean-up ")
    assert job["name"] == "Breakfast clean-up"
    done = videos.finish(str(job["job_id"]))

    assert done["stage"] == "done"
    assert done["name"] == "Breakfast clean-up"
    assert done["name_error"] is None
    sessions = videos.client.get("/sessions").json()["sessions"]
    named = {s["session_id"]: s["name"] for s in sessions}
    assert named[SESSION_ID] == "Breakfast clean-up"
    assert all(name is None for sid, name in named.items() if sid != SESSION_ID)


def test_an_invalid_name_refuses_the_upload_before_it_starts(videos: VideoService) -> None:
    response = videos.client.post(
        "/videos",
        params={"filename": "a.mp4", "name": "x" * 61},
        content=VIDEO_BYTES,
        headers={"content-type": "video/mp4"},
    )

    assert response.status_code == 422
    assert response.json()["type"] == "invalid-request"
    assert "60 characters" in response.json()["detail"]
    assert videos.pipeline.calls == []
    # The worker was never claimed.
    assert videos.finish(str(videos.upload()["job_id"]))["stage"] == "done"


def test_a_name_that_cannot_be_saved_does_not_fail_the_job(
    videos: VideoService, tmp_path: Path
) -> None:
    names_file = tmp_path / "session-names.json"
    names_file.write_text("not json", encoding="utf-8")
    done = videos.finish(str(videos.upload(name="Lunch")["job_id"]))

    assert done["stage"] == "done"
    assert done["session_id"] == SESSION_ID
    assert "name was not saved" in str(done["name_error"])
    assert "Rename it" in str(done["name_error"])
    assert names_file.read_text(encoding="utf-8") == "not json"


def test_a_failed_moves_run_keeps_the_upload(videos: VideoService) -> None:
    """The counts are saved first; the page then says moves were not recorded."""
    videos.pipeline.moves_exit_code = 1

    done = videos.finish(str(videos.upload(started_at=STARTED.isoformat())["job_id"]))

    assert done["stage"] == "done"
    assert done["error"] is None
    moves = videos.client.get(f"/sessions/{SESSION_ID}/moves").json()
    assert moves["status"] == "not_recorded"
