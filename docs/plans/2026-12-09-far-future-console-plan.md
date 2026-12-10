# Far-future console Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle the Counterlog landing page and `/app` as a far-future instrument console:
the landing page gets the full animation, and `/app` the same look with quiet motion.

**Architecture:**
- Most of the change is a token swap in `app/globals.css`, since components already use
  tokens.
- A new `app/console.css` holds the shared console pieces as CSS: frames, grid, beam,
  lock-on and reveals.
- Three small console components are added. Pure logic for them goes in `lib/` so the
  node test runner can cover it.
- The Blender scene gains a Freestyle wireframe pass for the hero sweep.

**Tech Stack:** Next 16 App Router, React 19, Tailwind 4, node:test with tsx, Blender
(Freestyle), and Python with OpenCV and Pillow for export.

**Spec:** `docs/plans/2026-12-09-far-future-console-design.md`

## Global Constraints

- **Theme.** Dark only (`color-scheme: dark`). Navy is about `#050a14`–`#0b1d33`, ice cyan
  `#9fefff` / `#5fe0ff`, and amber `#ffb84d` is the single warning colour.
- **Fonts.**
  - Archivo Variable for headings and body.
  - JetBrains Mono Variable (`@fontsource-variable/jetbrains-mono`, SIL OFL) for readouts.
  - Architects Daughter is removed.
- **Contrast.** Text is at least 4.5:1, and large text and UI lines at least 3:1. Focus is
  always visible, and targets are at least 44 px.
- **Motion.** Every animation sits under `prefers-reduced-motion: no-preference`. Resting
  styles are the final state, and no content needs JavaScript to be readable.
- **Glow.** Glow is decoration only and never the only carrier of meaning.
- **Honesty.**
  - Evidence photos are untinted.
  - Synthetic images are labelled synthetic.
  - Times are intervals from the data. Nothing on the landing page is invented beyond the
    exported demo.
- **Scope.** No service, schema, fixture or history changes. No animation library.
- **Copy.** "Notebook" becomes "console" where it names the product.
- **Repo rules.** No commits unless the user asks, and no real photos in screenshots.

## Review Focus

- **Boot sequence on return visits and reduced motion.** Expect: shown at most once per
  session, never with reduced motion, and Esc or the skip button ends it. Covered by
  `shouldPlayBoot` tests in Task 2.
- **Missing or failed change-confidence data in /app.** Expect: no bar and no crash,
  exactly as today's phrase handling. Covered by `confidenceLevel(null)` in Task 6.
- **Long session names or answers on 390 px.** Expect: wrapping with no page overflow.
  Checked in the browser in Task 7.
- **Token contrast drift.** Expect: every text/background token pair meets 4.5:1. Covered
  by `tests/palette.test.ts` in Task 1, which parses `globals.css`.
- **Wireframe images missing.** Expect: the hero still works on the photo-real render
  alone. The wireframe layer only renders when the generated module lists it (Task 5).

---

### Task 1: Console tokens, fonts and design docs

**Files:**
- Modify: `apps/web/app/globals.css`, `apps/web/package.json` (via
  `pnpm add @fontsource-variable/jetbrains-mono`, removing `@fontsource/architects-daughter`),
  `apps/web/DESIGN.md`, `.impeccable/design.json`
- Test: `apps/web/tests/palette.test.ts`

**Interfaces:**
- Produces:
  - Tokens. The existing names keep working: `stone`, `surface`, `sunken`, `ink`,
    `graphite`, `rule`, `rule-strong`, `focus`, `danger`, the six class colours,
    `glyph-ink` and `halo`.
  - New tokens: `--signal` (cyan, `text-signal`), `--warn` (amber, `text-warn`), `--glow`
    (cyan with alpha) and `--font-mono` (`font-readout` utility: mono, uppercase optional
    via classes).
  - `.theme-paper` and the `prefers-color-scheme: dark` block are removed, leaving one
    `:root`.
  - `font-hand` is aliased to `font-readout` until Task 3 removes its uses.

- [ ] **Step 1: Write `tests/palette.test.ts`.** It reads `app/globals.css`, extracts
  `--name: oklch(...)|#hex` from `:root`, converts to sRGB and asserts WCAG contrast:
  - At least 4.5 for `ink`, `graphite`, `signal` and `warn` on `stone`, `surface` and
    `sunken`.
  - At least 4.5 for `glyph-ink` on each class colour.
  - At least 3 for `rule-strong` and `focus` on `stone`.
