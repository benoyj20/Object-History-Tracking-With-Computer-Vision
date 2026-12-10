# The counter journey (landing page)

Status: built 2026-12-09, local only (not committed). Benoy asked for "groundbreaking animation
or visuals using Blender" as an interactive user journey, and for the whole journey to be built
without further design reviews. A second pass the same day answered "i can see repeatability in
terms of view of counter on home page again and again" by giving every act its own camera. A
third pass followed three requests: play the first section on arrival instead of on scroll,
make the fork visible, and drop the Inspect (three.js) and Replay (top-down) acts; give video
its own highlighted section; and "give different lighting or something". A fourth pass answered
"animation on home page hero section is not smooth very clunky. also very ghost like, make it
more prominent": the shot became a 30 fps video with motion blur, and the holograms and lights
were made bolder. A fifth pass followed "surroundings in hero should also look like kitchen
like a gas cooktop and a sink and tap over sink and a range hood too", "you can make it wider
... use full horizontal space" and "make sure you review the design properly and make it
realistic": the counter became a kitchen run (`scripts/counter-render/fittings.py`) and the shot
fills the page's full width. It extends the
[far-future console](2026-12-09-far-future-console-design.md) and reuses its one Blender scene
([render scripts](2026-12-09-rendered-counter-scenes.md)).

## The journey

| Section  | Camera                            | Look                                     |
| -------- | --------------------------------- | ---------------------------------------- |
| Assembly | orbit to the sink side, 35 mm, f/2.8 | night kitchen: pendant pool, holograms |
| Lock on  | straight on, 45 degrees down      | the daylight photo and its line-art scan |
| Film it  | none (an illustrated instrument)  | a motion trace with the real frame rule  |

1. **Assembly** (`components/landing/assembly-hero.tsx`): the headline over a full-bleed night
   shot that plays by itself. It starts once the video can play through, the boot sequence
   has finished (`announceBootDone()` in `lib/boot.ts` sets `data-boot="done"` and fires
   `counterlog:boot-done`) and at least a quarter of the shot is on screen, so a visitor never
   has to scroll for it. It is a rendered video: 195 frames at 30 fps (6.5 s) with motion blur,
   1920x1080, with a 960 px copy for views no wider than that in device pixels; the readout
   follows the frame on screen (`videoFrameAt` in `lib/journey.ts`). In a navy void a single warm pendant throws a pool of light
   through faint haze; the slab and wall sweep in from a cyan hologram, then the plate, cup,
   glass, fork, knife and spoon each drop in as a hologram and solidify, and an under-cabinet
   cyan strip switches on once the wall is in. Moonlight comes from the window and a cyan rim
   light catches the edges. Around the setting stands a kitchen: an undermount steel sink with a
   chrome gooseneck tap on the left, a four-burner gas hob on the right under a chimney range
   hood with two warm lamps, cabinet doors with bar handles, a 3.6 m oak run and a 1.6 m subway
   tile wall, all sweeping in with the counter and the wall. The camera orbits from 2.5 m at 58
   degrees azimuth (the hob's side) to 2.4 m at -30 degrees and 18 degrees up (the sink's side),
   where the counter runs away to the hob and hood and the fork stands clear of the plate. On
   wide screens the shot fills the stage edge to edge, with the headline in its top left corner, above the sink. Letterbox bars open as
   it plays; the readout shows each frame's render camera and how many objects have landed, and
   Replay plays it again. On narrow screens the shot sits below the headline. Under reduced
   motion it is the finished frame, still, and if the video fails to load or the browser refuses
   to play it, the finished still stays with Replay.
2. **Lock on** (`counter-explorer.tsx`): the existing scan, started when the print is 35% on
   screen, plus a 3 degree pointer tilt with the scan overlay drifting against it (fine pointers
   only). Its daylight photo now contrasts with the night shot above it.
