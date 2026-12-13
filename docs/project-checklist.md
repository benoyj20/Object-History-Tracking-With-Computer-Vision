# Project and testing checklist

Status snapshot: November 17, 2026. The [problem statement and plan](problem-statement-and-plan.md)
describes the targets; this checklist records what actually exists and what has evidence.

A checked item means the work or verification was completed. An unchecked item still needs
evidence, even when related code exists. Record dates and artifact or test references when
checking items off; keep manual checks distinct from automated tests.

## Current working flow

Photos to a stored object history, not yet accurate. A YOLO26s detector fine-tuned on Kaggle
close-ups and 449 labeled counter photos from three kitchens finds 453 of 470 objects and 189
of 203 pieces of cutlery (93%) on 68 held-out photos of a random split, which is optimistic; on
an unseen kitchen an earlier model fell to 50% cutlery ([detector results](detector-results.md)).
The camera is handheld and can be at any angle. `objhist_detection.detect` writes detector
output per session as `SessionDetections` files; `objhist_tracking.import_detections` loads them
into the SQLite history ([ADR 0006](adr/0006-history-store-schema-and-detection-import.md));
`objhist_tracking.embed_detections` caches DINOv2 embeddings; and
`objhist_tracking.track_session` stores objects, observations, and added/removed events with
placement intervals. On the static first-kitchen sessions the best tracker still reports about
four times too many objects, mostly because DINOv2 does not recognize cutlery reliably (see
Milestone 3). The assistant (branch `feature/assistant`) and the history service and web page
(branch `feature/history-service`) are awaiting review; formal evaluation is not implemented.

## Completed: repository setup (2026-10-08, branch `chore/project-setup`)

- [x] uv workspace with `core`, `detection`, `tracking`, `assistant`, and `evaluation` packages.
- [x] Selectable PyTorch builds: `--extra cu130` (NVIDIA) or `--extra cpu` (CI, CPU-only);
  see [ADR 0001](adr/0001-workspace-layout-and-pytorch-builds.md).
- [x] Shared contracts `BoundingBox`, `Detection`, `FrameDetections` with validation of box
  geometry, finite values, confidence range, image bounds, and timezone-aware capture times.
- [x] GPU environment check `python -m objhist_detection.env_check --require-cuda`.
- [x] Ruff lint/format and pytest configuration, with a `gpu` marker for CUDA-only tests.
- [x] GitHub Actions `python` job, PR template, CODEOWNERS, and contributor rules
  (`AGENTS.md`, `CONTRIBUTING.md`).
- [x] Repo-local Claude Code skills and agents copied from AgentWatch and adapted.
- [x] Starter Next.js web app in `apps/web` with web rules, `OBJHIST_API_URL` validation and tests,
  and a `javascript` CI job (2026-10-09, [ADR 0004](adr/0004-nextjs-front-end.md)).

### Setup verification (2026-10-08, Windows 11, RTX 5070 Laptop GPU 8 GB, driver 617.42)

- [x] `uv sync --all-packages --extra cu130`: torch 2.14.1+cu130, ultralytics 8.4.174,
  Python 3.12.12; `env_check --require-cuda` reported CUDA available.
- [x] Pretrained `yolo26n.pt` predicted on the Ultralytics sample image on `cuda:0`
  (about 15 ms inference after warm-up). Manual check, not an automated test.
- [x] `uv run pytest`: 17 passed (16 unit tests and 1 GPU test) with the CUDA build.
- [x] CI install path reproduced locally in a separate environment:
  `uv sync --all-packages --extra cpu --frozen`, Ruff checks passed, 16 passed and 1 GPU test
  skipped.
