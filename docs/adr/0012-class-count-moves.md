# 0012: Moves in the class-count history, assuming a fixed camera

Date: 2026-12-11, revised 2026-12-12. Status: proposed (by Justin; revised to Benoy's
fixed-camera suggestion; awaiting his agreement to the revision).

## Context

The class-count tracker (`class-count-v1`, [ADR 0007](0007-class-count-history.md)) records
added and removed events only. A history should also say when an object moved.

There are no labelled moves yet, so the rule and its threshold are set by reasoning on
measurements, not tuned. The first-kitchen sessions are rearranged between shots: two viewed
photos 16 seconds apart show the fork and knife swapping sides and the plate and mug shifting
(data card, 2026-12-11).

A move compares where objects stand in two photos, so a camera that moves between them makes
every object appear to move. Two ways of taking the camera's movement out were tried:

- **Fitting a transform to the detected boxes** (`camera_alignment`) failed. Only 14 of 436 photo
  pairs lined up every box, because a handheld camera also tilts and several of the 5 to 8 boxes
  move between shots. A move rule built on it reported 912 moves, most of them alignment
  residue.
- **Matching counter keypoints** (SIFT, with a RANSAC homography) worked on textured counters
  but failed on plain ones: 0 of 137 photo pairs failed in the first kitchen, 23 of 152 in the
  second and 76 of 142 in the third. Benoy saw the same comparing it with the box alignment.

Benoy's review (2026-12-12) proposed not taking out camera movement at all, and assuming videos
are taken from a fixed phone stand. On his stand video, objects already line up within about
0.4% of the frame (0.004 long-side units) without any alignment.

## Decision

- **Tracker version `class-count-v2`, opt-in until agreed.** Counting is unchanged from v1, and
  moves are added. `count_session --moves` writes it. Without the flag, the command still
  writes `class-count-v1`, so the default assistant preset, the demo history and video uploads
  are unchanged. Assistant presets may name `class-count-v2`. Once this ADR is accepted, the
  defaults can switch together: the command, the default preset, and video uploads.
- **The camera is assumed fixed.** Positions in different photos are compared directly, with no
  alignment. Each run records `"camera": "fixed"` in its `settings_json`. Moves need only the
  stored detections, not the photos.
- **Position is where an object stands:** the middle of its box's bottom edge, in long-side
  units. That point is on the counter, while a tall glass's box centre moves when its top is
  hidden.
- **A move** is a box of a class whose standing point is at least 0.08 long-side units from the
  matched earlier one. That is 20 times the stand video's 0.004 jitter. Boxes are paired one to
  one by minimum total distance (Hungarian assignment). No confirmation is needed while the
  class's count is unchanged. When the count changes, moves wait for the counting rule's
  confirmation, and the comparison is with the first photo of the confirming run. The interval
  runs from the last photo with a box at the old spot to the first with one at the new spot.
- **Storage:** migration `0005_class_move_events` adds `class_move_events`, one row per move,
  with both detections and the distance. The threshold is stored in the run's `settings_json`.
- **Assistant:** with a `class-count-v2` preset, the history reader loads moves. A read-only
  tool, `class_moves`, returns moves with their interval, regions and distance. With a
  `class-count-v1` preset it reports that moves are not recorded. The prompt
  (`assistant-prompt-v5`) sends movement questions to that tool instead of comparing photos.
  The prompt and the tool's note say moves assume a fixed camera: when most classes moved
  between the same two photos, the answer should say the camera may have moved. The answer
  check reads move intervals and per-class move counts.

## Consequences

- **Handheld sessions get false moves.** Wherever the camera shifts by more than the 0.08
  threshold between photos, every object appears to move. Measured on 2026-12-12 over the 19
  photo sessions, where the shift could be estimated with keypoint alignment:
  - First kitchen (`2026-10-12-*`): camera shift median 0.020, largest 0.062. No pair crossed
    the threshold. The fixed-camera rule gave 357 moves, against 349 with alignment.
  - Second kitchen (`2026-10-18-*`): 12 of 129 measured pairs shifted more than 0.08, up to
    0.38. The fixed-camera rule gave 346 moves, against 245 with alignment, which also left 23
    pairs unknown.
  - Third kitchen (`2026-10-24-*`): 2 of 66 measured pairs crossed 0.08. The 76 pairs that
    could not be measured gave about 3.8 moves each, against about 3.0 on measured pairs. The
    fixed-camera rule gave 488 moves, against 232 with alignment.

  The second- and third-kitchen sessions were shot handheld, so they do not meet this ADR's
  assumption. Moves recorded for them are not evidence of real moves. Do not use them to judge
  the move rule.
- Moves are per class and cannot tell identical items apart. Two cups trading places are
  invisible. A cup taken from one spot while another is put down elsewhere is recorded as one
  move.
- A detector miss together with a false box of the same class in one photo gives a move and a
  move back. This follows from not confirming moves while the count is unchanged.
- No new dependency. The keypoint alignment code and its OpenCV dependency were removed from
  `packages/tracking`.
- Applying migration `0005` to a history means code without it refuses to write that history.
  Main's code, which writes video uploads, is affected until this merges.
- Update 2026-12-11 (Benoy, `feature/moves-on-website`): the history service and web app read
  moves (ADR 0008's `/sessions/{session_id}/moves` and `/move-trails`; the console's Moves tab
  and the arrows on a photo). The service reads the newest `class-count-v2` run that matches
  the preset's counting run, so the preset and the assistant still read `class-count-v1`.
  Video uploads now also write a `class-count-v2` run beside their `class-count-v1` run, which
  applies migration `0005` to the history on the first upload; if that run fails, the upload is
  kept and its moves show as not recorded.
- Update 2026-12-12 (Benoy, merging Justin's fixed-camera change into
  `feature/moves-on-website`): the assistant reads moves through Justin's read-only
  `class_moves` tool; the prompt (v9) joins his move rules with the console's. `/move-trails`
  draws the old spot where its box stood, the camera assumed fixed, and no longer needs the
  photo files. `/sessions/{session_id}/moves` says how its run compared photos, `camera`:
  `fixed`, or `lined_up` for runs recorded before this change, which lined photos up first and
  never compared those they could not line up; the console words "no move recorded" for each.
  The console also counts moves in Compare and the session summary, draws them in Where and on
  the 3D counter, and pairs a class taken away and later put down.
- Update 2026-12-13 (Benoy, `fix/assistant-exact-times`): with the default `class-count-v1`
  preset, `class_moves` said moves were not recorded while the Moves tab showed them, because
  only the preset's own runs were read. The history reader now reads each covered session's
  moves from the same run the Moves tab uses (the preset's own `class-count-v2` run, or the
  newest one made from the same detections), and loads them on first use, so an inconsistent
  moves run fails only questions about moves. A session without one is listed in
  `sessions_without_moves`, and `moves_recorded` is false only when no session asked about has
  moves. Each move carries its run's `camera`, read by `move_camera`, which the service's
  `/sessions/{session_id}/moves` now shares. The default preset stays `class-count-v1`: the
  counts are the same, and switching it waits for this ADR's acceptance.
