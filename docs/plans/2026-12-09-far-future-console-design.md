# Far-future console: a new look for Counterlog

Date: 2026-12-09. Status: design approved by Benoy in conversation; spec awaiting review.
Mockups (local, not committed): `.superpowers/brainstorm/4415-1796850563/content/`.

## Goal

Make the Counterlog site (the landing page and `/app`) feel like a website from another era,
specifically a far-future instrument console, with animation and a more striking interface.
The landing page is the showcase and gets the full show. `/app` is used daily, so it takes
the same look with quiet motion.

Success means:

- The landing page reads at first glance as a sci-fi observatory console watching the counter.
- `/app` looks like the same product and is as easy to read and use as today.
- Every honesty rule still holds (intervals, missed-detection labels, synthetic labels,
  untouched evidence photos), and accessibility doesn't get worse.

Out of scope: the history service, its API, the history, detection, data, and new features.
This change is visual only.

## Look (both pages)

- **Palette.**
  - Deep-space navy background (about `#050a14` to `#0b1d33`) with ice-cyan lines and text
    (`#9fefff`, `#5fe0ff`), plus a muted steel for secondary text.
  - Amber (about `#ffb84d`) is the single warning colour: removals, "possibly a missed
    detection", low confidence and the lock-on bracket.
  - The six object colours are re-tuned to stay distinct and bright on navy. They still meet
    the label-contrast rule, and each class keeps its glyph, so colour never carries meaning
    alone.
  - Values are set as oklch tokens in `app/globals.css`, contrast-checked to at least 4.5:1
    for text.
- **Theme.** Dark only (`color-scheme: dark`). The console look depends on it, and the
  current light/dark switch goes.
- **Type.**
  - Archivo Variable stays for headings and body, at a wider stretch for headings.
  - JetBrains Mono Variable (SIL OFL, self-hosted with `@fontsource-variable/jetbrains-mono`)
    is added for readouts: times, frame numbers, counts, confidence and status lines.
  - Architects Daughter (the handwriting font) is removed.
- **Frames.** Panels have a thin outline with cyan corner brackets on two opposite corners.
  The page has a faint grid backdrop that fades toward the edges.
- **Glow.** Glow is decoration only (beam, focus, lock-on) and never the only carrier of
  meaning. This replaces the DESIGN.md "no glow" rule.
- **Wording.** "Notebook" becomes "console" where it names the product ("Open the console").
  Honesty wording stays exactly as strong: "between 9:12 and 9:14 am", "possibly a missed
  detection", "synthetic render".

## Landing page (full show)

1. **Boot sequence**
   - About 1.5 s of monospace status lines over the page on first visit, for example:
     "link established", "loading counter archive 2026-12-01 … 10 frames", "scan ready".
   - The facts in it come from the exported demo data, not invented.
   - It has a visible skip button and Esc skips it too. It plays at most once per browser
     session (sessionStorage).
   - It never plays with `prefers-reduced-motion`. It is `aria-hidden`, and the page beneath
     is fully rendered and reachable from the start.
2. **Hero scan**
   - The Blender render of the demo counter (the 9:42 am photo, labelled synthetic) is the
     stage.
   - A scan beam sweeps it top to bottom. Where the beam has passed, the demo's own detection
     boxes appear with class and confidence.
   - An amber bracket then locks onto one change, and a readout types in that change from
     the demo history as an interval with its confidence.
   - The loop runs once on load, then idles. A replay button runs it again.
3. **Wireframe layer**
   - A second Blender render from the same camera uses Freestyle line art: cyan edges on navy,
     aligned pixel for pixel with the photo-real render.
   - Under the beam, the counter shows as wireframe. Behind the beam it returns to photo-real.
     This is a CSS mask moving with the beam.
   - Each close-up gets a matching wireframe close-up for the lock-on.
4. **Click-to-zoom**
   - Today's close-up logic in `counter-explorer.tsx` stays: crops, Esc, "Whole counter" and
     focus return.
   - Its visuals become the lock-on: amber brackets snap onto the object, then the view zooms.
5. **Sections**
   - The existing sections stay in order: how it works, the honesty legend, the ask example,
     the index, privacy, questions and the back cover.
   - Each assembles as it scrolls into view: brackets draw in, readouts type, numbers count up.
   - "How it works" becomes four numbered stages: 01 capture, 02 detect, 03 confirm, 04 ask.
   - The honesty legend's marks are redrawn as console symbols with the same meanings.

## /app (calm)

- **Styling.** Same palette, type and bracket frames, applied through the tokens.
- **Motion.** A single scan line passes over a snapshot when it loads, and focus and hover
  states glow briefly. Nothing loops and nothing autoplays.
- **Photos.** Evidence photos are shown untinted and unfiltered. Only boxes, labels and the
  interface around them are styled.
- **Change log.** Each change in the log shows a thin confidence bar from the existing
  change-confidence data. Low-confidence changes are amber and keep their "possibly a missed
  detection" text.
