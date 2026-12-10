# Plan: rendered counter scenes (Blender)

Status: superseded 2026-12-09. Benoy chose a single render instead: one counter photo with all
six classes for the landing page, where each object is clickable for its demo history. Its
scripts are in `apps/web/scripts/counter-render/`; `scene.py --wireframe` also renders the same
view as Freestyle line art for the console redesign's scan
([design](2026-12-09-far-future-console-design.md)), and `journey.py` renders the landing
page's night assembly sequence ([journey](2026-12-09-counter-journey.md)). The rendered sequences below were not built, and no
training run uses renders.

## Goal

Build a generator that uses Blender to render photo sequences of a kitchen counter whose
contents change on a script. Every render comes with exact ground truth: the boxes of every
object, and when each change happened. The rendered sequences serve two purposes:

1. **Scripted evaluation scenarios.** The [evaluation protocol](../evaluation-protocol.md)
   lists conditions (lighting change, occlusion by an arm, clutter, duplicates, small moves,
   swaps) that the real captures do not yet cover, and none of them has ground truth.
2. **A believable product demo.** The website's drawn demo photos become rendered ones, and
   the real detector runs on them, so the demo shows real detections, not drawn boxes.

A training-augmentation set is a possible later use, not part of this plan.

## What gets built

| Piece | Where | Runs in |
| --- | --- | --- |
| Scene spec: counter, objects, camera, lights and the per-photo script, as plain dataclasses saved to JSON | `packages/evaluation/src/objhist_evaluation/render/spec.py` | uv environment; tested in CI |
| Layout preview: a top-down SVG of each photo's planned layout, drawn from the spec | `.../render/preview.py` | uv environment; tested in CI |
| Blender scene builder and renderer: reads a spec JSON and writes the photos and ground truth | `packages/evaluation/blender/render_scenario.py` | Blender 4.5 LTS's own Python (`blender -b -P`); not in CI |
| Make targets: `make scenario-preview` (SVG only) and `make render-scenario` | `Makefile` | local |

The output is a normal session folder in the [data/README.md](../../data/README.md) format, so
the existing pipeline runs on it unchanged: detect, import, count, history service, web page.

```
data/interim/rendered/<scenario-id>/
  sequences/<session-id>/manifest.csv, 000001.jpg ...   # what the pipeline reads
  ground_truth.json      # every object's box per photo and every scripted change
  render.json            # Blender version, seed, samples, resolution, timings
```

## The scene (designed in phase 1, rendered in phase 2)

- **Counter:** about 120 x 60 cm, with a tiled backsplash behind it. Three surface options:
  oak butcher block, white quartz and dark slate. Each is a procedural material, built from
  Blender's own nodes.
- **Tableware:** the six classes, each modelled by the script with a few size and colour
  variants:
  - mug: a cylinder with a handle;
  - drinking glass: tapered, glass shader, sometimes partly filled;
  - dinner plate: with a rim;
  - fork, knife and spoon: made from curves.
- **Placement:** objects are dropped with physics, so they rest naturally and never float or
  intersect. Cutlery may lie on a plate.
- **Lighting:** Blender's built-in sky texture through a window, plus a ceiling area light.
  Both are scripted, so a lighting-change scenario is one parameter.
- **Camera:** a phone at standing height looking down at about 50 degrees, matching the real
  captures. 4:3 frame, rendered at 2016 x 1512, with a little handheld jitter between photos.
- **Rendering:** Cycles on the RTX 5070 (OptiX) with denoising. Samples are chosen after
  timing the first preview.
- **Ground-truth boxes:** an object-index pass per photo gives each object's visible box
  (occlusion is handled correctly), and the full outline gives its amodal box. Both are stored.

Nothing is downloaded: no 3D models, textures or environment maps. That leaves no licences to
track. If renders look too clean, CC0 assets from Poly Haven can be added later, each recorded
in the data card.

## First scenario: the demo morning

This copies the current drawn demo, so the website can switch to it directly:

- 10 photos, 09:00 to 09:54, 6 minutes apart, at UTC-05:00. The times are made up and say so.
- At the start: two cups, a plate, a glass, a fork and a knife.
- A cup is taken away after photo 3, a spoon is put down after photo 6, and the knife is taken
  away after photo 8.

## Phases and checkpoints

| Phase | Output | Checkpoint |
| --- | --- | --- |
| 0. Plan | This document | Benoy approves the plan |
| 1. Design, with no Blender rendering | Spec for the demo morning; top-down layout SVG per photo; material and colour board; camera framing diagram; sample `ground_truth.json` | Benoy approves the design |
| 2. Preview | One photo at low resolution, plus timing per photo | Benoy approves the look |
| 3. Sequence | All 10 photos with ground truth; the real detector runs on them; detected vs. true boxes compared | Report |
| 4. Website | Renders replace the drawn demo photos, labelled "Rendered, not a real kitchen" | Browser check |
| Later | Scenarios for each protocol condition; any training use | Separate approval each, plus Justin |

## Rules this follows

- **Synthetic and labelled everywhere:** in folder names, the manifest, the data card and the
  site. Rendered data is never mixed into the frozen validation or test splits.
- **Reported separately:** results on rendered scenarios are kept apart from results on real
  scenarios. The protocol says scenarios come from the provided dataset, so adding a rendered
  suite to it changes a shared document and needs Justin's agreement first.
- **Reproducible:** seeded, with the Blender version and render settings recorded in
  `render.json`.
- **Explicit times:** timestamps are timezone-aware and marked as made up. Change times are
  exact, because the script makes them, so placement-interval coverage can be scored.
- **Light on CI:** CI tests only the pure-Python spec and preview; Blender is not installed
  there. Renders stay under `data/` and are not committed, apart from the small WebP copies
  the website ships.
- **Coordinated:** `packages/evaluation` is joint work, so this is flagged to Justin before it
  is merged.
