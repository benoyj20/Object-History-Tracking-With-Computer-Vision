# Blender renders in the console (/app)

Status: built 2026-12-09, local only (not committed). Benoy asked for five ways to bring the
landing page's Blender scene into `/app` ("do 1,2,3,4,5"), then for full render quality ("use
full potential"). It reuses the [render scripts](2026-12-09-rendered-counter-scenes.md) and the
hologram shader of the [counter journey](2026-12-09-counter-journey.md). Every render is of the
modelled demo objects, never a real kitchen, and every asset has a provenance sidecar.

## What it adds

1. **3D view of a photo** (`components/counter-3d.tsx`, `lib/reconstruction.ts`). The stage's
   Detections / 3D switch turns the photo on screen into a counter you can turn (drag, arrow keys,
   Home for the photo's own angle, or the Turn left / Turn right / Photo's view buttons). Each
   detection becomes its class's turntable sprite at the place its box implies: the box's
   bottom centre, spread across a 1.0 x 0.62 m slab by its share of the image. Detections below
   `GHOST_BELOW_CONFIDENCE` (0.5) are drawn as cyan holograms instead of solid objects, and
   each carries its number from the object list. The caption says the places are approximate:
   one photo has no depth, so this is a picture of the detections, not a measurement.
   It stands on the hero's night stage: a tiled back wall with its cyan strip (faded out by
   `wallOpacity` as the view swings past a side), a warm pendant pool and a dark vignette on the
   top, and a contact shadow under each object. On opening, the objects drop in one by one as
   holograms and turn solid (`arrivalAt` in `lib/stage-3d.ts`), once and never under reduced
   motion. Pointing at an object rings it and shows its class and confidence. In Detections,
   Remove boxes shows the photo alone, with nothing drawn over it.
2. **Class icons in the change log** (`components/class-render.tsx`). Each entry's mark is the
   class rendered from three quarters above, over the class colour's rule; the drawn glyph
   stays as the fallback and the class name is always written beside it.
3. **Holograms for confirmed changes** (`components/change-holograms.tsx`,
   `lib/change-overlay.ts`). With boxes shown, a change confirmed at the photo on screen is
   drawn over it: what was put down as a cyan glow around its box with a "+ spoon" tag
   (no hologram and nothing over the object, so it stays clearly visible), what was taken away as an amber hologram where it last
   stood ("− cup"), from the photo before. A change is
   placed only when the boxes say which object it was: every box of its class, if the class
   was absent from the other photo, or else the boxes with no box of the same class at about
   the same place there (IoU at least `MATCH_IOU`, 0.3), and only when there are exactly as
   many of those as the change counts. Anything else is listed in the caption, never guessed.
   Only changes the service returned are drawn.
4. **How to prop the phone** (`components/upload-renders.tsx`, `SetupClip`). The "Add a video"
   panel opens on a 4 s render: a phone on a small tripod at the counter's front edge, its
   screen showing what it films (rendered from the phone's own position), with three tips. It
   plays three times and rests with Play again, so it does not loop in the app (DESIGN.md);
   under reduced motion it is the still.
5. **Empty state and job progress** (`components/empty-counter.tsx`, `JobPicture`). With no
   history yet, the hero's night kitchen, its counter bare, waits for its first photos. While a
   video is processed, the assembly's frames stack in step with the job's real progress
   (`jobProgress` in `lib/video-upload.ts`: the upload's bytes, then each stage's share), so
   the picture never runs ahead of the work; a failed job turns grey.

## Blender techniques

`sprites.py` stages `scene.py`'s room and daylight without its counter and renders each class
through an orthographic camera with a transparent film over a shadow catcher, with the window
and bounce lamps' own shadows off (they cut rectangular edges into the catcher). Turntables are
48 azimuths at 32 degrees up, all at one scale, so the canvas places a sprite with the same
projection it uses for the slab: the 3D view is the renders composed, not a 3D engine. Icons
have no catcher (cropped tight, a shadow reads as a dark box). Overlays are rendered from the
scan photo's 45 degrees as cyan and amber holograms (`holo.py` takes a colour), lengthwise and
crosswise, so the page picks whichever matches the box. `setup.py` renders the phone's view
first, then films the phone over the shoulder on a closed sway so the clip has no seam.
`journey.py --empty` renders the night set with nothing on it.

## Regenerating

```bash
cd apps/web/scripts/counter-render
blender -b --factory-startup -P sprites.py -- <dir> --icons --overlay --turntable
blender -b --factory-startup -P journey.py -- <dir>/journey --empty
blender -b --factory-startup -P setup.py -- <dir>
cd ../../../..
uv run --no-sync python apps/web/scripts/counter-render/export_console.py \
  --sprites <dir>/sprites --journey <dir>/journey --assembly <hero dir> --setup <dir>
pnpm --dir apps/web exec prettier --write lib/console-renders.ts
```

`<hero dir>` is the landing page's `journey.py --assemble` render (see the
[counter journey](2026-12-09-counter-journey.md)): the job picture is that animation's frames.

The exporter packs each turntable into one sheet, writes `public/console/`, encodes the setup
clip to H.264 with ffmpeg, and generates `lib/console-renders.ts`. Add `--preview` to a Blender
run for a quick check.

## Tests

`tests/reconstruction.test.ts` (placement, projection, sprite choice, draw order, ghosts),
`tests/change-overlay.test.ts` (only changes confirmed at the photo, a new class, a second cup
placed by position, a removal drawn from the photo before, and nothing drawn without that photo,
when the boxes are ambiguous, or for a missed detection) and `tests/video-upload.test.ts`
(`jobProgress` by bytes sent, seconds read and stage, 1 only when done, and a failed job held
where it stopped).
