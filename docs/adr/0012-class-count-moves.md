# 0012: Moves in the class-count history, aligned by counter keypoints

Date: 2026-12-11. Status: proposed (by Justin; awaiting Benoy's agreement).

## Context

The class-count tracker (`class-count-v1`, [ADR 0007](0007-class-count-history.md)) records
added and removed events only. A history should also say when an object moved.

There are no labelled moves yet, so the rule and its threshold are set by reasoning on
measurements, not tuned. The first-kitchen sessions are rearranged between shots: two viewed
photos 16 seconds apart show the fork and knife swapping sides and the plate and mug shifting
(data card, 2026-12-11).

Moves need the camera's own movement taken out. The existing alignment (`camera_alignment`)
fits a shift, rotation and zoom to the detected boxes. On these sessions that failed:

- A handheld camera above a counter also tilts, which that transform cannot model.
- Only 5 to 8 boxes are available, and several of them move between shots.
- Over all 19 sessions, only 14 of 436 photo pairs lined up every box. A first version of the
  move rule built on it reported 912 moves, most of them alignment residue.

## Decision

- **Tracker version `class-count-v2`, opt-in until agreed.** Counting is unchanged from v1, and
  moves are added. `count_session --moves` writes it. Without the flag, the command still
  writes `class-count-v1`, so the default assistant preset, the demo history and video uploads
  are unchanged. Assistant presets may name `class-count-v2`. Once this ADR is accepted, the
  defaults switch together: the command, the default preset, and video uploads (which must then
  pass their frames folder as `--sequences-dir`).
- **Line photos up from the counter, not the objects** (`objhist_tracking.keypoint_alignment`):
  - Each photo is shrunk to 1280 px on its long side, and SIFT keypoints are found outside every
    detection box.
  - Matches must pass the ratio test (0.75) and be mutual nearest neighbours.
  - RANSAC with a fixed seed fits a homography. Each sample uses 4 points and the normalised
    direct linear transform, solved by SVD. The winner is refit on its inliers.
  - The fit is refused when fewer than 15 matches agree, or less than half of them, or when the
    homography would flip, fold, or zoom the photo past 2x. Moves across a refused pair are
    unknown, not "no move".
  - The countertop is a plane, so a homography maps it exactly.
- **Position is where an object stands:** the middle of its box's bottom edge, in long-side
  units. That point is on the counter plane, while a tall glass's box centre is not.
- **A move** is a box of a class whose standing point, after alignment, is at least 0.08
  long-side units from the matched earlier one. Boxes are paired one to one by minimum total
  distance (Hungarian assignment). No confirmation is needed while the class's count is
  unchanged. When the count changes, moves wait for the counting rule's confirmation, and the
  comparison is with the first photo of the confirming run. The interval runs from the last
  photo with a box at the old spot to the first with one at the new spot.
- **Storage:** migration `0005_class_move_events` adds `class_move_events`, one row per move
  with both detections and the distance. Every threshold above is stored in the run's
  `settings_json`.
- **Dependency:** `packages/tracking` now declares `opencv-python`, the same package and
  version the detector already installs.

## Consequences

- Moves are per class and cannot tell identical items apart. Two cups trading places are
  invisible. A cup taken from one spot while another is put down elsewhere is recorded as one
  move.
- A detector miss together with a false box of the same class in one photo gives a move and a
  move back. This follows from not confirming moves while the count is unchanged.
- Counting with moves reads the photos (`--sequences-dir`, default
  `$OBJHIST_DATA_DIR/raw/sequences`). A missing or unreadable photo stops the session. On this
  laptop all 19 sessions (450 photos) took under a minute.
- Measured on 2026-12-11 (informal, no labelled moves):
  - First kitchen: 0 of 137 photo pairs failed to line up. Boxes of objects left in place
    agreed to a median 0.005 long-side units.
  - Second kitchen: 23 of 152 pairs failed to line up.
  - Third kitchen: 76 of 142 pairs failed to line up, because close-ups of a plain counter
    leave little background texture.
  - Moves per session ranged from 1 to 152. Whether moves outside the first kitchen are real is
    not yet checked.
- Applying migration `0005` to a history means code without it refuses to write that history.
  Main's code, which writes video uploads, is affected until this merges.
- The assistant, history service and web app do not read moves yet. That is separate work,
  shared with Benoy.
- Update 2026-12-11 (Benoy, `feature/moves-on-website`): the history service and web app read
  moves (ADR 0008's `/sessions/{session_id}/moves` and `/move-trails`; the console's Moves tab
  and the arrows on a photo). The service reads the newest `class-count-v2` run that matches
  the preset's counting run, so the preset and the assistant still read `class-count-v1`.
  Video uploads now also write a `class-count-v2` run beside their `class-count-v1` run, which
  applies migration `0005` to the history on the first upload; if that run fails, the upload is
  kept and its moves show as not recorded. The assistant does not read
  moves yet.
- Update 2026-12-12 (Benoy, `feature/moves-on-website`): the assistant now reads moves through a
  read-only `class_moves` tool (prompt v6). It answers per class with each move's regions and
  interval, and says moves are unknown, not absent, for a session without a `class-count-v2`
  run. The console also counts moves in Compare and the session summary, draws them in Where
  and on the 3D counter, and pairs a class taken away and later put down.
