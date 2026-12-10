---
name: Counterlog
description: Version history for your kitchen counter, shown as a far-future observatory console that logs only what the frames prove.
colors:
  stone: "oklch(0.16 0.03 256)"
  surface: "oklch(0.205 0.04 252)"
  sunken: "oklch(0.13 0.026 258)"
  ink: "oklch(0.96 0.025 210)"
  graphite: "oklch(0.78 0.018 250)"
  rule: "oklch(0.33 0.05 244)"
  rule-strong: "oklch(0.52 0.07 232)"
  grid-minor: "oklch(0.36 0.06 245 / 0.28)"
  grid-major: "oklch(0.42 0.07 240 / 0.34)"
  signal: "oklch(0.86 0.12 208)"
  warn: "oklch(0.83 0.14 72)"
  glow: "oklch(0.86 0.12 208 / 0.35)"
  focus: "oklch(0.86 0.12 208)"
  danger: "oklch(0.76 0.15 25)"
  highlight: "oklch(0.45 0.1 215)"
  halo: "oklch(0.1 0.02 258 / 0.8)"
  class-cup: "#63b1ea"
  class-glass: "#b29cf0"
  class-plate: "#4cc9a0"
  class-fork: "#ee8fc4"
  class-knife: "#e8cf4a"
  class-spoon: "#f59a55"
  glyph-ink: "#08101f"
  logo-cup-on-ink: "#0067a3"
typography:
  display:
    fontFamily: "Archivo Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "3.9rem"
    fontWeight: 900
    lineHeight: 1
    letterSpacing: "-0.03em"
    fontVariation: "'wdth' 118"
  figure:
    fontFamily: "Archivo Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2rem, 13.5cqi, 5.25rem)"
    fontWeight: 900
    lineHeight: 1
    letterSpacing: "-0.03em"
    fontFeature: "'tnum' 1"
    fontVariation: "'wdth' 118"
  headline:
    fontFamily: "Archivo Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "3rem"
    fontWeight: 800
    lineHeight: 1.02
    letterSpacing: "-0.02em"
    fontVariation: "'wdth' 118"
  title:
    fontFamily: "Archivo Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.333
    letterSpacing: "-0.02em"
    fontVariation: "'wdth' 118"
  body:
    fontFamily: "Archivo Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
    fontVariation: "'wdth' 100"
  legend:
    fontFamily: "Archivo Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.8rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "0.04em"
    fontVariation: "'wdth' 72"
  readout:
    fontFamily: "JetBrains Mono Variable, ui-monospace, Cascadia Code, Consolas, monospace"
    fontSize: "0.8rem"
    fontWeight: 400
    lineHeight: 1.3
    letterSpacing: "0.02em"
    fontFeature: "'tnum' 1"
  console-label:
    fontFamily: "JetBrains Mono Variable, ui-monospace, Cascadia Code, Consolas, monospace"
    fontSize: "0.72rem"
    fontWeight: 500
    lineHeight: 1.25
    letterSpacing: "0.14em"
rounded:
  square: "2px"
  badge: "6px"
  round: "9999px"
spacing:
  grid-minor: "20px"
  grid-major: "100px"
  page-inset: "40px"
  page-inset-wide: "140px"
  panel: "16px"
  page-block: "80px"
  page-block-wide: "112px"
  target: "44px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.stone}"
    typography: "{typography.legend}"
    rounded: "{rounded.square}"
    padding: "0 24px"
    height: "52px"
  button-primary-hover:
    backgroundColor: "{colors.signal}"
    textColor: "{colors.stone}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.square}"
    padding: "0 16px"
    height: "44px"
  console-frame:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "0"
    padding: "16px"
  input-question:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.square}"
    padding: "10px 12px"
    height: "48px"
  class-glyph-badge:
    textColor: "{colors.glyph-ink}"
    rounded: "{rounded.badge}"
    size: "24px"
  class-glyph-outline:
    rounded: "{rounded.square}"
    size: "24px"
---

# Design System: Counterlog

## Overview

**Creative North Star: "The Counter Console"**

Counterlog is an instrument from a far-future observatory, pointed at a kitchen counter. The page is deep-space navy with a faint 20 px grid, lit from the top centre. Ice-cyan lines and monospaced readouts report what the frames prove. One amber signal marks anything that needs a second look: a removal, a low-confidence change, the lock-on. Panels are instruments, framed by a hairline and two signal-coloured corner brackets. The landing page and `/app` share one theme: the console only exists at night.

