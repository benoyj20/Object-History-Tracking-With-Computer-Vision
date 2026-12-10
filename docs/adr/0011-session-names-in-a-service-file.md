# 0011: Session names in a file the history service owns

Date: 2026-12-10. Status: proposed (Benoy; Justin should review it, since it adds a field to
the session list the service returns and a write endpoint next to his history).

## Context

Sessions are known by their ID and the time of their first photo ("Dec 1, 9:00 am"). With
video uploads (ADR 0010) there are more of them, and Benoy wants to call one "Breakfast
clean-up", both when uploading a video and later. The history's SQLite format belongs to the
tracking package (ADR 0006) and changes only with ordered migrations agreed by both leads; a
display label is not history evidence and should not need one.

The upload form also had an optional "Recording started" field. Most phone videos carry
their own start time, so the field mostly invited people to type a time that the file
already had, or a wrong one.

## Decision

- **Names live in a service-owned JSON file**, `session-names.json` next to the history by
  default (`OBJHIST_SESSION_NAMES_PATH` overrides it): `{"version": 1, "names": {"<session
  ID>": "<name>"}}` (`objhist_service/session_names.py`). The history is never written for a
  rename.
- **Names are labels, not identity.** 1 to 60 characters after trimming, no control
  characters; an empty name clears it. The page shows the name with the session's time beside
  it, so the time stays the honest identifier.
- **The file is validated on every read.** A missing file means no names; a file that cannot
  be read or does not match the format is a `session-names-unavailable` problem (503) from
  `GET /sessions` and the rename endpoint, never an empty list, so a broken file is noticed
  rather than silently overwritten by the next rename. Writes are whole-file and atomic (a
  temporary file in the same folder, then `os.replace`) under a lock; the service is the only
  writer.
- **API (additive).** `SessionOut` gains `name: str | None`. `PUT /sessions/{session_id}/name`
  with `{"name": "..."}` returns the updated session (404 unknown session, 422 invalid name).
  `POST /videos` accepts an optional `name` query parameter; the job keeps it and names the
  session when it is done. If saving the name fails, the job still succeeds and says so in
  `name_error`.
- **The start time is asked for only when the video has none.** `objhist_detection.video_frames`
  exits with code 3 (`EXIT_NO_START_TIME`) in that case, and the job reports
  `failure_reason: "start_time_missing"`. Only then does the page ask when recording started,
  and the same video is sent again with `started_at`. Nothing guesses a time (not the upload
  time, not the file's date).

## Consequences

- Names are not in history backups or copies of the SQLite file; copying a history to another
  machine loses them unless the names file is copied too. A session removed from the history
  keeps its entry in the file, which is harmless and can be deleted by hand.
- The assistant's `list_sessions` tool does not see names yet, so it cannot answer "what
  happened in Breakfast clean-up"; adding them is a follow-up in `packages/assistant`.
- A hand-edited, broken names file stops the session list until it is fixed or deleted; the
  error says which file and what is wrong, without its full path.
- If names ever need to be history evidence (for example shared between machines through the
  history), they should move into the history with a migration, superseding this record.