- [x] Observe a passing remote CI run on GitHub (every PR since #1; latest #27, 2026-10-28).
- [ ] Setup reproduced on Justin's machine.
  Partly (2026-11-17, macOS on Apple silicon, CPU build): Ruff and `uv run pytest` ran (286
  passed, 1 skipped, 1 failed: `test_detect.py::test_unreadable_photo_stops_the_run`, which
  passes alone and fails only after other detector tests, with or without the tracking
  package), and `objhist_detection.detect` ran on all 19 sessions on the CPU. No CUDA here.

## Milestone 1: dataset (provided by Benoy)

- [ ] Choose the class list with the scenarios in mind (including items such as milk and dish
  soap) and record it in the [data card](data-card.md).
- [x] Provide the snapshot sequences in the format in [data/README.md](../data/README.md),
  with a timezone-aware capture time for every image (2026-10-24): 450 photos in 19 sessions
  from three kitchens; see [Provided sequences](data-card.md#provided-sequences).
- [ ] Download the Roboflow dataset; record version, license, and hash.
- [x] Decide whether the Kaggle data is usable under its rules and worth re-annotating
  (2026-10-09: Benoy confirmed training is permitted; recorded in the data card).
- [x] Kaggle auto-labeling pipeline (2026-10-09, branch `feature/kaggle-auto-labels`):
  frozen class-stratified split, YOLOE box proposals with review flags, HTML review page, and
  YOLO-format export that requires a verdict on every validation and test image. Unit tests in
  `packages/detection/tests/test_kaggle_*.py`; proposals run on all 5,559 labeled images.
- [x] Review of the Kaggle proposals (all validation/test, flagged training, 300-image training
  spot-check), done by Claude visual review rather than a person (2026-10-09); error rates and
  audit in the data card. A human re-check of the test split is still recommended.
- [x] Labeling tool for the provided images (2026-10-12, branch `feature/counter-auto-labels`):
  YOLOE proposes every box at 1280 px, a local review page keeps, relabels, rejects, or draws
  boxes, and an export writes session-split YOLO data. Checked on the two test photos; tests in
  `packages/detection/tests/test_counter_*.py`.
- [x] Label boxes on the provided images (2026-10-12): 100 photos in 6 sessions, all reviewed
  by Benoy and checked against the known object list; dataset `counter-2026-10-12` in the
  [data card](data-card.md#dataset-counter-2026-10-12).
- [x] Freeze splits grouped by capture session (2026-10-12): train 75, val 9, test 16 photos
  (`session_splits.csv`).
- [x] Label the second and third kitchens (2026-10-21 and 2026-10-27): all 450 photos reviewed
  by Benoy, the first kitchen twice (re-review 2026-10-28).
- [x] Random split by photo, chosen by Benoy over all three kitchens (2026-10-27, seed
  20261027): train 314, val 67, test 68. An exception to the session rule that makes scores
  optimistic; see the [data card](data-card.md#random-splits-by-photo-2026-10-21-and-2026-10-27).

**Exit test:** a versioned dataset with a documented class list, split lists, and hashes that
trains with `make train`.

## Milestone 2: detector (lead: Benoy)

- [ ] Zero-shot COCO-pretrained YOLO26 baseline on the held-out split.
- [ ] Fine-tune YOLO26; record the command, seed, hardware, and metrics for each run.
  First run on `kaggle-kitchenware-v1` (2026-10-09): test mAP50 0.984, mAP50-95 0.961 on
  single-object close-ups; details in [detector results](detector-results.md).
  Second run `yolo26n-counter-kitchen-1280-v2` (2026-10-12): Kaggle + counter data at 1280 px.
  On the 16 counter test photos it scores mAP50 0.885 and mAP50-95 0.782 (old model: 0.334 and
  0.295), finding 97 of 112 objects (old model: 22).
- [x] Compare model sizes (n/s) for accuracy versus speed on the 8 GB GPU (2026-10-13):
  YOLO26s at 1280 px (batch 4, 1.94 h) found no more cutlery than the nano on 29 validation
  photos (69 vs 68 of 87) and added glass-as-cup errors; the nano was kept. See [detector results](detector-results.md).
- [x] Final detector `yolo26n-counter-final-1280-e15` (2026-10-13): trained on 129 counter
  photos including both night sessions; on held-out session 1643 it scores 98 of 112 objects
  (cutlery 34 of 48), mAP50-95 0.796, against 95, 31, and 0.782 for the previous model.
- [x] Tiled inference for wide counter photos and a `preview` command (2026-10-12, branch
  `feature/tiled-inference`): on the two test photos the Kaggle model went from 2 of 10 objects
  (640 px) to 9 of 10 correct, with 1 wrong class and 2 false boxes. Settings still need
  checking on held-out sessions. Tests in `packages/detection/tests/test_tiled_inference.py`.
- [x] Tiling works at lower resolutions (2026-10-12, branch
  `feature/resolution-independent-tiling`): tiles scale with the photo, giving 8–10 of 10 objects
  on the two test photos downscaled to 640–2560 px (fixed tiles: 5–9).
- [x] Convert predictions to `FrameDetections` with tests for coordinate conversion
  (2026-10-12, branch `feature/detector-tracker-bridge`): `python -m objhist_detection.detect`
  writes one `SessionDetections` file per session with EXIF or manifest capture times
  ([ADR 0005](adr/0005-detector-output-file-for-the-tracker.md), proposed). Ran on the test
  session: 2 frames, 12 detections, the same as `preview`. Tests in
  `packages/detection/tests/test_detect.py` and `test_capture_times.py`.
- [x] Justin agrees to the detector output file format (ADR 0005) (2026-11-17); the tracker
  reads it unchanged, and the ADR is marked accepted.
- [x] Rerunnable detector scoring (2026-10-12, branch `feature/detector-scoring`):
  `python -m objhist_evaluation.score_detections` counts correct, wrong-class, missed, and false
  boxes per class from `detect` output; it reproduced the recorded test comparison exactly.
  Tests in `packages/evaluation/tests/`.
- [x] YOLO26s on the full data (2026-10-13): on held-out session 1643 it finds 40 of 48
  cutlery pieces (nano 34) and 104 of 112 objects, mAP50-95 0.830. Chosen on that same session,
  so it needs confirming on a new test session.
- [x] Three kitchens, random split (2026-10-27/28): the best model,
  `yolo26s-counter-random-relabeled-flipud-2026-10-28-1280-e15`, finds 189 of 203 pieces of
  cutlery (93%), mAP50-95 0.934, on 68 test photos; see
  [detector results](detector-results.md#random-split-runs-2026-10-21-to-2026-10-28).
- [ ] Score the best model on a new, unseen session (ideally a new place or night, with piles
  and partly hidden cutlery) for an honest result.
- [ ] Choose and record the confidence threshold on the validation split.

**Exit test:** mAP50 and mAP50-95 on the frozen test split, compared with the zero-shot baseline.

## Milestone 3: tracking and history (lead: Justin)

Work so far is on branch `feature/tracking` (2026-11-17, not yet merged), in
`packages/tracking`, including the counting tracker (`class-count-v1`,
[ADR 0007](adr/0007-class-count-history.md), accepted 2026-12-06), added 2026-12-05.

- [ ] Association by position and DINOv2/CLIP appearance embeddings across snapshots.
  Position and DINOv2 are implemented (`tracker.py`), with optional camera-movement
  compensation from the boxes (`camera_alignment.py`) and two-stage matching that follows moved
  objects by appearance. CLIP is not implemented, and accuracy on real photos is not yet
  acceptable (results below).
- [ ] Compare DINOv2 and CLIP embeddings on the validation scenarios; record the choice.
  No tracking validation split exists yet.
- [ ] Added, removed, and moved events with placement intervals between snapshots.
  Added and removed are written with intervals between two photos (an object present in the
  first photo gets an open start). The class-count tracker `class-count-v2` (2026-12-11,
  revised 2026-12-12, [ADR 0012](adr/0012-class-count-moves.md), proposed) also writes moved
  events per class. It compares positions directly, assuming a fixed camera such as a phone
  stand, so handheld sessions get false moves wherever the camera shifted. Its threshold
  (0.08 long-side units) still needs agreement in the
  [evaluation protocol](evaluation-protocol.md), and no labelled moves exist to measure it.
  The object tracker writes no moves; observations keep every position.
  The history service serves the recorded moves and the web console shows them (2026-12-11,
  `feature/moves-on-website`): a Moves tab (class filter, oldest or newest first, or most moves
  first; while a class is chosen the « Move » stepper and the M key step through that class)
  and, on the photo a move arrived in, its old spot (where its box stood, the camera assumed
  fixed) and an arrow, with "moved" tags laid out so they do not cover each other. The Compare
  tab lists the moves between any two photos, marking those that may have happened just
  outside them; the session summary counts them by class; In photo tells a moved box where it
  came from or goes; Where draws a
  class's moves over its density with camera correction on (the tab's default), numbered, with
  a list of their times that opens each move's photo, leaving out (and counting) moves whose
  photos are not in that frame (Moves and Where share the chosen class, and the M key follows
  it on both); and the 3D counter draws the old spot and an arc when it lies in view. The open
  tab, chosen class, Compare tab photos and the 3D view are kept in the page address
  (`?tab=moves&class=cup`, `?tab=compare&from=3&to=60`, `&stage=3d`) and in each history entry,
  so reloads, links, Back and Forward keep the view; stepping to another session keeps the tab,
  class and 3D view;
  the landing page links to each tab. The Where map picks out the move for the photo shown (or
  the list row pointed at), its numbers open their photos, and "Enlarge map" shows it as
  large as the window allows. Each
  move, and each pair of taken away then put down, has a Compare button that opens its two photos
  large with the path in words.
  The assistant reads moves through Justin's read-only `class_moves` tool (prompt v14): per
  class, with each move's regions, interval and camera (`fixed` or `lined_up`), from the same
  moves run per session as the Moves tab, and "not recorded" only for sessions without one; its
  answers link to the photos the moves arrived in. Before an answer is shown, the agent checks its
  times and counts against its own lookups and sends it back once to be corrected when one is not
  there (`MAX_CORRECTIONS`), telling it to look up again what an earlier question already looked up;
  the page still flags any that stay unmatched. Runs recorded before the fixed-camera change
  (2026-12-12) lined photos up first; the console says "between photos that could be lined up"
  for those. Tested with synthetic
  histories and stubbed tool calls only; no live answers about moves have been evaluated.
  A Download CSV button in the session bar saves the session (`apps/web/lib/history-csv.ts`):
  one row per change and move with the session, both photo times (local clock times a
  spreadsheet reads, plus their UTC offset) and photo numbers, and marker rows when moves were
  not recorded or the changes were cut short.
  Uploaded videos record moves too. Browser
  check on the synthetic demo at 1440x900 and 390x844, and on the real history by reading the
  page (no screenshots of real photos).
- [x] Rule that keeps missed detections and occlusion distinct from removal (2026-11-17):
  removal needs 2 processed photos in a row without the object (`REMOVAL_MISSING_FRAMES`,
  provisional), dated between the last photo it was seen in and the first it was missing from;
  missing only at a session's end gives no event. Tests in `test_tracker.py`.
- [x] SQLite history store with a documented schema and ordered migrations (2026-11-17):
  migrations `0001`–`0003` with recorded hashes, documented in
  [ADR 0006](adr/0006-history-store-schema-and-detection-import.md) (accepted 2026-12-06).
  Tests in `test_history_store.py`, `test_import_detections.py`, `test_tracker_tables.py`, and
  `test_embed_detections.py`.
- [x] Unit tests for duplicates, occlusion, swaps, and empty frames (2026-11-17): 96 tracking
  tests on synthetic detections and stub embeddings, including identical cups, cups that trade
  places, camera moves, a moved object, one missed photo, and empty photos. The counting
  tracker adds 36 (`test_class_counter.py`, `test_count_session.py`): missed and doubled
  detections, counts that wander or flicker, empty photos, changes unconfirmed at a session's
  end, and the swap it cannot see.

**Real-data runs (2026-11-17, informal):** the current best detector
(`yolo26s-counter-random-relabeled-flipud-2026-10-28-1280-e15`, single pass at 1280 px) on all
19 sessions gave 3,067 detections in 450 photos; these photos are in its training data, so the
detections are better than on new photos. DINOv2 (`facebook/dinov2-small`, revision
`ed25f3a31f01632728cabb09d1542f84ab7b0056`) embedded every detection locally. The first
kitchen's 8 sessions (145 photos) hold the same seven objects in every photo, with one or two
moved between shots (data card, change logs, and Benoy, 2026-11-17), so the correct history is
56 objects with no added or removed events after the first photo:

| Tracker version | Objects (truth 56) | False added | False removed |
| --- | --- | --- | --- |
| `appearance-aligned-v2` (DINOv2, alignment, two-stage) | 222 | 167 | 156 |
| `appearance-gated-v1` (DINOv2) | 244 | 189 | 177 |
| `position-centre-v1` (baseline) | 313 | 258 | 243 |
| `appearance-aligned-v1` | 349 | 294 | 277 |
| `position-aligned-v1` | 362 | 307 | 290 |

All thresholds are provisional and were chosen while looking at these sessions, so these are
not evaluation results. Cutlery causes most errors: the one knife in each first-kitchen session
scores below the 0.5 similarity threshold against itself in 55% of consecutive photos (fork
44%, spoon 29%; cups 4%). Next: split these sessions into tuning and held-out sets in the
evaluation protocol before tuning.

**Counting tracker runs (2026-12-05, informal):** `class-count-v1` (2-photo confirmation) on
the same detections, all 19 sessions, run on a copy of the history:

```sh
uv run python -m objhist_tracking.count_session $(ls data/raw/sequences) --history <copy>
```

On the first kitchen it gave **1 false event** after the first photo, against 323 for
`appearance-aligned-v2`: in `2026-10-12-1635` the spoon was missed in the first photo and so
recorded as added between the first and second. Every session started and ended at the
seven-object list, but the 3 second-kitchen sessions gave 16 more events: in `-1055` the glass
was missed in the first photo (1 event, the same kind as the spoon), and `-1140` (9) and
`-1155` (6) show removed-then-added pairs of a plate, fork, spoon, or knife 2 to 4 photos
apart, which the 2-photo rule does not filter. Whether those objects really left the counter
is not recorded, so they are not counted as false here. The third kitchen's 8 sessions gave no
events. No session has a record of real changes, so this measures false events only; whether
counting catches real additions and removals is tested only on synthetic sequences.

**Exit test:** synthetic `FrameDetections` sequences produce the expected event log, including
the edge cases above.

## Milestone 4: generative AI assistant (joint)

- [ ] Allowlisted, read-only history query tools with strict input schemas over SQLite.
  `class_neighbours` (2026-12-13, prompt v12; plain customer wording in v13) answers what an object was near over many photos:
  per other class, in how many photos its box was the nearest, with the position words; the
  prompt bans close, near, next to and similar words for boxes. Tested on synthetic histories and
  run over the real Dec 9 session; no live answers evaluated.
  `class_durations` (prompt v14) gives how long things were gone or on the counter as the
  shortest and longest the photos allow, and marks every span that could be the longest or
  shortest (`packages/assistant/src/objhist_assistant/durations.py`); `session_summary` gives a
  session's first and last photo with their counts, changes, things put down and taken away,
  and moves. Both tested on synthetic histories and run over the real Dec 9 session (its
  absence ranges match a hand calculation); no live answers evaluated.
- [ ] Claude tool-use loop with `claude-opus-5-5`; refusal and API errors shown clearly.
- [ ] Answers cite history records and say "unknown" when evidence is missing.
- [x] FastAPI history service exposing the assistant and read-only history endpoints
  (`packages/service`, 2026-12-08): sessions, photos, counts, events, snapshots, downscaled
  metadata-free photos and `/ask`, with RFC 9457 errors. Tested with a synthetic demo history
  and a stubbed Claude API (`packages/service/tests`); the web app's recorded responses are
  checked for freshness.
- [x] Next.js question page with loading, error, unreachable-service, and missing-key states
  (2026-12-08). Manual browser check on the synthetic demo at 1440, 768 and 360 px: keyboard
  slider and change navigation, the change list, live questions with evidence links, the
  service stopped, and a missing history. The missing-key state is covered by recorded
  responses only.
- [x] Latest snapshot with labeled boxes and a "What changed" list of the session's changes
  (a sentence, the interval, and the photos before and after each), with an object list per
  photo as the text alternative, 2026-12-09. Per class rather than per object, following
  [ADR 0007](adr/0007-class-count-history.md). With more than three changes the list has a
  class filter and an oldest/newest order, as the Moves tab has (2026-12-12). Where some
  change's estimate is under 99%, a third order, "Least sure first", lists the doubtful ones
  first; only those are worded, as "N% likely it really happened (estimate)".
- [x] Product redesign (Counterlog, 2026-12-09): a landing page at `/`, with a drawn
  10-photo demo built into the app (no service needed), and the notebook moved to `/app`.
  The design system is in `apps/web/DESIGN.md`. Manual browser check on the synthetic demo at
  1440x900 and 390x844 (motion on and reduced), and for page overflow at 768 and 320 px (the
  400% zoom reflow width); switching sessions resets the notebook and keeps the conversation.
- [x] Landing hero: one Blender render of the demo morning's 9:42 am photo (all six classes,
  labelled "Rendered in Blender, not a real kitchen"), each object clickable on the outline
  traced from the render's click map, opening that class's morning from the exported demo
  history and zooming the print onto that object's close-up (a second Blender render from the
  same camera with a narrower lens, so it lines up with the crop; the rest of the counter is
  dimmed); object buttons and a summary table give the same history without a mouse,
  2026-12-09. Scripts in `apps/web/scripts/counter-render/`. Manual browser check at 1440x900,
  768x1024 and 390x844 (click, hover, keyboard, no page overflow). Not used for training or
  evaluation.
- [x] Far-future console redesign (2026-12-09, `docs/plans/2026-12-09-far-future-console-design.md`):
  the site moves from the lab-notebook look to a dark-only observatory console (navy, ice cyan,
  one amber warning colour, JetBrains Mono readouts, corner-bracket frames; `apps/web/DESIGN.md`).
  The landing page gets a once-per-session boot sequence, a beam scan over the Blender render
  with a Freestyle wireframe band (`scene.py --wireframe`), an amber lock-on on the demo's latest
  change with its real interval, and sections that assemble on scroll; `/app` keeps the same
  look with one scan line per photo and a confidence bar per change. Contrast of every token pair
  is tested (`tests/palette.test.ts`). Browser check on the landing page and the synthetic demo
  `/app` at 1440x900 and 390x844 (no page overflow), reduced motion on and off (no boot, no beam,
  readouts complete), keyboard zoom and Esc; screenshots of synthetic panels only.
- [x] Landing page journey (2026-12-09, `docs/plans/2026-12-09-counter-journey.md`): a Blender
  night shot behind the headline that plays on arrival (a 6.5 s, 30 fps video with motion blur: the
  counter assembles out of a navy void under a pendant light, objects dropping in as holograms;
  Replay plays it again), the
  scan with a pointer tilt, and a "Film it" page for video sessions whose illustrated motion
  trace keeps frames by the service's own rule (`lib/video-story.ts`, `tests/video-story.test.ts`).
  The 3D stage and the top-down replay were removed at Benoy's request. Browser check at 1440x900,
  1024x768, 768x1024 and 390x844, reduced motion on and off; not yet at 200% zoom.
- [x] Blender renders in the console (2026-12-09, `docs/plans/2026-12-09-console-renders.md`): a
  turnable 3D view of a photo's detections (uncertain ones as holograms), a cyan glow for what
  a confirmed change put down and an amber hologram where what it took away stood, rendered class icons in the change log, a
  "how to prop the phone" clip in the upload panel, a job picture in step with real progress, and
  an empty-counter render. Synthetic renders only; nothing is drawn that the service did not
  return.
- [x] Stage extras (2026-12-09): Before / after wipe between a change's two photos
  (`components/before-after.tsx`, `lib/wipe.ts`); class names in assistant answers that open the
  change's photo with that class picked out (`splitMentions` in `lib/answer-text.ts`, `focus` URL
  parameter); and a "How long here?" strip across the session (`lib/spot-strip.ts`). Display only:
  they read the service's changes, lookups and spot answers. Browser check at 1440x1000 and
  390x844 on the synthetic demo, the answer from a stubbed `/api/ask` reply.
- [x] 3D history (2026-12-10): in the 3D view, objects a confirmed change took away earlier in
  the session stand as amber holograms where they were last seen, labelled with their interval
  and listed in text; choosing one opens its last-seen photo. "Replay changes" plays the
  session's confirmed changes once from the first photo's detections (a stepper under reduced
  motion). Display only: the rule for which removals show, the placement (the photo holograms'
  matcher) and the replay steps are in `lib/stage-history.ts` (`tests/stage-history.test.ts`),
  with a per-session snapshot cache (`lib/snapshot-cache.ts`). Browser check on the synthetic
  demo at 1440x900 and 390x844, reduced motion on and off, keyboard; not at 200% zoom or 768 px.
- [x] One-screen console (2026-12-10): from 1024 px `/app` fits the window. The photo fits the
  height left (`.stage-fit` in `app/console-layout.css`), with one transport under it (slider,
  photo and change steps, time-lapse), and a side panel with tabs for Ask, In photo, Changes,
  Compare, Detector and Where (`components/console-panel.tsx`, `lib/console-panel.ts`), each
  scrolling by itself. Sessions are an "All sessions" menu with earlier and later steps
  (`components/session-bar.tsx`), and "Add a video" opens a dialog. Phones stack the same
  pieces. Browser check on the synthetic demo at 1440x900, 1280x800, 1024x768, 768x1024 and
  390x844 (no page overflow; 1440x900 went from 7,289 px tall to one screen plus the footer).
  Not checked: 200% zoom, a real touch device.
  On a touch screen a sideways swipe across the photo (at 1×) steps to the next or previous
  photo, so a phone need not scroll to the arrows for each one (2026-12-12; emulated touch at
  390x844, where a vertical swipe still scrolls; not on a real phone).
- [x] Landing page Instruments (2026-12-10): the Privacy section is gone (its points remain in
  Questions), and Instruments moves to page 04, before "How it works", redrawn as a map of the
  one-screen console and nine channel cards (sessions, the photo, transport, and the six panel
  tabs) whose drawings come from the demo morning's exported history. Browser check at 1440x900,
  1024x768, 768x1024 and 390x844 (no page overflow), reduced motion on and off.
- [x] Landing Lock on reads the latest session (2026-12-10): an async server component in a
  Suspense boundary (`components/landing/latest-session-explorer.tsx`) asks the history service
  at request time for its newest session (photos and boxes, events, a check that the photo file
  exists) and stages the photo that confirmed the latest change, labelled with the history's
  description; nothing is written to `public/`. Unreachable, empty, inconsistent or slow (5 s for
  all requests) falls back to the Blender demo and says why. Selection, change mapping and
  fallbacks are tested on synthetic fixtures (`tests/landing-live.test.ts`). Browser check on the
  synthetic demo service only, at 1440x900 and 390x844 with reduced motion; not yet seen on a
  real session (portrait video frames are capped at 78% of the viewport height) or with the
  service stopped.
- [x] Video sessions (2026-12-09, ADR 0010, accepted 2026-12-11): upload a phone video on `/app` and the
  service turns it into a session: still frames every half second
  (`objhist_detection.video_frames`, with `motion.csv`; change confidence then uses the
  motion prior `count-prob-v1-motion`), the served detector, a history backup, import and
  `class-count-v1`, then an in-place reload. Tested on synthetic videos (frame choice, moving
  camera, metadata start times) and with scripted steps around the real import and count;
  one real end-to-end run (GPU detector) on a copy of the history with a synthetic 20 s video,
  and a browser check of the panel at 1440x900 and 390x844. Not yet tried on a real phone
  recording.
- [x] Session names (2026-12-10, ADR 0011, accepted 2026-12-11): name a session
  when uploading a video or rename it from the session bar; names live in the service's
  `session-names.json`, not the history (`PUT /sessions/{id}/name`, `name` on `/sessions`).
  The upload form asks when recording started only when the video has no time of its own
  (`failure_reason: start_time_missing`). Service and web unit tests and a curl check on a
  copy of the synthetic demo; browser check pending.
- [x] The history service answers overlapping requests (2026-12-09): the shared read-only
  SQLite connection runs one reader query at a time. Before, the page's parallel requests could
  fail with "bad parameter or other API misuse" or show the detector's counts as zero.
- [ ] Tests with stubbed model responses, including rejected tool calls.

**Exit test:** a fixed question set over a recorded history answered correctly, with no
invented times or locations.

## Milestone 5: evaluation (joint)

- [ ] Freeze the [evaluation protocol](evaluation-protocol.md) thresholds before evaluating.
- [ ] Provide scripted scenario sequences for every listed condition and annotate their
  ground-truth changes.
- [ ] Implement event matching and metrics with unit tests.
- [ ] Run the IoU-only baseline, DINOv2, and CLIP association on the same scenarios.

**Exit test:** a results table of event precision/recall per condition, identity switches,
placement-interval coverage, and assistant accuracy, reproducible from recorded commands.

## Milestone 6: final report and demo

- [ ] End-to-end demo from new snapshots to an assistant answer.
- [ ] Final report with methods, results, failures, and limitations.

## Decisions to settle

- [x] LLM provider: Claude API, default model `claude-opus-5-5` (2026-10-08,
  [ADR 0002](adr/0002-assistant-claude-sqlite-web.md)).
- [x] History store: SQLite, opened read-only by the assistant (2026-10-08, ADR 0002).
- [x] Interface: a web page served by a Python backend (2026-10-08, ADR 0002).
- [x] Appearance features: deep embeddings, DINOv2 by default with CLIP compared on validation
  scenarios (2026-10-09, [ADR 0003](adr/0003-appearance-embeddings-and-provided-dataset.md)).
- [x] Capture hardware: out of scope; Benoy provides the image dataset (2026-10-09, ADR 0003).
  The snapshot interval is whatever the provided sequences use, recorded in the data card.
- [x] Web page stack: Next.js front end and FastAPI history service (2026-10-09,
  [ADR 0004](adr/0004-nextjs-front-end.md)).
- [x] `main` branch protection enabled (2026-10-08): PR with 1 approval, stale approvals
  dismissed, `python` and `javascript` checks required on an up-to-date branch, conversations resolved, no force
  pushes or deletion. Admin bypass stays available until Justin is a collaborator.
- [x] Coding agents may view Benoy's counter photos (downscaled, metadata removed, no people)
  for label review and error analysis (2026-10-12, Benoy's decision for his own photos; see
  AGENTS.md). Justin to be told; his images still need both contributors' agreement.
- [ ] Add Justin as a repository collaborator and to `.github/CODEOWNERS`.
