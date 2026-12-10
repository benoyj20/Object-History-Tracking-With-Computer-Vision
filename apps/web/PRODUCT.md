# Product

<!-- impeccable:product-schema 1 -->

Written by Claude Code on 2026-12-09 from the repository and the owner's brief ("redesign the
whole website to look like an actual product we sell to customers"; "don't ask me questions,
always go with the recommended step"). The init interview was not run, at the owner's request.
Facts marked _(inferred)_ come from that brief, not from a confirmed answer; confirm or correct
them.

## Platform

web

## Users

- Primary _(inferred)_: a household that wants to know what is on its kitchen counter, what
  changed and when, without watching it. They look at the history after the fact, on a laptop or
  a phone, and ask questions in plain English ("when was the last cup taken away?").
- Today's real users: the two-person CS5330 team that builds it, and the course staff who
  evaluate it. The product's honesty rules come from that evaluation (see Product Principles).

## Product Purpose

Counterlog _(name inferred; the repository calls it "object history tracking" and "physical
version control")_ turns a sequence of still photos of a kitchen counter into a history: what was
there in each photo, when each count changed, and grounded answers to questions about it.
Success is a person trusting an answer enough not to go and check the counter.

## Positioning

Version history for a physical surface. It reports what the photos can prove, and no more: a
change is an interval between two photos ("between 9:30 and 9:36 am"), never a fabricated exact
time; a one-photo detector slip is never a removal; every time and count in an assistant answer
is checked against the history it came from.

## Operating Context

- Photos are taken by the household (a phone on a stand, now and then), not streamed. They are
  processed offline: a YOLO detector finds objects, the tracker counts each class per photo and
  confirms a change only when the new count holds for 2 photos in a row (`class-count-v1`).
- A FastAPI history service on 127.0.0.1 serves the read-only history and runs the Claude
  assistant. The Next.js web app (this folder) is the only front end; it never opens the
  database or holds the API key.
- The app is used after the fact: pick a session, scrub its photos, read the changes, ask.

## Capabilities and Constraints

- Six classes: cup, glass, plate, fork, knife, spoon. Counts per class; no object identities
  ("a cup", never "the blue cup").
- App features that exist today: session and photo scrubber with zoom, box overlays and the
  original photo; change log with before/after photos and a compare dialog; time-lapse player;
  "how long here?" spot history; change-confidence estimates; detector-vs-history check;
  placement heatmap; compare two moments; session summary; assistant with answer check and
  evidence photos.
- Local only: binds to 127.0.0.1 and refuses other hosts. No accounts and no login; the history and photos stay on this computer. Questions to the assistant go to a hosted language model (Claude) as text from the history; photos are never sent.
- Photos are re-encoded with EXIF and GPS removed before the browser sees them. Photos are never
  sent to the language model; it receives text from the history only.
- Undecided: pricing, plans, distribution, hardware requirements for customers, a real
  product name and domain.

## Brand Commitments

- Every class has one colour (Okabe-Ito colour-blind-safe set) and one glyph, and is never
  identified by colour alone (`components/class-glyph.tsx`).
- The logo mark is two detection boxes on a tile (`app/icon.svg`). _(inferred as keepable)_

## Evidence on Hand

- A synthetic demo history of drawn counter photos (`python -m objhist_service.demo`): two
  sessions on Dec 1, with a cup taken away 9:12–9:18 am, a spoon put down 9:30–9:36 am, a knife
  taken away 9:42–9:48 am, and a cup put down 6:40–6:45 pm. Safe for screenshots and marketing.
- Real detector and history results in `docs/detector-results.md`.
- Absent, and never to be fabricated: customers, testimonials, logos of users, press, usage
  numbers, accuracy claims beyond the recorded results, prices, integrations.
- Real kitchen photos exist under `data/` but must never appear on the site, in screenshots or
  in commits.

## Product Principles

1. Say only what the photos prove: intervals, not moments; "not seen" is not "removed".
2. Show the evidence behind every answer, and say when something cannot be known.
3. Private by default: the household's photos stay on its own machine.
4. Calm after-the-fact reading beats live monitoring; nothing here is surveillance.

## Accessibility & Inclusion

WCAG 2.2 AA: 44 px touch targets, visible focus, no colour-only status, text alternatives for
photos and charts, reduced-motion respected, layouts from 360 px up with no page-level
horizontal scroll (`apps/web/AGENTS.md`).