- [ ] **Step 2: Run it.** `pnpm test`. Expect FAIL, because `--signal` and `--warn` don't
  exist yet.
- [ ] **Step 3: Rewrite the `:root` values** for the console palette, add the new tokens
  and fonts, and remove the light/dark split.
- [ ] **Step 4: Run it again.** `pnpm test`, then `pnpm typecheck`. Expect PASS.
- [ ] **Step 5: Rewrite DESIGN.md and design.json** to describe the console system: palette,
  type, frames, the glow rule and motion rules.

### Task 2: Console primitives

**Files:**
- Create: `apps/web/app/console.css` (imported from `globals.css`),
  `apps/web/lib/boot.ts`, `apps/web/components/console/boot-sequence.tsx`,
  `apps/web/components/console/readout.tsx`, `apps/web/components/console/use-reveal.ts`
- Test: `apps/web/tests/boot.test.ts`

**Interfaces:**
- Produces:
  - `BOOT_SESSION_KEY = "counterlog-boot-seen"`.
  - `shouldPlayBoot(seen: string | null, reducedMotion: boolean): boolean`.
  - `bootLines(demo: { date: string; photoCount: number }): string[]`.
  - `<BootSequence lines={string[]} />`: client; reads sessionStorage and
    `matchMedia("(prefers-reduced-motion: reduce)")`; renders nothing until it decides;
    `aria-hidden`; has a skip button; Esc skips; total about 1.5 s.
  - `<Readout text as? className? delayMs? />`: the full text sits in the DOM, and a CSS
    `steps()` clip reveals it once `data-revealed="true"` is set.
  - `useReveal<T extends Element>(): React.RefObject<T | null>`: sets
    `data-revealed="pending"` if the element starts off screen, then `"true"` when it
    enters; disconnects after.
  - CSS classes `console-frame` (bracket corners), `console-grid` (backdrop), `scan-beam`,
    `lock-on` and `reveal-*`.

- [ ] **Step 1: Write `tests/boot.test.ts`.**
  - `shouldPlayBoot(null, false) === true`.
  - `shouldPlayBoot("1", false) === false`.
  - `shouldPlayBoot(null, true) === false`.
  - `bootLines` includes `"10 frames"` and the date for the demo morning.
- [ ] **Step 2: Run it.** `pnpm test`. Expect FAIL (module missing).
- [ ] **Step 3: Implement `lib/boot.ts`, the components and `console.css`.**
- [ ] **Step 4: Run the checks.** `pnpm test`, then `pnpm lint`. Expect PASS.

### Task 3: Landing page restyle

**Files:**
- Rename and modify:
  - `components/landing/notebook-header.tsx` to `console-header.tsx`
  - `notebook-pages.tsx` to `console-sections.tsx`
  - `written-page.tsx` to `readout-page.tsx`
- Modify: `app/page.tsx`, `app/landing.css`
- Test: `tests/landing-story.test.ts` (copy assertions, if any reference the old wording)

**Interfaces:**
- Consumes: Task 2's `BootSequence`, `Readout`, `useReveal` and CSS classes.
- Produces: the same exported section components, renamed where they were notebook-named:
  - `NotebookHeader` → `ConsoleHeader`
  - `NotebookIndex` → `ConsoleIndex`
  - `PrivacyCover` → `PrivacyPanel`
  - `BackCover` → `ConsoleFooter`
  - `PageColumn` stays.

- [ ] **Step 1: Restyle the sections.**
  - Replace paper, cover, tape, margin and pencil styling with console frames, grid and
    readouts.
  - "How it works" becomes stages 01 capture / 02 detect / 03 confirm / 04 ask.
  - Honesty marks are redrawn as console symbols with the same meanings.
- [ ] **Step 2: Mount `<BootSequence>` in `app/page.tsx`** with `bootLines` from the
  exported demo (`lib/landing-demo.ts`), and change the CTA to "Open the console".
- [ ] **Step 3: Remove the notebook-only CSS** from `landing.css` and the remaining
  `font-hand` uses, then drop the alias.
- [ ] **Step 4: Run the checks.** `pnpm lint && pnpm typecheck && pnpm test`. Expect PASS.

