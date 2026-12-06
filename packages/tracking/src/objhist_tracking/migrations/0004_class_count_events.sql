-- Class-level history from the counting tracker (`class-count-v1`), which never tells objects
-- of one class apart, so its events belong to a class, not to a row in `objects`. Its runs are
-- ordinary `tracker_runs` rows (with no appearance model) and write no objects, observations,
-- or object events. A reader tells the two kinds apart by `tracker_runs.tracker_version`.
--
-- Snapshots are sparse, so each change is placed between two photos:
-- - added: the class's count rose from count_before to count_after. frame_before is NULL
--   only for the session's starting count (count_before 0), whose placement time is unknown.
-- - removed: the count fell. Written only once the lower count is confirmed by the run's rule,
--   so a missed detection or occlusion is not a removal.
-- frame_before is the last photo that still showed count_before; frame_after is the first
-- photo of the run that confirmed count_after.
CREATE TABLE class_count_events (
    event_id INTEGER PRIMARY KEY,
    tracker_run_id INTEGER NOT NULL REFERENCES tracker_runs (tracker_run_id),
    class_name TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('added', 'removed')),
    count_before INTEGER NOT NULL CHECK (count_before >= 0),
    count_after INTEGER NOT NULL CHECK (count_after >= 0),
    frame_before_id TEXT REFERENCES frames (frame_id),
    frame_after_id TEXT NOT NULL REFERENCES frames (frame_id),
    CHECK ((event_type = 'added' AND count_after > count_before)
        OR (event_type = 'removed' AND count_after < count_before)),
    CHECK (frame_before_id IS NOT NULL OR (event_type = 'added' AND count_before = 0)),
    CHECK (frame_before_id IS NULL OR frame_before_id <> frame_after_id)
) STRICT;

CREATE INDEX class_count_events_by_run ON class_count_events (tracker_run_id);
