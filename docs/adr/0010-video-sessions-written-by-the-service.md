# 0010: Video sessions written by the history service

Date: 2026-12-09. Status: proposed (Benoy; needs Justin's agreement, since the service now
writes the history his package owns).

## Context

Until now the history service only read the history ([ADR 0008](0008-history-service-api.md)):
sessions were made by hand with `detect`, `import_detections` and `count_session`, and the
service was restarted to show them. Benoy wants to upload a phone video on `/app` and have the
service do every step. A video is not a photo session: it has thousands of near-identical
frames, many of them with a hand moving an object, and no EXIF capture times.

## Decision

- **Frames.** `objhist_detection.video_frames` reduces a video to still frames: one candidate
  every half second, kept only when under 2.5% of the picture moved in each of the five
  readings of the second before it, with each still run thinned to its first and last frame
  and one every 10 seconds. The session's `motion.csv` marks which frames come right after
  motion. A mostly moving picture (camera moving) or fewer than two still frames is
  refused. Capture times are the video's start time (Apple's creation date, else the `mvhd`
  creation time, else a time the user enters) plus each frame's position, written to the
  session's `manifest.csv`, so `objhist_core` and the capture-time sources do not change.
- **Folders.** Video sessions are named `video-YYYY-MM-DD-HHMMSS` and live in
  `data/raw/video-sessions`, outside `data/raw/sequences`, so the labelling tools never put a
  video into a train, val or test split by themselves. The service serves photos of `video-`
  sessions from there.
- **The service runs the pipeline's own commands.** A background thread runs `video_frames`,
  `detect --no-tiled` with `OBJHIST_VIDEO_WEIGHTS`, `import_detections` and `count_session`
  (with the served preset's detector), each as a child process with a fixed argument list, no
  shell and a timeout. The service never imports PyTorch, and no step has a second
  implementation. The job stops if the detector version produced is not the served preset's,
  because such a session would never be shown.
- **Writing the history.** Before importing, the service copies the history with SQLite's
  backup API to `data/histories/backups/`. Imports stay additive (ADR 0006): a new session
  and a new tracker run, nothing replaced. Afterwards the service reloads the history in place;
  requests already running keep the old reader, and new conversations read the new one.
- **Change confidence knows about motion.** For a `video-` session with a `motion.csv`, the
  change-confidence route (ADR 0009) gives each gap a change prior from motion instead of
  time: the ceiling (0.5) when the picture moved before the later frame, the floor (0.001)
  when it stayed still. Video frames are seconds apart, so the time prior put every change
  at the floor and scored real changes about 1% likely. This is `count-prob-v1-motion`;
  photo sessions keep `count-prob-v1`. It changes Justin's model in `packages/tracking` and
  needs his agreement.
- **One job at a time**, kept in memory; uploads arrive as the raw request body (no multipart
  dependency), up to 4 GiB, through a web route that streams instead of buffering.

## Consequences

- The service is no longer read-only. Anyone who can reach it (loopback only, Host checked)
  can add sessions to the history; nothing can change or remove existing ones through it.
- Uploaded videos, their frames and the backups stay under the Git-ignored `data/` folder.
  They are the user's own captures and are not part of any dataset or split; using one for
  training is a deliberate copy, recorded in the data card.
- A history service restart forgets finished jobs, and kills a running one; its frames and
  detection file are then left behind and must be removed by hand before re-uploading.
- Hands or people that stay still in view are kept as still frames; the page asks people to
  keep them out of the shot.
- A detector miss that lasts a whole still moment of a video now shows as a brief removal
  (two frames half a second apart are enough to confirm it). Its confidence stays low,
  because no motion came before the frame where the count returned.
- Changing the detector means changing both the preset and `OBJHIST_VIDEO_WEIGHTS`.
- 2026-12-10: the still limit went from 1% to 2.5% (`OBJHIST_VIDEO_STILL_MOTION_SHARE` sets
  another). In the first real video a glass away for about three seconds left one photo, as
  the seconds around it moved 1.5-2%; at 2.5% it left two and no new changes appeared. A
  looser limit lets more slightly-moving moments through, so a still hand at the edge is
  likelier to be photographed; checked on that one video only.