- **Panels.** The ask panel, video upload, timelapse, heatmap and compare dialog keep their
  layouts and states (loading, empty, error, unavailable), restyled.

## How it's built

- **Tokens first.**
  - Change the colour, font and radius tokens in `app/globals.css`. Components already use
    them, so most of `/app` changes there.
  - Rename the few notebook-only tokens and utilities (paper grid, tape, margin red,
    `font-hand`) and update their uses.
  - Rewrite `DESIGN.md` and `.impeccable/design.json` to match.
- **`app/console.css`** (new) holds the bracket frames, grid backdrop, beam, lock-on, type-in
  and reveal keyframes. It is pure CSS, and every animation sits under a
  `prefers-reduced-motion: no-preference` query. `landing.css` keeps only landing-specific
  layout.
- **New components**
  - `components/console/boot-sequence.tsx` (client) for the boot sequence.
  - `components/console/readout.tsx` for type-in and count-up text. Its final text is in the
    server HTML, and the animation only reveals it.
  - `components/console/use-reveal.ts`, an IntersectionObserver hook that adds a class once
    and disconnects.
  - No animation library is added.
- **Landing files**
  - `notebook-header.tsx`, `notebook-pages.tsx` and `written-page.tsx` are restyled and
    renamed to console names (`console-header.tsx`, `console-sections.tsx`, `readout-page.tsx`).
  - `app/page.tsx` imports are updated to match.
  - `counter-explorer.tsx` keeps its state and zoom logic, gains the beam, wireframe mask and
    lock-on layers, and replaces the dim-mask styling.
- **Render**
  - `scripts/counter-render/scene.py` gains a `--wireframe` pass: Freestyle line art, cyan on
    navy, same camera and crops.
  - `export.py` writes `public/demo/counter-render-wire.webp` and
    `counter-closeup-<name>-wire.webp`, with provenance sidecars marked synthetic.
  - `docs/plans/2026-12-09-rendered-counter-scenes.md` and the data card note the new images.
- **/app files.** `snapshot-stage.tsx` gets the one-pass scan line. `change-log.tsx` gets the
  confidence bar. Other components only change classes where a renamed token or removed font
  is used.
- No service, schema, fixture or data change.

## Accessibility and honesty

- **Reduced motion.** With `prefers-reduced-motion`, everything is static: no boot, no beam,
  no reveals, readouts shown complete, and the photo-real render without the wireframe sweep.
- **Contrast.** Text is at least 4.5:1 on its background. Large display text and UI lines are
  at least 3:1.
- **Interaction.** Focus is always visible as a cyan ring with an offset, not glow alone.
  Targets stay at least 44 px.
- **Text alternatives.** The hero keeps its object list. Readouts are real text, and the boot
  sequence is decorative.
- **Honesty.** Synthetic images stay labelled synthetic. All times shown are intervals from
  the data, and nothing on the landing page is invented beyond what the demo history says.

## Testing

- **Automated.** Update existing web tests where copy or component names change. Add tests
  for the boot sequence's once-per-session and reduced-motion skip, and for the confidence bar
  levels.
- **CI set.** `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build`, plus `ruff` for the
  render script changes.
- **Browser check.**
  - Landing page and `/app` at 390, 768 and 1440 px and at 200% zoom.
  - Reduced motion on and off.
  - Keyboard-only through the hero zoom, boot skip and `/app`.
  - A contrast spot-check, and no page-level horizontal overflow.
- **Screenshots.** Synthetic panels only, never real photos.

## Risks

- **Size.** This is a large visual diff across most web components. It goes in one PR, but
  is built in stages (tokens, landing, `/app`) so each stage is checked before the next.
- **Readability.** A dark-only console is harder to keep readable for long text. The answer
  text and change log keep body sizes and the strongest contrast.
- **Blender.** Freestyle line art needs a Blender run on this machine. If the line art looks
  poor, the fallback is an edge pass computed from the photo-real render's depth/normal
  passes.

## As built (2026-12-09)

Where the build differs from the design above, and why:

- **No confidence on the landing scan readout.** The readout shows the change and its interval
  ("spoon · put down · between 9:30 and 9:36 am"). The exported demo data has no
  change-confidence estimate, and the mockup's "0.94" would have been invented. The hero boxes
  are labelled by class only, for the same reason: they are the render's traced outlines, not
  detector output.
- **No wireframe close-ups.** The scan layer hides while zoomed, so close-up line art would
  never be seen. Only `counter-render-wire.webp` is rendered.
- **Numbers type in rather than count up.** A count-up needs either JavaScript or generated
  content that screen readers would not read as the real number. Typing reveals the real text.
- **Lock-on padding.** The scan's amber lock-on sits 22 px outside the selection brackets, so
  the two never draw on top of each other.
- **CSS layering.** The console classes live in Tailwind's components layer, so utilities on the
  same element override them. This also fixed absolutely positioned framed prints that the
  frame's `position: relative` was overriding.