### Task 4: Hero scan and lock-on

**Files:**
- Modify: `components/landing/counter-explorer.tsx`, `app/landing.css`
- Test: `tests/zoom.test.ts` (zoom maths unchanged; keep passing)

**Interfaces:**
- Consumes: `lib/counter-render.ts`, which gains optional `wireframe` and per-close-up
  `wireframe` paths in Task 5. When they are absent, the layers are not rendered.

- [ ] **Step 1: Add the scan layers.**
  - A beam layer that sweeps once on load. A replay button reruns it by toggling the
    `data-scan` attribute.
  - Detection boxes reveal as the beam passes, using `--order` delays from the box's y.
  - The amber lock-on brackets then mark the demo change, and a `Readout` shows that
    change's interval and confidence from `landing-demo`.
- [ ] **Step 2: Restyle zoom as a lock-on.** Brackets snap to the object before the zoom.
  The dim mask uses navy at the same opacity.
- [ ] **Step 3: Add the wireframe layer**, masked to a band that follows the beam
  (`mask-image` linear gradient animated via a CSS custom property).
- [ ] **Step 4: Run the checks.** `pnpm test && pnpm typecheck`. Expect PASS.

### Task 5: Blender wireframe render

**Files:**
- Modify: `apps/web/scripts/counter-render/scene.py` (`--wireframe`: Freestyle line art,
  lines `#5fe0ff` on world `#050a14`, surfaces navy, same camera and crops),
  `scripts/counter-render/export.py` (writes `public/demo/counter-render-wire.webp`,
  `counter-closeup-<name>-wire.webp` with synthetic provenance sidecars, and the paths into
  `lib/counter-render.ts`), `docs/data-card.md`,
  `docs/plans/2026-12-09-rendered-counter-scenes.md`

- [ ] **Step 1: Render the preview.** `blender -b --factory-startup -P scene.py -- <dir>
  --wireframe --preview`, then view it. If the lines look poor, use the spec's fallback (an
  edge pass from the normal and depth passes).
- [ ] **Step 2: Do the full render, export and format.** Expect: the wire images align with
  the photo-real ones (same size and crops).
- [ ] **Step 3: Run `uv run --no-sync ruff check apps/web/scripts`.** Expect PASS.

### Task 6: /app calm console

**Files:**
- Modify: `app/app/page.tsx`, `components/site-header.tsx`, `components/snapshot-stage.tsx`,
  `components/change-log.tsx`, `lib/change-confidence.ts`, and any component that still
  uses a removed token (`margin`, `cover`, `tape`, `font-hand`)
- Test: `apps/web/tests/change-confidence.test.ts`

**Interfaces:**
- Produces:
  - `confidenceLevel(estimate: ChangeConfidenceEntry | null): { share: number; low: boolean } | null`.
  - `low` uses the same threshold that already picks the "possibly a missed detection"
    phrase.

- [ ] **Step 1: Write tests for `confidenceLevel`.** `null → null`. A high estimate gives
  `share` equal to the rounded probability and `low` false. An estimate under the phrase
  threshold gives `low` true.
- [ ] **Step 2: Run them.** `pnpm test`. Expect FAIL.
- [ ] **Step 3: Implement `confidenceLevel` and the change-log bar.** The bar is amber when
  `low`, and the text phrase is unchanged.
- [ ] **Step 4: Add the `snapshot-stage` scan line.** It plays once per photo change, under
  reduced-motion gating.
- [ ] **Step 5: Frame the /app panels and restyle the header.** Use `console-frame`
  brackets and the console header.
- [ ] **Step 6: Run the checks.** `pnpm lint && pnpm typecheck && pnpm test`. Expect PASS.

### Task 7: Verify

- [ ] **Step 1: Run the CI set.**
  - `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build`.
  - `uv run --no-sync ruff check .` and `uv run --no-sync ruff format --check .`.
- [ ] **Step 2: Check in the browser** with the demo history service.
  - Landing page and `/app` at 390, 768 and 1440 px and at 200% zoom.
  - Reduced motion on and off.
  - Keyboard path: skip, zoom, Esc, `/app` navigation.
  - No horizontal overflow.
  - Screenshots of synthetic panels only.
- [ ] **Step 3: Update `docs/project-checklist.md`** with what was checked.