The system's doctrine is unchanged from the notebook it replaces, because it is a product promise before it is a style: every mark means exactly one thing. A solid dot means seen in a frame. A hairline bracket means it happened between two frames, never at an exact time. A struck count with "kept N" marks a detector slip the history ignored. A witness check means an answer was checked against the record. A new mark needs a new meaning.

There are two registers. The landing page (Persuade) is the full show: a boot sequence, a scan beam sweeping a Blender render of the counter, a wireframe band behind the beam, an amber lock-on, and sections that assemble as they scroll in. The app (Operate) is calm: the same palette, type and frames, with one scan line when a photo loads and brief glow on hover and focus. Nothing in the app loops.

**Key Characteristics:**

- Deep-space navy (`stone`) with a 20 px and 100 px grid that fades toward the edges.
- Archivo for headings and reading; JetBrains Mono for every readout: times, counts, frame numbers, status lines and labels.
- Ice cyan (`signal`) for lines, focus and live elements; amber (`warn`) as the single warning colour.
- One colour plus one glyph per class, re-tuned to stay bright on navy. No class is ever told apart by colour alone.
- Corner-bracket frames, 2 px corners, and glow only as decoration.
- Motion is the instrument working: beams sweep, brackets snap, readouts type in, from a fully drawn resting state.

## Colors

### Primary

- **Ice** (ink): headings, body text, entry marks, and the primary button's fill. Anything set in ice is something the record asserts.
- **Signal** (signal): the console's live colour. Corner brackets, the scan beam, section kickers and numbers, links, the confidence bar for a likely-real change, and the status dot.

### Warning

- **Amber** (warn): the single warning colour. The scan's lock-on on a change, the "Possibly a missed detection" label, the confidence bar for a change that is more likely a detector error, and the strike through a slipped count. A sentence always says the same thing in words.
- **Danger** (danger): problem states (a failed answer, notice or load error), as a border tint with a written explanation.

### Neutral

- **Stone** (stone): the page, behind the grid. **Surface** (surface): panels and inputs, usually at 80% so the grid shows faintly. **Sunken** (sunken): photo wells, the footer and selected lines.
- **Graphite** (graphite): secondary text, captions and legends, a near-neutral steel so it never competes with Signal.
- **Rule** and **Strong Rule** (rule, rule-strong): hairlines between entries and panel outlines.
- **Grid** (grid-minor, grid-major): the translucent lattice.
- **Glow** (glow): signal at 35%, for decorative light only.
- **Halo** (halo): the dark halo under every class-coloured detection stroke on a photo.

### Class colours

- **Cup**, **Glass**, **Plate**, **Fork**, **Knife** and **Spoon** each read at 4.5:1 or better on stone and under a navy glyph (`glyph-ink`). `tests/palette.test.ts` checks every text and class pair from `app/globals.css`.

### Named Rules

**The One Signal Rule.** Amber means "look again" and nothing else. Cyan is the console working. Never use either for emphasis or marketing.

**The Untinted Evidence Rule.** Real photos are never tinted, filtered or glowed. Only the boxes, labels and interface around them take the console's colours.

**The Dark Only Rule.** There is one theme (`color-scheme: dark`). Contrast is checked against it, not against a light variant that does not exist.

## Typography

**Display and body:** Archivo Variable (width 118% for headings, 100% for reading, 72% for legends).
**Readouts:** JetBrains Mono Variable.

Both are SIL Open Font License 1.1 and bundled from `@fontsource`, so the build makes no font requests.

### Hierarchy

- **Display** (900, 2.5–3.9rem, width 118%): the landing hero headline only, with its last phrase ("on record.") in signal with glow.
- **Figure** (900, fluid up to 5.25rem, tabular): an interval at monumental scale ("9:30–9:36"), with the am/pm in signal at 0.42 em.
- **Headline** (800, 2.1–3rem, width 118%): section headings and the app's session title.
- **Title** (700, 1.5rem): app section headings.
- **Body** (400, 1rem, line-height 1.5): reading text, held to 56–62 characters, with pretty wrapping.
- **Readout** (`font-readout`, 0.7–0.85rem, tabular): times, frame captions, the hero's lock-on readout, photo labels.
- **Console label** (`console-label`, 0.72rem, +0.14em, uppercase): section kickers ("— HOW IT WORKS"), section numbers ("[02] 2026-12-01"), navigation, status lines and table headers.

### Named Rules

**The Readout Rule.** Anything a machine reports (a time, a count, a frame number, a status) is set in the readout face. Sentences a person reads are set in Archivo.

