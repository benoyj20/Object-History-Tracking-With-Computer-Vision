# Video sessions: upload a phone video, get a history

Status: implemented 2026-12-09 (branch `feature/history-service`, not yet committed).
Owner: Benoy. Touches the detector (frame extraction), the history service (upload and job
runner) and the web app (upload panel). The tracking package is reused unchanged.

## Goal

On `/app`, pick a video recorded with the phone propped still while objects are put down,
moved and taken away. The service turns it into a capture session of still frames, runs the
served detector and the counting tracker on it, and the new session appears in the notebook
with its photos, boxes and count changes, like a photo session.

## How a video becomes photos

The history is built from snapshots, so the video is reduced to the moments where the
counter is still. Every frame of a 30 fps video would be 1,800 near-identical photos a
minute, and the ones taken while a hand moves an object show the object half covered, which
the tracker would read as removed.

1. **One candidate every half second.** For each `t` = 0.5, 1.0, 1.5, ... seconds the frame
   at `t` is a candidate photo (`VIDEO_SAMPLE_SECONDS = 0.5`). A first version used one a
   second, and a plate taken away and put back within a few seconds left a single still
   frame, which the 2-photo confirmation rule then discarded. At half a second, a pause of
   about 1.5 seconds or more gives two frames close together.
2. **Still seconds only.** The video is also read five times a second at 160 px, greyscale
   and blurred. Motion between two of those readings is the share of pixels whose brightness
   changed by more than 12 levels. A candidate is kept only when every reading in the second
   before it moved less than 1% of the picture (`STILL_MOTION_SHARE = 0.01`; raised to 0.025
   on 2026-12-10, see `video_frames.py`, `STILL_WINDOW_SECONDS = 1`): the counter had settled for a full second, so hands are out
   of the way and nothing is mid-move.
3. **Thin the long still stretches.** In a run of consecutive still seconds nothing changes,
   so the frames between its first and last add nothing. Each run keeps its first and last
   second and one every 10 seconds in between (`STILL_RUN_KEEP_EVERY_SECONDS = 10`). The
   last still second before a hand appears and the first one after it settles are always
   kept, so a change is bracketed as tightly as the video allows. The first frame of each
   run is marked in the session's `motion.csv` (`filename,after_motion`) as coming after
   motion; the others are not.
4. **The camera must stay put.** If at least half of the readings move more than 40% of the
   picture (`CAMERA_MOVING_SHARE = 0.4`), the phone itself was moving; the upload fails with
   "prop the phone up". So does a video with fewer than two still frames.

A three-minute video with five changes typically keeps 20 to 40 frames. Frames are saved
upright (the phone's rotation flag is applied) at full resolution as JPEG, quality 92.

## Times

Each frame's time is the video's start time plus the frame's position in the video. The
start time comes from the file: Apple's `com.apple.quicktime.creationdate` (local time with
its UTC offset) when present, otherwise the `mvhd` creation time (UTC, shown in this
machine's time zone). A video without either is refused unless the upload names the start
time. Times are written to the session's `manifest.csv` (`filename,captured_at`), the
documented capture-time source for photos without EXIF, so the core contracts do not change.
Some phones stamp the file when recording stops rather than starts; the page shows the
start time it used so that can be noticed.

## Where things go

| What | Where (all under the Git-ignored `data/`) |
| --- | --- |
| Uploaded video, kept as sent | `uploads/videos/<job id>/video.<ext>` and the job's log |
| Still frames and `manifest.csv` | `raw/video-sessions/<session id>/` |
| Detector output | `interim/detections-video/<detector version>/<session id>.json` |
| Backup of the history before each import | `histories/backups/history-<time>.sqlite` |

Session IDs are `video-YYYY-MM-DD-HHMMSS` from the start time, so uploading the same video
twice is refused rather than duplicated. Frames live outside `raw/sequences` on purpose: the
labelling tool assigns every new session there to train, val or test automatically, and a
video must never reach a split by accident. Using one for training is a deliberate copy.

## The pipeline

The service runs the documented command-line steps one after another in a background
thread, each as its own process (no shell, fixed argument lists, a timeout per step). The
service itself never loads PyTorch, and the GPU memory is freed when the detector exits.

1. `python -m objhist_detection.video_frames` picks and writes the frames (reports progress).
2. `python -m objhist_detection.detect --no-tiled --session <id> --sequences-dir
   data/raw/video-sessions` with the served weights (`OBJHIST_VIDEO_WEIGHTS`). The job
   checks the detector version it produced is the one the served preset reads, and stops
   otherwise: a session from other weights would never appear.
3. The history is backed up (SQLite backup API, safe while the service reads it).
4. `python -m objhist_tracking.import_detections` and `python -m
   objhist_tracking.count_session --detector <served version>` write the session and its
   `class-count-v1` run into the history.
5. The service reloads the history in place, so the session shows without a restart.

One video is processed at a time; a second upload while one runs is refused with "busy".
Errors name the step and what to do; local paths stay in the job log, not the page.

## Interfaces

- Service: `POST /videos` (the raw video as the body, `video/mp4` or `video/quicktime`, at
  most 4 GiB; query `filename`, optional `started_at`) returns a job; `GET /videos/{job}`
  reports its stage, progress, session ID or error. New problem types `video-invalid`,
  `video-busy`, `video-not-found`. New settings `OBJHIST_VIDEO_WEIGHTS`,
  `OBJHIST_VIDEO_DEVICE`, `OBJHIST_VIDEO_SESSIONS_DIR`, `OBJHIST_UPLOADS_DIR`. Photos of
  `video-` sessions are served from the video sessions folder.
- Web: `/api/videos` streams the upload to the service without buffering it (the Next proxy
  would cap it at 10 MB, so that route checks the local Host itself), `/api/videos/[job]`
  relays the status. The `/app` page gains an "Add a video" panel with upload progress, the
  job's stages, and a link to the new session.
- Architecture decision: ADR 0010 (the service may write the history, through the pipeline's
  own commands).
- Update 2026-12-10 (ADR 0011): the form no longer offers "Recording started"; it asks for
  the start time only after a job fails with `failure_reason: "start_time_missing"`
  (`video_frames` exit code 3) and sends the same video again with `started_at`. `POST
  /videos` takes an optional `name` for the new session.

## Not covered

- Hands or people that stay still in view are not detected; keep them out of the shot.
- No re-processing of a video with new weights from the page (run the commands by hand).
- Videos are user captures: they are not in the data card's datasets and not in any split.

## Tests

Synthetic videos written by OpenCV in the tests (a still scene, a "hand" rectangle moving in,
an object appearing, a panning camera), hand-built `mvhd` and Apple metadata boxes, the job
runner with stub commands, the upload route's limits, and the web schemas and stage text.