3. **Film it** (`components/landing/video-section.tsx`): the video sessions (ADR 0010) as their
   own page under a signal glow, with "Add a video" linking to `/app#add-video`, which opens the
   upload panel. The instrument is one illustrated minute of video: a drawn motion trace (the
   phone being propped up, then hands reaching in three times) with the console's real rule
   applied by `lib/video-story.ts` (a look every half second, kept only when nothing moved for a
   full second, long still stretches thinned to one every 10 s plus each stretch's last). When
   the section arrives a playhead sweeps the minute in 5.2 s, the trace draws behind it and each
   kept photo rises as it passes. Four steps below say what the service does.

## Honesty rules it keeps

- Every render is labelled as a 3D render, not a real kitchen; the assembly shows the hero
  state of the demo counter, and every asset has a provenance sidecar.
- The motion trace is drawn and its caption says so. The kept photos are not drawn: they are
  what `chooseStills()` keeps from the trace, the same rule as
  `objhist_detection.video_frames`, and `tests/video-story.test.ts` pins that rule (nothing kept
  before a full still second, a 25 s stretch keeps 1, 11, 21 and 25 s, motion splits a stretch,
  and the illustration keeps photos only where the picture is still).

## Blender techniques

`holo.py` holds the hologram shader (a Layer Weight rim, world-height scan bands, a Mix of
Transparent and Emission) and the reveal sweep: each material copy mixes the hologram with the
real surface by a `reveal` Value node against the object's position on one axis, with a hot
emission band at the edge. `journey.py --assemble` relights the daylight scene for night: the
window lamp drops to 5% and turns moonlight blue, the ceiling lamp goes out, and every world
background strength is scaled to 12% so glossy surfaces stop reflecting a bright room. A 240 W
warm spot (34 degree cone) hangs above the counter as the pendant, inside a Principled Volume
haze; an area light adds the cyan rim, and an emissive strip under the cabinet edge renders only
after the wall has swept in. The world the camera sees stays navy, 160 emissive motes drift
from a fixed seed, the camera has depth of field, exposure is -0.1 under AgX, and compositor
bloom picks out only the holograms and the strip.

## Making it smooth and solid (fourth pass)

The earlier hero crossfaded 60 stills, which reads as stepping. Now the camera, each object's
drop and spin, the reveal sweeps and the focus are keyed on every one of 195 frames (each pose
eased per frame with `smootherstep`/`ease_out`, keys linear between frames, shader values and
visibility constant) and rendered with motion blur over half a frame. The objects' holograms are
bolder (alpha 0.5, emission 2.6; the set's 0.18 and 1.8), the pendant is 240 W, the window
moonlight is 5% of its daylight and the strip's emission 10, at exposure -0.1. On the page the scrim behind
the headline fades out by half the view's width, so the objects show at full strength.

## The kitchen (fifth pass)

`fittings.py` builds the kitchen for the night set only, so the scan photo keeps its plain
counter: the counter and cabinet lengthened, the wall raised with its tiles at their real size,
the sink cut into the oak with a boolean, the tap a beveled Bezier curve, the hob's grates
standing on feet with fingers reaching each burner, the hood a frustum scaled about the wall by
one factor so its faces stay flat, and a pendant shade above the spot. Each fitting is one mesh,
so the counter's and the wall's reveal sweeps take it in.

It was reviewed at full resolution before the long render (`journey.py --stills`, with
`--still-frames` to pick frames): an overview and close-ups of the sink, tap, hob and hood, then
the sweep, the drops and the closing frame. The review found and fixed: the cyan rim light, an
area light, showing to the camera as a white wedge under the hood (now hidden from camera and
glossy rays, moved clear, narrowed to a 60 degree beam and dimmed to 18 W); the moonlight lamp
standing in front of the wider wall and cutting a hard edge across the tiles (moved past the
wall's end); grate fingers and the tap lever floating; the counter's end showing in frame; and
the plate clipping to a flat white disc (98% of its pixels at 250 or more; the night set's
porcelain is now at a real albedo of 0.8, the pendant 120 W, exposure -0.4, leaving 36% of it
in the hot centre).

## Regenerating

```bash
cd apps/web
blender -b --factory-startup -P scripts/counter-render/journey.py -- <dir> --assemble
cd ../..
uv run --no-sync python apps/web/scripts/counter-render/export_journey.py <dir>
pnpm --dir apps/web exec prettier --write lib/counter-scenes.ts
```

Add `--preview` to the Blender run for a quick low-resolution check. On an RTX 5070 the assembly
takes about 26 s a frame with the kitchen (195 frames at 1920x1080, 96 samples, motion blur,
with the volume): about 85 minutes. The export encodes both videos with ffmpeg (H.264,
yuv420p, faststart), writes the first and last frames as WebP stills, and removes the earlier
journeys' `descent/`, `moments/`, `plan/` and frame-by-frame `assemble/` folders and
`counter.glb`.

## Sizes

`assemble.mp4` is 3.1 MB and `assemble-960.mp4` 0.67 MB; the stills are 10 KB (first frame) and
53 KB (last). The void's colour, measured from the first frame, is `#00030d`, and the page
around the shot takes the same colour so there is no seam.

## Verified

- Fifth pass (the kitchen), rendered in full: 195 frames at 1920x1080, Cycles at 96 samples,
  reviewed as a contact sheet and at full size on the last frame before export (nothing
  floating, no stray light in shot, the plate no longer clipped flat). Exported to
  `public/demo/assemble.mp4` (3.1 MB) and `assemble-960.mp4` (0.67 MB) with first and last
  stills; the `/app` empty-counter still re-rendered with the kitchen at the closing camera and
  the console renders re-exported (`--assembly` from this render).
- `pnpm lint`, `pnpm typecheck`, `pnpm test` (233 tests) and `pnpm build`; `ruff check` and
  `ruff format --check` on the render scripts.
- Browser, landing page only (synthetic renders), on the dev server: 1440x900 (the video plays
  on arrival, fills the full width, ends on frame 195/195 with 6/6 objects, the headline over
  the darker sink side), 1024x768 (full video, no page overflow) and 390x844 (the 960 px video,
  stacked below the headline, no page overflow). Reduced motion at 1440x900: the finished
  still, no video.
- Not checked: 1280 and 768 for this render, a real touch device, and 200% zoom.
