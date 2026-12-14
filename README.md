<div align="center">

# Physical Version Control for Object History Tracking

**Snapshots of a kitchen counter in. A history of what was put down, taken away and moved out,
with an assistant that answers questions about it.**

[![CI](https://github.com/benoyj20/Object-History-Tracking-With-Computer-Vision/actions/workflows/ci.yaml/badge.svg)](https://github.com/benoyj20/Object-History-Tracking-With-Computer-Vision/actions/workflows/ci.yaml)
![Status: complete](https://img.shields.io/badge/status-complete-2ea44f)
![Python 3.12](https://img.shields.io/badge/python-3.12-3776AB?logo=python&logoColor=white)
![YOLO26](https://img.shields.io/badge/detector-YOLO26s-111F68)
![FastAPI](https://img.shields.io/badge/service-FastAPI-009688?logo=fastapi&logoColor=white)
![Next.js 16](https://img.shields.io/badge/web-Next.js%2016-000000?logo=nextdotjs&logoColor=white)
![Claude](https://img.shields.io/badge/assistant-Claude-D97757)

<img src="apps/web/public/demo/counter-render.webp" alt="A rendered kitchen counter with a mug, a glass, a plate, a fork, a knife and a spoon" width="720">

<sub>A Blender render of the counter used on the project's website. The real photos are private.</sub>

**CS5330 Computer Vision final project** · Northeastern University · Justin Gubbens and Benoy Joseph<br>
Final submission, 13 December 2026

[Run the demo](#run-the-demo) · [Results](#results) · [How it works](#how-it-works) · [The website](#run-the-web-page) · [Documentation](#documentation)

</div>

---

A phone camera takes snapshots of a shared kitchen counter. This project turns them into a
history of the counter: what is on it, when each thing was put down or taken away, and what
moved. Every change is reported as the interval between the last photo before it and the first
photo after it, because snapshots never show the exact moment. A website shows the history
photo by photo, and an assistant answers questions such as *"when was the plate taken away?"*

## Run the demo

One command runs the whole system on real data in `demo/`. Run it from the repository root:

```sh
uv run --no-env-file --all-packages --extra cpu python -m objhist_service.full_demo
```

| | |
| --- | --- |
| **NVIDIA GPU** | Use `--extra cu130` in place of `--extra cpu` |
| **You need** | [uv](https://docs.astral.sh/uv/), Node.js 22+ and pnpm 10 |
| **First run** | Installs PyTorch and the web app's packages, which takes a few minutes |
| **Already set up** | `make demo` does the same |
| **Stop** | Ctrl+C stops the website and the service |

The terminal explains every step as it runs, with a spinner while it works:

| Step | What you see |
| --- | --- |
| 1. Detector | The trained model finds the objects in three photos from three kitchens and draws boxes on copies in `demo/output/` |
| 2. A real session | Detection on 36 photos from a phone video of 9 December 2026, with one photo's objects shown as a table |
| 3. Recording | The detections are saved, counted and checked for moves in a new SQLite history |
| 4. The history | All 22 changes, each as an interval with its time zone |
| 5. The assistant | Three answers recorded with Claude, each with the lookups behind it and the check of its times and counts |
| 6. The website | http://127.0.0.1:3000/app opens on the session |

<details>
<summary><b>Sample output</b></summary>

```text
Session video-2026-12-09-160330-r2: 36 photos on December 9, 4:03:31 pm to 4:05:02 pm (UTC-05:00)
  at the first photo: cup 2, fork 1, glass 1, knife 1, plate 1, spoon 1
  between 4:03:31 pm and 4:03:34 pm: spoon taken away (1 -> 0)
  between 4:03:36 pm and 4:03:39 pm: fork taken away (1 -> 0)
  ...
  22 changes; 0 moves on the counter

Q: When was the plate taken away?
   The plate was taken away between 4:04:04 and 4:04:07 pm on December 9. A plate was
   put back between 4:04:08 and 4:04:17 pm. The history can't say whether it was the
   same plate.
   Looked up: class_events (class_name plate)
   Check: 2 of 2 times and counts found in the lookups
```

</details>

> [!TIP]
> To ask your own questions on the website's **Ask** tab, put `ANTHROPIC_API_KEY=...` in a
> `.env` file in the repository root and reload the page. It works while the demo is running,
> with no restart.

The demo's photos and model weights are real, so they come with the submission and are kept
out of Git. [demo/README.md](demo/README.md) lists the files and gives the manual commands.

## Results

<table>
<tr>
<td align="center"><h3>93%</h3>of cutlery found<br><sub>189 of 203, on 68 held-out photos</sub></td>
<td align="center"><h3>453 / 470</h3>objects found<br><sub>same 68 held-out photos</sub></td>
<td align="center"><h3>0.934</h3>mAP50-95<br><sub>best YOLO26s model</sub></td>
</tr>
<tr>
<td align="center"><h3>1 vs 323</h3>false changes<br><sub>counting history against an appearance tracker, 8 sessions, 145 photos</sub></td>
<td align="center"><h3>7 / 7</h3>times and counts verified<br><sub>in the demo's recorded assistant answers</sub></td>
<td align="center"><h3>1,350+</h3>automated tests<br><sub>about 960 Python and 393 web, run in CI</sub></td>
</tr>
</table>

- **Detector.** Every training run and score is in [detector results](docs/detector-results.md)
  and in MLflow.
- **History.** The first kitchen's 8 sessions keep the same seven objects in every photo. On
  them the counting history recorded just 1 false change, against 323 for an appearance-based
  tracker built and compared in this project.
- **Assistant.** Before an answer is shown, every time and count in it is checked against the
  lookups it made.
- **Privacy.** The browser never sees the history file, the full-size photos or the Claude key.
  Photos reach the page downscaled, with EXIF and GPS removed.

## Project status

| Part | Status | What it does |
| --- | :---: | --- |
| Detector | ✅ Complete | A fine-tuned YOLO26s finds cups, glasses, plates, forks, knives and spoons |
| Object history | ✅ Complete | Records per class what was put down and taken away, each with its interval. A change must hold in 2 photos in a row, so one missed detection is never a removal |
| Moves | ✅ Complete | A second run per session records what moved on the counter, with the phone held still, for example on a stand |
| Assistant | ✅ Complete | Claude answers through read-only, allowlisted history lookups, and every answer is checked against them |
| History service and website | ✅ Complete | FastAPI owns the history, the photos and the key. The Next.js site shows photos with boxes, counts, changes, moves, comparisons, a 3D counter and the Ask tab |
| Sessions from phone videos | ✅ Complete | Upload a video on the website; the service picks still frames, runs the detector and adds the session |
| Evaluation | ✅ Complete | The detector on held-out photos, the history on sessions with known contents, and the assistant's answers against the history |
| Tests and CI | ✅ Complete | About 960 Python tests and 393 web tests, run by GitHub Actions on every pull request |

## How it works

```mermaid
flowchart LR
    A["Photos or<br>a phone video"] --> B["YOLO26s<br>detector"]
    B --> C[("SQLite<br>history")]
    C --> D["Counting tracker<br>changes and moves"]
    D --> C
    C --> E["FastAPI<br>history service"]
    E --> F["Next.js website<br>(Counterlog)"]
    E <--> G["Claude assistant<br>read-only lookups"]
```

| Stage | What happens | Where |
| --- | --- | --- |
| **Detect** | A YOLO26s model, fine-tuned on Kaggle close-ups and 449 labelled counter photos from three kitchens, finds the objects in each photo and writes one JSON file per session | `objhist_detection.detect`, [ADR 0005](docs/adr/0005-detector-output-file-for-the-tracker.md) |
| **Store** | The detections are saved with each photo's capture time and time zone, in a SQLite history with versioned migrations | `objhist_tracking.import_detections`, [ADR 0006](docs/adr/0006-history-store-schema-and-detection-import.md) |
| **Count** | Per-class counts become added and removed events with their intervals; with `--moves`, a second run records moves | `objhist_tracking.count_session`, [ADR 0007](docs/adr/0007-class-count-history.md), [ADR 0012](docs/adr/0012-class-count-moves.md) |
| **Serve** | The service reads the history read-only and serves it, the photos (downscaled, EXIF and GPS removed) and the assistant | `packages/service`, [ADR 0008](docs/adr/0008-history-service-api.md) |
| **Show and ask** | The website shows the history; the assistant answers with Claude (default `claude-opus-5-5`) and says when the history does not hold the answer | `apps/web`, `packages/assistant` |

### What it detects

<table>
<tr>
<td align="center"><img src="apps/web/public/demo/counter-closeup-cup.webp" width="120" alt="Rendered cup"><br>cup</td>
<td align="center"><img src="apps/web/public/demo/counter-closeup-glass.webp" width="120" alt="Rendered glass"><br>glass</td>
<td align="center"><img src="apps/web/public/demo/counter-closeup-plate.webp" width="120" alt="Rendered plate"><br>plate</td>
<td align="center"><img src="apps/web/public/demo/counter-closeup-fork.webp" width="120" alt="Rendered fork"><br>fork</td>
<td align="center"><img src="apps/web/public/demo/counter-closeup-knife.webp" width="120" alt="Rendered knife"><br>knife</td>
<td align="center"><img src="apps/web/public/demo/counter-closeup-spoon.webp" width="120" alt="Rendered spoon"><br>spoon</td>
</tr>
</table>

## Data

The 450 counter photos (19 sessions with capture times), the labels, the train/val/test split
and the trained models are kept out of GitHub, because the photos are private and the files
are large. Ask Benoy for the private data package; [data/README.md](data/README.md) describes
the layout, and the [data card](docs/data-card.md) records sources, licences and splits. For
retraining, download the Kaggle close-ups from
[Kaggle Kitchenware Classification](https://www.kaggle.com/competitions/kitchenware-classification/data)
(sign in and accept the rules on the Rules tab first); their rules forbid redistribution.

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

<details>
<summary><b>Settings, page addresses, video sessions, moves, tracing and the synthetic demo</b></summary>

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
compares where boxes stand, with the camera held still, for example on a phone stand
([ADR 0012](docs/adr/0012-class-count-moves.md)). Uploaded videos get it automatically. For photo sessions, back up the history, then run it with the same detector and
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

</details>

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

<details>
<summary><b>What MLflow records, its commands, and how the best model is chosen</b></summary>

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

</details>

## Repository layout

| Path | Contents | Lead |
| --- | --- | --- |
| `packages/core` | Shared data contracts (`BoundingBox`, `Detection`, `FrameDetections`) | Joint |
| `packages/detection` | Dataset preparation, YOLO26 training and inference | Benoy |
| `packages/tracking` | Identity association and the object history log | Justin |
| `packages/assistant` | Natural-language questions over the history | Joint |
| `packages/service` | FastAPI history service, video sessions, and the one-command demo | Joint |
| `packages/evaluation` | Detector scoring on held-out photos | Joint |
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