## Layout

The landing column is at most 86rem, inset 20 px on phones, 40 px from 640 px and 140 px from 1024 px. The app column is at most 90rem. Each landing section carries a channel readout in its top corner (`[02] 2026-12-01`) and a signal kicker above its heading. "Instruments" (page 04, before "How it works") opens with a line-art map of the wide-screen `/app` (the demo's drawn 9:36 am photo with its real boxes on the stage), its zones numbered by channel, then nine framed instrument cards in two groups: around the photo (01 sessions, 02 the photo, 03 transport) and the side panel's six tabs (04 Ask to 09 Where). Each card has a channel readout, a small drawing made from the demo morning's own numbers, one sentence and its keys; pointing at a card snaps four signal corners onto it and lights its zone on the map. Two columns from 768 px, three from 1280 px. "How it works" is four numbered stage frames (01 capture, 02 detect, 03 confirm, 04 ask). The layout is built from 360 px up with no page-level horizontal scroll. Wide tables and the header contents scroll inside their own containers.

The app is one screen from 1024 px: a session line (Session title, earlier and later steps, an "All sessions" menu, the summary on one line, "Add a video" as a dialog), then the photo on the left, fitted to the height left, with one transport under it (slider, photo and change steps, time-lapse), and on the right a side panel of tabs: Ask, In photo, Changes, Compare, Detector, Where. Each tab scrolls by itself, so the photo never moves; only the footer is below the fold. The panel is 20–24rem wide below 1280 px and 28rem from there. Below 1024 px the same pieces stack: photo, transport, tabs. Sections inside the panel lay out by the panel's width (container queries), not the window's. The panel is one framed instrument: the tabs run along its top edge (the chosen one lit, with a glowing signal bar), and every tab opens with the same heading (`components/panel-heading.tsx`): a mono context line in signal ("Photo 10 of 10 · 9:54 am"), a 1.35rem display title and a one-line hint. Sections inside a tab are split by a hairline rule under a mono label, never by a nested frame. In photo rows carry a hairline confidence meter in the class colour and a quiet "How long here?" with a clock mark; confirmed counts are small tiles.

## Elevation & Depth

Depth is light, not paper. Panels sit on the grid as framed instruments, the hero render carries a soft signal glow, and the sticky headers are navy at 85% with a medium backdrop blur. Shadows are dark and soft (`--elev-card`, `--elev-float`). Glow never carries meaning on its own.

## Shapes

Rectangles take a 2 px corner. Instrument frames (`console-frame`) have square corners, a 1 px rule outline, and 12 px signal brackets on the top-left and bottom-right. The class badge keeps its 6 px corners, echoing the logo tile. Circles stay reserved for things round in meaning: the seen dot, the status dot, numbered box dots, the play control and the scrubber thumb. Lock-on marks are four corner brackets, never a full box.

## Components

### The mark vocabulary (signature)

- **Solid dot (seen in a frame):** an observation, such as the first photo.
- **Hairline bracket (between two frames):** a change between two photos, never drawn as a point. The text beside it gives both times.
- **Struck count with "kept N" (detector slip):** the detector's number struck in amber, beside the count the history kept.
- **Witness check (checked against the record):** a check inside corner brackets with "Checked against the record".

### Buttons

- **Primary:** an ice panel with navy text in the condensed legend, 52 px for the main action and 44 px in the header. It turns signal and glows on hover, and sinks 1 px on press (off under reduced motion). Used for "Open the console".
- **Secondary:** a surface panel with a strong-rule outline, 44 px tall, outlined in signal on hover. Toggles take an ice fill.
- **Text link:** signal or graphite text with a 1 px underline.
- **Focus:** every focusable thing gets a 3 px solid signal outline, offset 2 px.

### The counter scan (signature)

The hero stage is one Blender render of the demo morning's 9:42 am photo (synthetic, labelled "Rendered in Blender, not a real kitchen"), every object clickable on its own outline.

- **Scan.** On load, after 600 ms for the boot sequence, a beam sweeps the stage top to bottom over 2.2 s. A Freestyle line-art render of the same scene (`counter-render-wire.webp`, aligned pixel for pixel) shows in a band trailing the beam. Each object's outline box appears as the beam reaches it.
- **Lock-on.** Amber brackets snap onto the morning's latest change, and its readout types in ("spoon · put down · between 9:30 and 9:36 am"), with times from the demo history.
- **Rescan.** "Rescan" replays it.
- **Zoom.** Clicking an object locks class-coloured brackets onto it and zooms into its sharper close-up; the rest dims with a navy wash. The scan layer hides (not unmounts) while zoomed, so leaving a zoom never replays it.
- **Text alternative.** The class buttons under the print and the selected class's history sheet are the render's text alternative. A history longer than five entries shows four and a "Read more" button (`aria-expanded`) for the rest.

### The journey (landing signature)

The landing page opens with one Blender scene seen two ways (`docs/plans/2026-12-09-counter-journey.md`), then gives video its own page; every view is labelled as a render or an illustration, never a real kitchen.

- **Assembly (act 1).** The headline over a full-bleed night shot that plays by itself once the page is ready (after the boot, once the video can play through and the shot is at least a quarter on screen): a 6.5 s rendered video (195 frames at 30 fps, 1920x1080, with motion blur; a 960 px copy for phones) in which a night kitchen (sink and tap, gas hob under a range hood, cabinets, a tiled wall) assembles out of a navy void around the counter under one warm pendant, with moonlight from the window, a cyan rim light and an under-cabinet strip that switches on once the wall is in. Each object drops in as a bright cyan hologram and solidifies; the scrim behind the headline fades out before the objects, so they stay at full strength. On wide screens it fills the stage edge to edge, with the headline, line and buttons in its top left corner, over the wall above the sink (the page folio is left out there, where it would sit on the shot's readout). Letterbox bars open as it plays, the readout shows each frame's real render camera and how many objects have landed, and Replay plays it again. On narrow screens the shot sits below the headline. Under reduced motion it is the finished shot, still.
- **Lock on (act 2).** The counter scan, armed when the print scrolls into view. With a mouse the print tilts up to 3 degrees toward the pointer and the scan overlay drifts against it. It is the one section read when the page is served: the history service's newest session (its photo through the photo relay, the detector's boxes, the confirmed changes), staged on the photo that confirmed the latest change, labelled "Your latest session" with the history's own description. Selecting a class marks every box of it. If the service is unreachable or has no sessions, it shows the Blender demo labelled "Synthetic demo (why)". It streams in its own Suspense boundary, so the rest of the page never waits for it.
- **Film it.** The video sessions as their own page with a signal glow: a one-minute motion trace (drawn, and captioned as an illustration) with the console's real frame rule applied by `lib/video-story.ts`, so the kept photos are what `objhist_detection.video_frames` would keep. As the section arrives a playhead sweeps the minute, the trace draws behind it and each kept photo rises as it passes. "Add a video" opens the upload dialog on `/app`.

### Renders in the console (app)

The landing page's Blender objects also work in `/app` (`docs/plans/2026-12-09-console-renders.md`), each labelled as a render or an illustration:

- **Stage views.** The stage has two views: Detections (the photo with its boxes and change holograms) and 3D. In Detections, Remove boxes shows the photo alone, as the phone took it: nothing drawn over it, no fade or scan line; zoom still works. The photo is never overlaid on the 3D view.
- **3D view.** The photo's detections on a counter you can turn (drag, arrow keys, Home, or the three buttons): turntable sprites placed where the boxes imply, uncertain detections (below 50%) as cyan holograms, each numbered as in the object list, on the hero's night stage (tiled wall with its cyan strip, cut away as the view swings round; a warm pendant pool; the edges falling into dark). On opening, the objects drop in one by one as holograms and turn solid, once, never under reduced motion (`lib/stage-3d.ts`). Pointing at an object rings it and names its class and confidence. The caption says the places are approximate.
- **3D history.** In 3D, what a confirmed change took away earlier in the session (confirmed at or before the photo on screen, unless the class's count has since come back to at least its old value) stands as an amber hologram where the photo before the change last showed it, labelled "knife · gone between 9:42 and 9:48 am"; a list under the stage (over its dark foot from lg) gives each with its full interval and zone, and choosing it, or the hologram, opens that photo. One the boxes cannot place (`lib/change-overlay.ts`'s rule) or whose photos did not load is listed, not drawn. Replay changes plays the session's confirmed changes once from the first photo's detections (put down drops in and is ringed, taken away turns amber and lifts out), with a caption per change, then rests with Replay again; Pause, Stop, leaving 3D or changing photo end it. Under reduced motion it is a stepper (arrows and End replay) with the same captions. Rules and steps in `lib/stage-history.ts`; other photos' boxes are fetched once per session (`lib/snapshot-cache.ts`).
- **Change holograms.** With boxes on, a change confirmed at the photo on screen is drawn over it: put down as a cyan glow around its box with a "+ spoon" tag (no hologram and nothing over the object, which stays clearly visible; the glow fades in once), taken away as an amber hologram where it stood before ("− cup"). Only changes the boxes can place are drawn; the rest are listed.
- **Before / after.** On a photo where the history confirmed a change, Before / after wipes between the change's two photos in one frame: the last photo with the old count on the left of a cyan divider, this photo (the first with the new count) on the right, labelled with their times, so the change is seen to have happened between them. Drag anywhere in the frame or use the divider's arrow keys (Shift for bigger steps, Home and End). Amber marks stay on the photo before and cyan on this one. The divider sweeps once from the right to the middle on opening, never under reduced motion.
- **Answers that point.** In an assistant answer, a word naming a class that the answer's lookups found a change for ("spoon", "knives") is a dotted-underlined button. It opens the photo that confirmed that change with the class picked out: its boxes at full strength and the rest faded, its models ringed in 3D, and a banner saying what is picked out (or that amber marks where one taken away stood, or that none was detected) with Show every box. The evidence cards point the same way. Only classes from the lookups are matched; the words never decide what is there. Stepping to another photo drops the pointing.
- **Life strip.** A "How long here?" answer is also drawn as a strip across the session, one cell per photo: filled where a box of the class was at the spot, hatched where the detector missed it between sightings, outlined where nothing was found, dark where the spot was empty, faint where the answer did not check. Cyan and amber ticks mark where it was put down and taken away, between their two photos. Clicking a cell opens that photo. The sentences under it are its text alternative (`lib/spot-strip.ts`).
- **Class icons.** Each change log entry's mark is its class rendered from three quarters above, over the class colour's rule, with the name written beside it.
- **Setup clip and job picture.** The "Add a video" dialog shows how to prop the phone (three plays, then Play again; the still under reduced motion), and while a video is processed the assembly's frames stack in step with the job's real progress.
- **Empty state.** With no history yet, the hero's night kitchen, its counter bare, waits for its first photos.

### Boot sequence

About 1.5 s of status lines (facts about the demo archive only) over the landing page on a first visit, then the overlay lifts. It plays at most once per browser session, never with reduced motion, and never when storage is blocked. Skip and Esc end it. It is `aria-hidden`, and the page beneath is complete from the start.

### Change log entry (app)

The time in a readout column closed by a signal rule, the mark, the class glyph, then the sentence and its counts. When the service gave an estimate, a thin bar shows it (signal, or amber below 50%) beside the same estimate in words.

### Motion

- **Easing.** The exponential ease-out `cubic-bezier(0.16, 1, 0.3, 1)` for reveals, and a small overshoot for lock-on snaps.
- **Timings.** Sections rise 10 px over 700 ms, staggered. Corner brackets draw in over 600 ms. Readouts type one character per 28 ms (`steps()`, monospaced). The app's scan line passes once in 900 ms when a photo is shown.
- **Resting state.** The resting style is the final state. Only blocks that start below the fold are armed (`data-revealed="pending"`). Without JavaScript, or under reduced motion, nothing is hidden and nothing moves.
- **Layering.** All console classes live in Tailwind's components layer, so utilities on the same element win.
- **Journey.** The assembly is a video at 30 fps, its motion eased in Blender and its readout following the frame on screen; the video trace's playhead takes 5.2 s and the kept photos rise 700 ms each as it passes; the tilt eases over 420 ms. None of it runs under reduced motion: the hero is the finished still and the trace is complete.

## Do's and Don'ts

### Do:

- **Do** write every change as an interval between two frames with both times.
- **Do** pair every class colour with its glyph and name.
- **Do** keep amber for "look again" only, and say the same thing in words.
- **Do** set machine-reported values in the readout face.
- **Do** keep real photos untinted, and label every demo image as drawn or rendered.
- **Do** keep targets at least 44 px, focus visible, and text at 4.5:1 (checked by `tests/palette.test.ts`).
- **Do** gate every animation behind `prefers-reduced-motion: no-preference`, from a complete resting state.

### Don't:

- **Don't** show an exact time for a change, or invent detections, confidences or times anywhere, including the landing page's scan.
- **Don't** show a real kitchen photo on the site.
- **Don't** let glow, colour or motion be the only carrier of meaning.
- **Don't** loop animations in the app, or replay the landing scan without the visitor asking. (The upload panel's setup clip plays three times, then rests with Play again.)
- **Don't** add a light theme without re-running the contrast checks for it.
- **Don't** use a mark for anything but its one meaning.
