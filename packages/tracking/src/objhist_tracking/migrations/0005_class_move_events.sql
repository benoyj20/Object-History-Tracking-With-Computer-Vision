-- Moves from the counting tracker (`class-count-v2`). Like its count events, a move belongs to a
-- class, not to an identified object: some box of the class left one spot and a box of the class
-- is at another, at least the run's `min_move_distance` away once the two photos are lined up
-- (the run's settings_json records the threshold and the alignment settings).
--
-- Snapshots are sparse, so each move is placed between two photos: frame_before is the last
-- photo with a box at the old spot (detection_before), frame_after the first with a box at the
-- new spot (detection_after). The positions are those detections' boxes; distance is between
-- the middles of their bottom edges (where the objects stand) after lining the photos up, in
-- units of the photo's long side.
CREATE TABLE class_move_events (
    event_id INTEGER PRIMARY KEY,
    tracker_run_id INTEGER NOT NULL REFERENCES tracker_runs (tracker_run_id),
    class_name TEXT NOT NULL,
    frame_before_id TEXT NOT NULL REFERENCES frames (frame_id),
    frame_after_id TEXT NOT NULL REFERENCES frames (frame_id),
    detection_before_id INTEGER NOT NULL REFERENCES detections (detection_id),
    detection_after_id INTEGER NOT NULL REFERENCES detections (detection_id),
    distance_long_sides REAL NOT NULL CHECK (distance_long_sides > 0),
    CHECK (frame_before_id <> frame_after_id),
    CHECK (detection_before_id <> detection_after_id)
) STRICT;

CREATE INDEX class_move_events_by_run ON class_move_events (tracker_run_id);

-- Consecutive photo pairs of a `class-count-v2` run that could not be lined up: whether anything
-- moved between them is unknown, which is not the same as no move. A run with no rows here lined
-- up every pair.
CREATE TABLE class_move_gaps (
    tracker_run_id INTEGER NOT NULL REFERENCES tracker_runs (tracker_run_id),
    frame_before_id TEXT NOT NULL REFERENCES frames (frame_id),
    frame_after_id TEXT NOT NULL REFERENCES frames (frame_id),
    PRIMARY KEY (tracker_run_id, frame_before_id),
    CHECK (frame_before_id <> frame_after_id)
) STRICT;
