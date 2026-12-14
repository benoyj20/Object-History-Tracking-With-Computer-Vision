# Physical Version Control for Object History Tracking

A phone camera takes snapshots of a shared kitchen counter over time. This project turns those
snapshots into a history of the counter: what is on it, when each thing was put down or taken
away, and what moved. Because the photos are snapshots, every change is reported as the
interval between the last photo before it and the first photo after it, never as a single
exact time. A web page shows the history photo by photo, and an assistant answers questions
such as "when was the plate taken away?" from it.

CS5330 Computer Vision final project, Northeastern University, by Justin Gubbens and Benoy Joseph.

**Status: complete.** Final submission, 13 December 2026. The whole system, from photos or a
phone video to a history on the website and answers from the assistant, is built, tested and
merged into `main`. [Project status](#project-status) says what was measured and what was not.

## Run the demo

One command runs the whole system on real data in `demo/`. Run it from the repository root:

```sh
uv run --no-env-file --all-packages --extra cpu python -m objhist_service.full_demo
```

With an NVIDIA GPU, use `--extra cu130` in place of `--extra cpu`. You need
[uv](https://docs.astral.sh/uv/), Node.js 22+ and pnpm 10. The first run installs PyTorch and
the web app's packages, so it takes a few minutes. In a checkout that is already set up,
`make demo` does the same.

The terminal explains each step and what its result shows:

1. **Detector.** The trained model finds the objects in three photos from three kitchens and
   draws boxes on copies in `demo/output/`.
2. **Detection on a real session.** It runs on 36 photos taken from a phone video of 9 December
   2026, and one photo's detections are shown as a table.
3. **Recording the history.** The detections are saved, counted, and checked for moves in a new
   SQLite history.
4. **The history.** Each change is printed with its interval and time zone. The session has
   22 changes.
5. **The assistant.** Three answers recorded with Claude on this same history are shown, with
   the lookups behind each one and the check of its times and counts.
6. **The website.** The history service and the web page start, and
   http://127.0.0.1:3000/app opens on the session. Press Ctrl+C to stop both.

The Ask tab answers live questions once a Claude key is set. Put `ANTHROPIC_API_KEY=...` in a
`.env` file in the repository root and reload the page. The key can be added while the demo
runs; there is no need to restart. Without a key, everything else works.

The demo's photos and model weights are real, so they are handed out with the submission and
kept out of Git. [demo/README.md](demo/README.md) lists the files, shows sample output, and
gives the manual commands.

## Project status

| Part | Status | What shows it works |
| --- | --- | --- |
| Detector | Complete | A fine-tuned YOLO26s. On 68 held-out photos it finds 453 of 470 objects and 189 of 203 pieces of cutlery (93%), mAP50-95 0.934. |
| Object history | Complete | The counting tracker records, per class, what was put down and taken away, each with its interval. A change counts only if the new count holds in 2 photos in a row. |
| Moves | Complete, for a fixed camera | A second run per session records what moved on the counter, assuming the phone stays still (for example on a stand). |
| Assistant | Complete | Claude answers through read-only, allowlisted history lookups. Before an answer is shown, every time and count in it is checked against those lookups. |
| History service and website | Complete | A FastAPI service owns the history, the photos and the Claude key. The Next.js site (Counterlog) shows photos with boxes, counts, changes, moves, comparisons, a 3D counter and the Ask tab. |
| Sessions from phone videos | Complete | Upload a video on the website. The service picks still frames, runs the detector, and adds the session to the history. |
| Tests and CI | Complete | About 960 Python tests and 393 web tests, run by GitHub Actions on every pull request. |
| Evaluation | Detector scored; history not scored | Detector runs are scored in [detector results](docs/detector-results.md). Scripted scenarios with a record of the true changes were never captured, so the history's event precision and recall are not measured. |

### What the results do and do not show

- **The detector score is optimistic.** The test photos come from a random split by photo, so
  very similar photos from the same moments can be in the training data. An earlier model found
  only 50% of the cutlery in a kitchen it had never seen. A new, unseen session is still needed
  for an honest score.
- **History accuracy was checked informally.** The first kitchen's 8 sessions keep the same
  seven objects in every photo. On them the counting tracker (`class-count-v1`, 5 December)
  recorded 1 false change, against 323 for the best object-identity tracker. This measures
  false changes only. Whether real changes are caught is tested on synthetic sequences.
- **Counting cannot tell two objects of one class apart.** It knows that one of two cups left,
  not which one, and it does not see two cups trading places.
- **The object-identity tracker is experimental.** It matches each detection to an object by
  position and DINOv2 appearance (`objhist_tracking.track_session`). It still reports about four
  times too many objects (222 against 56), mostly because cutlery looks different from photo to
  photo. The website and the assistant use the counting history instead. CLIP was not compared.
- **Moves assume a fixed camera.** With a handheld phone, the camera's own shifts can show up as
  moves. The move threshold has not been checked against labelled moves.
- **The assistant was not scored on scenarios.** It is tested with stubbed model responses.
  Live answers were checked one by one, including the three recorded in the demo, where every
  time and count matched the history.
- **The demo session has no ground truth.** Its 22 changes are what the system recorded, not a
  scored result.

## How it works

1. **Detect.** A YOLO26s model, fine-tuned on Kaggle close-ups and 449 labelled counter photos
   from three kitchens, finds cups, glasses, plates, forks, knives and spoons in each photo
   (`objhist_detection.detect`). It writes one JSON file per session
   ([ADR 0005](docs/adr/0005-detector-output-file-for-the-tracker.md)).
2. **Store.** `objhist_tracking.import_detections` saves the detections, with each photo's
   capture time and time zone, in a SQLite history with versioned migrations
   ([ADR 0006](docs/adr/0006-history-store-schema-and-detection-import.md)).
3. **Count.** `objhist_tracking.count_session` turns the per-class counts into added and removed
   events with their intervals ([ADR 0007](docs/adr/0007-class-count-history.md)). A missed
   detection in one photo is not a removal. With `--moves`, a second run also records moves
   ([ADR 0012](docs/adr/0012-class-count-moves.md)).
4. **Serve.** The history service (`packages/service`, FastAPI) reads the history read-only and
   serves it, the photos (downscaled, with EXIF and GPS removed) and the assistant
   ([ADR 0008](docs/adr/0008-history-service-api.md)).
5. **Show and ask.** The Next.js website shows the history. The assistant (`packages/assistant`)
   answers with Claude (default model `claude-opus-5-5`) through read-only lookups, and says
   when the history does not hold the answer.

## Data

The 450 counter photos (19 sessions with capture times), the labels, the train/val/test split
and the trained models are not in GitHub. The photos are private and the files are large. Ask
Benoy for the private data package; [data/README.md](data/README.md) describes the layout. The
Kaggle close-ups used in training are not in the package either, because their rules forbid
redistribution. For retraining only, download them from
[Kaggle Kitchenware Classification](https://www.kaggle.com/competitions/kitchenware-classification/data)
(sign in and accept the rules on the Rules tab first). The [data card](docs/data-card.md)
records sources, licences and splits.

## Quick start

Prerequisites: [uv](https://docs.astral.sh/uv/), Node.js 22+, pnpm 10, and Git. GNU Make is
optional; every target in the `Makefile` is a single `uv` command you can run directly. For GPU
training, an NVIDIA driver 580 or newer (check with `nvidia-smi`).

```sh
# NVIDIA GPU (CUDA 13.0 PyTorch build)
uv sync --all-packages --extra cu130      # or: make bootstrap
uv run python -m objhist_detection.env_check --require-cuda   # or: make env-check

# macOS (Apple Silicon) and machines without NVIDIA GPUs
uv sync --all-packages --extra cpu        # or: make bootstrap TORCH=cpu
```

Detector commands run on the first NVIDIA GPU by default. Elsewhere, pass `--device auto`
(CUDA, then Apple's GPU, then the CPU), `--device mps` or `--device cpu`. Training is only
practical on an NVIDIA GPU.

Install the web app's dependencies with `pnpm install`; [Run the web page](#run-the-web-page)
explains how to start it with the history service.

uv installs Python 3.12 automatically if needed. Always pass one of the two extras; a plain
`uv sync` falls back to the default PyPI PyTorch build, which is CPU-only on Windows.

Run the checks used by CI (or everything at once with `make check`):

```sh
uv run ruff check .
uv run ruff format --check .
uv run pytest
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

Run the best detector on every session (after unpacking the data package; add
`--device auto` without an NVIDIA GPU):

```sh
uv run python -m objhist_detection.detect --no-tiled \
    --weights runs/detect/yolo26s-counter-random-relabeled-flipud-2026-10-28-1280-e15/weights/best.pt
```

Once a dataset is in place (see [data/README.md](data/README.md)), fine-tune YOLO26:

```sh
make train DATA=data/processed/kitchen/data.yaml EPOCHS=100
make train DATA=... RUN_NAME=<new name> TRAIN_ARGS="flipud=0.5"   # extra Ultralytics arguments
```

Every `make train` run is also recorded in MLflow; see the next section.

## Run the web page

The site in `apps/web` (product name Counterlog) has two pages. `/` is the landing page: it
explains the product with a built-in, drawn demo and needs no service. `/app` is the counter
console itself: a history photo by photo, with the boxes found in each photo, the confirmed
count of each class, every count change as the interval between two photos, where things moved
on the counter, and a question box answered by the assistant. It talks only to the history service
(`packages/service`, FastAPI), which owns the SQLite history, the photos and the Claude key;
the browser never sees any of them. Run both in two terminals:

```sh
make service      # http://127.0.0.1:8000 (API docs at /docs); reads .env itself
make dev-web      # http://127.0.0.1:3000 (landing page), http://127.0.0.1:3000/app (console)
```

The service reads `OBJHIST_HISTORY_PATH` (default `data/histories/history.sqlite`), the photos
under `OBJHIST_SEQUENCES_DIR` (default `data/raw/sequences`) and `OBJHIST_ASSISTANT_PRESET`
for the tracker run to show; see `.env.example`. Photos reach the browser only as downscaled
WebP copies with EXIF and GPS removed, cached under `OBJHIST_THUMBNAIL_DIR`. Session names given
on the page are kept in the service's own `session-names.json` next to the history
(`OBJHIST_SESSION_NAMES_PATH`); the history itself is not changed by a rename. Restart the
service after the history changes. Without a Claude key (`ANTHROPIC_API_KEY` in `.env`, or
`ant auth login`), the page still shows the history and says the assistant is not set up. The
service checks for the key again on each page load and question, so a key added or corrected
later needs only a page reload.

The console's address names the view, so it can be bookmarked or opened again later:
`/app?session=<id>&photo=<id>&tab=moves&class=cup` opens that session and photo with the Moves
tab filtered to cups (`tab` is one of `photo`, `changes`, `moves`, `compare`, `detector`,
`where`; Ask is the default). In the Compare tab, `from` and `to` name its two photos by number
(`&tab=compare&from=3&to=60`; without `to` it follows the photo shown), and `&stage=3d` shows
the 3D counter instead of the photo. Stepping to another session keeps the tab, class and 3D
view. Back and Forward return to each view as it was left. Answers from the assistant stay
with their session in the browser tab until **New conversation**, and a question typed but not
sent is kept with its session too. On a touch screen, swipe the photo sideways to step through
the session.

### Add a session from a phone video

On `/app`, **Add a video** takes an MP4 or MOV recorded with the phone propped still while you
put things down, move them and take them away (pause about two seconds after each change). The
service does the rest and the new session appears without a restart:

1. It looks at the video every half second and keeps a frame only when nothing moved during
   the second before it, so hands are out of the way; long still stretches keep their first
   and last frame and one every 10 seconds. A moving camera is refused. `motion.csv` records
   which frames come right after motion, and the change-confidence estimate uses it.
   "Nothing moved" means under 2.5% of the picture changed, so small leftover motion such as
   a hand resting at the edge does not hide a settled moment; `OBJHIST_VIDEO_STILL_MOTION_SHARE`
   (or `--still-motion-share`) sets another value. The frame picker reports the value it used.
2. Each frame's time is the video's start time (from the file; only when the file has none
   does the page ask when recording started) plus its position in the video.
3. It runs the served detector on the frames (`OBJHIST_VIDEO_WEIGHTS`, on
   `OBJHIST_VIDEO_DEVICE`), backs up the history, imports the detections and counts them.

Frames go to `data/raw/video-sessions/<video-...>/`, kept apart from the photo sessions so the
labelling tools never put them into a split. The same steps by hand:

```sh
uv run python -m objhist_detection.video_frames <video> --out-dir data/raw/video-sessions
uv run python -m objhist_detection.detect --no-tiled --weights <best.pt> --session <video-...>     --sequences-dir data/raw/video-sessions --out-dir data/interim/detections-video
```

then `import_detections` and `count_session` as for photos. Design and thresholds:
[docs/plans/2026-12-09-video-sessions.md](docs/plans/2026-12-09-video-sessions.md).

### Record where things moved

The console's moves (the Moves tab, the arrows on the photo and the 3D counter, and the move
counts in Compare, Where and the session list) come from a second counting run per session that
compares where boxes stand, assuming a fixed camera such as a phone stand
([ADR 0012](docs/adr/0012-class-count-moves.md)); a handheld camera's shifts can show up as
moves. Uploaded videos get it
automatically. For photo sessions, back up the history, then run it with the same detector and
confidence threshold as the session's counting run, and restart the service:

```sh
uv run python -m objhist_tracking.count_session <sessions> --moves [--min-confidence <same>]
```

It reads only the stored detections, not the photos. The first run migrates the history to schema 5, which older code
refuses to write to. Until a session has this run, the page says its moves were not recorded,
which is not the same as nothing having moved.

To trace each question (its Claude requests, history lookups and answer check), set
`OBJHIST_MLFLOW_TRACKING_URI=sqlite:///runs/mlflow/mlflow.db` in `.env` and restart the service;
`make mlflow-ui` then lists them in the `objhist-assistant` experiment's Traces tab.

To try the page without real photos, build the synthetic demo history (drawn photos, made-up
times, nothing real) and point the service at it with the variables it prints:

```sh
make demo-history                 # writes data/interim/demo-history
OBJHIST_HISTORY_PATH=data/interim/demo-history/history.sqlite OBJHIST_SEQUENCES_DIR=data/interim/demo-history/sequences OBJHIST_ASSISTANT_PRESET=data/interim/demo-history/preset.toml make service
```

The web app's tests parse responses recorded from that demo (`apps/web/tests/fixtures/`).
After changing a service response, run `make fixtures` and update `apps/web/lib/schemas.ts`
to match; a service test fails while the recorded files are out of date.

The site uses the Archivo and Architects Daughter fonts (SIL Open Font License 1.1, from the
`@fontsource-variable/archivo` and `@fontsource/architects-daughter` npm packages), bundled and
served by the app itself, so the site makes no requests to font services. Its design system is
written down in `apps/web/DESIGN.md`.

## Experiment tracking (MLflow)

All detector training runs are in a local MLflow store, `runs/mlflow/` (ignored by Git), so they
can be compared side by side. MLflow complements
[docs/detector-results.md](docs/detector-results.md), where every run is still written up.

### Open the UI

```sh
make mlflow-ui    # or: uv run mlflow ui --backend-store-uri sqlite:///runs/mlflow/mlflow.db
```

Then open <http://127.0.0.1:5000> and the **objhist-detector** experiment.

| Tab | What it shows |
| --- | --- |
| **Runs** (<http://127.0.0.1:5000/#/experiments/1/runs>) | One row per training run. Click a name for its parameters, per-epoch curves, tags (folder, checkpoint SHA-256) and artifacts (plots, `results.csv`, score files). Tick several runs and click **Compare** for side-by-side curves. Use **Columns** to add held-out scores, for example search "cutlery". |
| **Models** | One model per run: its checkpoint (`best.pt` unless chosen otherwise), the validation metrics of that epoch, and the held-out scores of those weights. The current best model has the tag `objhist.current_best = true`. |
| Evaluation runs, Traces, and other GenAI tabs | Not used. They are for LLM apps and stay empty for training runs. |

### What is recorded

- **Live, during `make train`:** Ultralytics' MLflow callback logs parameters, per-epoch metrics,
  plots, and weights. Afterwards `make train` tags the run with its checkpoint hashes, adds its
  model, and updates the current best (see below). `make train` refuses a `RUN_NAME` whose folder
  or MLflow run already exists.
- **Older runs:** runs trained before MLflow was added were imported from their `args.yaml` and
  `results.csv`. Their weights stay in `runs/`; MLflow records each checkpoint's path and SHA-256.
- **Held-out scores:** `objhist_evaluation.score_detections --json-out` results, attached to the
  run and model whose weights they scored (matched by SHA-256), as
  `score/<dataset>/<split>/<settings>/<count>` metrics.

### Commands

```sh
# Add run folders trained outside `make train`, then their models (Models tab)
uv run python -m objhist_detection.experiment_tracking import-runs runs/detect runs/detect/old
uv run python -m objhist_detection.experiment_tracking log-models

# Attach held-out scores (after log-models, so they also reach the models)
uv run python -m objhist_detection.experiment_tracking import-scores data/interim/scores/*.json

# Choose the best model by hand, or represent a run by last.pt instead of best.pt
uv run python -m objhist_detection.experiment_tracking log-models --current-best <run name>
uv run python -m objhist_detection.experiment_tracking log-models --checkpoint <run name>=last
```

Every command is safe to rerun and exits 1 if something was left unrecorded, for example a score
whose weights match no run, or different counts already logged under the same dataset name.

### Current best model

The current best is the flip run, `yolo26s-counter-random-relabeled-flipud-2026-10-28-1280-e15`,
chosen by Benoy. After each `make train`, the tag moves automatically (`log-models --auto-best`)
to the new run only if its validation mAP50-95 beats the current best's on the same `data`
config. Ties keep the current best, older runs never take the tag back, and the test split is
never used. A run on a new dataset has a different validation set, so it only becomes the
current best by hand.

### Plain `yolo` runs

A plain `yolo detect train`, outside `make train`, is only logged when
`MLFLOW_TRACKING_URI=sqlite:///runs/mlflow/mlflow.db` and `MLFLOW_EXPERIMENT_NAME=objhist-detector`
are set (see `.env.example`); without them Ultralytics warns and trains without MLflow. Run
`uv run python -m objhist_detection.experiment_tracking init` once before such a run, or MLflow
puts its artifacts in `./mlartifacts` instead of `runs/mlflow/artifacts`. Afterwards, run
`import-runs` and `log-models` on it.

## Repository layout

| Path | Contents | Lead |
| --- | --- | --- |
| `packages/core` | Shared data contracts (`BoundingBox`, `Detection`, `FrameDetections`) | Joint |
| `packages/detection` | Dataset preparation, YOLO26 training and inference | Benoy |
| `packages/tracking` | Identity association and the object history log | Justin |
| `packages/assistant` | Natural-language questions over the history | Joint |
| `packages/service` | FastAPI history service, video sessions, and the one-command demo | Joint |
| `packages/evaluation` | Detector scoring (scenario metrics were not built) | Joint |
| `apps/web` | Next.js website (Counterlog): the history console and the Ask tab | Joint |
| `demo/` | The demo's guide; its photos, session and model come with the submission | |
| `data/` | Local datasets, captures, and outputs (not committed) | |
| `docs/` | Plan, checklist, data card, detector results, evaluation protocol, decisions | |

## Documentation

- [Demo guide](demo/README.md)
- [Problem statement and plan](docs/problem-statement-and-plan.md)
- [Project checklist](docs/project-checklist.md)
- [Data card](docs/data-card.md)
- [Detector results](docs/detector-results.md)
- [Evaluation protocol](docs/evaluation-protocol.md)
- [Architecture decisions](docs/adr/README.md)

## Contributing

See [the contributor guide](CONTRIBUTING.md) for setup, branch naming, verification, and PR
review. Coding agents must also follow [AGENTS.md](AGENTS.md); Claude Code skills and agents for
this repository are described in [.claude/skills/README.md](.claude/skills/README.md).
