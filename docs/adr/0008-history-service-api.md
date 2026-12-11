# 0008: History service API

Date: 2026-12-08. Status: accepted (proposed by Benoy; agreed by Justin on 2026-12-11).

## Context

[ADR 0002](0002-assistant-claude-sqlite-web.md) and [ADR 0004](0004-nextjs-front-end.md)
chose a FastAPI history service and a Next.js front end, and the web rules say the web app
never opens the SQLite history or holds the Claude key. Neither ADR fixed the API itself. The
history is a class-count history ([ADR 0007](0007-class-count-history.md)), and the assistant
(`packages/assistant`) already reads it through `HistoryReader` and answers with
`Conversation.ask`. The service's responses and the web app's zod schemas are a shared
interface, so their shape and the way they are kept in step need to be agreed.

## Decision

- **One reader, read-only.** The service (`packages/service`, `objhist_service`) opens the
  history read-only at startup with the preset in `OBJHIST_ASSISTANT_PRESET`, and serves every
  request from one `HistoryReader`. It adds no SQL of its own and never writes the history. A
  missing or unreadable history is not a startup failure: `/health` reports why
  (`missing_file`, `preset_invalid`, `schema_mismatch`, `no_runs`, `inconsistent`) and the
  history endpoints answer 503 `history-unavailable`. A changed history is picked up on restart.
- **Endpoints** (all `GET` except `/ask`):
  - `/health`: always 200; history and assistant status, when the history was read, and
    the data version (preset, detector version, tracker version and run IDs).
  - `/sessions`, `/sessions/{session_id}/photos`: sessions with photo and change counts,
    and one session's photos in order.
  - `/sessions/{session_id}/detected-counts`: boxes per class the detector found in each
    photo at the counting run's threshold, before the 2-photo rule, so the page can show
    where the detector and the confirmed count differ.
  - `/sessions/{session_id}/change-confidence`: an estimate of how likely each recorded
    change is to be real, from the per-photo detected counts (`count-prob-v1`, ADR 0009). It
    annotates the tracker's changes and never alters them.
  - `/sessions/{session_id}/boxes?aligned=`: every photo's boxes in one session, for the
    placement heatmap. With `aligned=true` each photo's boxes are also mapped into the first
    photo's frame using the tracking package's box-based camera alignment; a photo that cannot
    be aligned is marked so and gets no mapped boxes. Since 2026-12-10 each photo is aligned
    onto the last aligned photo before it and chained back to the first (falling back to the
    first photo directly), with rotations above 45 degrees refused and a still camera kept
    still; aligning straight onto the first photo had accepted upside-down fits once most
    objects had changed.
  - `/spot?photo_id=&box=`: how long a box of one class has been at one spot, walking the
    session's aligned photos both ways from the chosen box until the class is missing from the
    spot in 2 photos in a row, the session ends, or alignment fails. It says "any cup at this
    place", not "this cup": the history has no identities.
  - `/sessions/{session_id}/moves` (2026-12-11): the moves recorded for a session
    ([ADR 0012](0012-class-count-moves.md)), each with both photos and both boxes as `/snapshot`
    numbers them. They come from the newest `class-count-v2` run made from the same detections
    as the counting run the preset chose; without one the answer is `not_recorded`, which is not
    "nothing moved". The counts the assistant reads are unchanged. Each `/sessions` entry also
    gives `move_count`, the number of those moves, or null when they were not recorded.
  - `/move-trails?photo_id=` (2026-12-11): for each move whose new spot was first seen in this
    photo, the old spot's box carried into this photo with the keypoint homography the moves
    were found with (straight from the photo before, or through each photo between). When the
    photos cannot be lined up, or a photo file is missing, no box is given and the reason is.
  - `/counts?at=`: confirmed counts per class at a time, with the photo they come from.
  - `/events?class_name&session_id&start&end&limit`: count changes, at most 500 a page.
  - `/snapshot?photo_id=` or `?at=`: one photo's boxes (as fractions of the image), its
    neighbours, its place in the session, and the confirmed counts at that photo.
  - `/photos/{session_id}/{file}?size=640|1280|full`: a WebP copy of a photo the history
    knows, downscaled or (`full`) at its own resolution, always re-encoded with EXIF
    (including GPS) removed. Paths are checked against the
    history and must stay inside `OBJHIST_SEQUENCES_DIR`.
  - `POST /ask`: one question, optionally in an existing conversation; returns the answer
    text, the outcome, the model, the history it was read through, and the evidence (each
    tool call with its arguments and result). `check` lists every time and count the answer
    states and whether a lookup in `evidence` returned it (`verified`, `unverified`, or
    `no_claims`); it annotates the answer and never changes it. When
    `OBJHIST_MLFLOW_TRACKING_URI` is set, each question is also traced to that local MLflow
    store (question, tool calls, answer, check, data version); tracing failures never fail a
    question.
- **Times and changes.** Every time carries its UTC offset as recorded. A change is reported
  with both photos (`happened_after`, `happened_by`), never as one moment; the page shows the
  interval between them.
- **Errors.** Every error is an RFC 9457 `application/problem+json` body with a short `type`
  slug, a title and an actionable detail, without file paths or keys. Busy and upstream
  rate-limit errors carry `Retry-After`. A declined question is a normal answer
  (`outcome: "declined"`), not an error.
- **Conversations** live in memory: at most 50, dropped after 2 hours idle or 20 turns. One
  question runs at a time; a second gets 503 `assistant-busy`. Each Claude request has a 60 s
  timeout and one retry, and a whole question stops after 200 s with 504 `assistant-timeout`
  (before the web relay's 240 s), so an abandoned question never holds the slot or adds an
  unseen answer to the conversation.
- **Local only.** The service binds to 127.0.0.1, accepts only `127.0.0.1` and `localhost`
  as hosts, and limits request bodies to 16 KiB. It has no login; it must not be exposed on a
  network without adding one. The web app likewise binds to 127.0.0.1 and refuses other
  `Host` headers (`apps/web/proxy.ts`), so a rebound domain cannot use its relays.
- **Contract.** Pydantic models (`objhist_service.schemas`, `extra="forbid"`) define the
  responses; `apps/web/lib/schemas.ts` mirrors them in zod and rejects anything else.
  `make fixtures` records real responses from a synthetic demo history into
  `apps/web/tests/fixtures/`, the web tests parse them, and a service test fails when they are
  out of date. A change to a response updates the model, the zod schema and the fixtures in
  one PR.

## Consequences

- The page can only show what the history records: counts per class, changes as intervals,
  and boxes per photo. It cannot show object identities or moves until the history stores
  them.
- Additive changes to `packages/assistant` were needed: `ToolCall.result` (to show evidence),
  `HistoryReader.photos`, `photo` and `photo_detections_of`, and a `check_same_thread` option
  for the shared read-only connection.
- In-memory conversations are lost on restart, and one question at a time limits the service
  to one user, which fits a local demo.
- Photos leave the service only downscaled and without metadata; the photos never reach
  Claude.
