# 0007: Class-count history as the proposed default tracker

Date: 2026-12-05. Status: proposed by Justin; needs Benoy's agreement, because it changes what
the history records and what evaluation scores.

## Context

[ADR 0006](0006-history-store-schema-and-detection-import.md) stores object-level tracker
runs: each detection is assigned to an object, and events belong to objects. On the 8
first-kitchen sessions, where the same seven objects stay on the counter, the best object
tracker (`appearance-aligned-v2`) still reported 222 objects instead of 56, with 323 false added
or removed events. Most errors come from appearance matching: DINOv2 rates the knife below the
0.5 similarity threshold against itself in 55% of consecutive photos (fork 44%, spoon 29%, cups
4%). Each identity mistake becomes a false removal plus a false addition.

Per-class detection counts on the same photos are much steadier: forks differ from their usual
count in 5% of photos, knives and spoons in 3%, cups in 1%, plates and glasses never, and almost
every difference lasts one photo.

## Decision

- **Count by default, once agreed.** Until both contributors agree, counting is a separate
  command (`objhist_tracking.count_session`) beside the object tracker
  (`objhist_tracking.track_session`); nothing selects it automatically. A new tracker version, `class-count-v1`
  (`objhist_tracking.class_counter`), never tells objects of one class apart. It counts each
  class's detections per processed photo and records an `added` or `removed` event only when a
  class's count changes and the new count holds in `CHANGE_CONFIRMATION_FRAMES` (2) photos in a
  row, the same rule as the object tracker's removal. Moves are not recorded.
- **Intervals.** An event runs from the last photo that still showed the old count to the
  first photo of the run that confirmed the new one. The first photo's counts are recorded as
  `added` events with no earlier photo, because their placement time is unknown.
- **Starting counts are not confirmed.** The first photo alone sets them, so an object missed
  in the first photo is recorded as added between the first photo and a later one. Confirming
  the starting counts too was considered (2026-12-06) and not adopted: it would have removed 2
  of the 17 events on the provided sessions, but the rule would have been chosen after seeing
  those sessions.
- **Storage.** Migration `0004_class_count_events` adds `class_count_events`, keyed to an
  ordinary `tracker_runs` row, with the class, both counts, and the two photos. Counting runs
  write no `objects`, `observations`, or `events`; readers tell the two kinds of run apart by
  `tracker_runs.tracker_version`. Migrations `0001`–`0003` are unchanged.
- **Object tracking stays.** The object trackers remain for comparison and as the basis of a
  later, optional step that keeps separate identities only for objects that are clearly
  distinguishable (fully visible, and clearly unlike every other object of their class over
  several photos). That step is not built; it must show it adds correct detail without adding
  false events before it is used.

## Consequences

- The history says "a knife was put down between 2:10 and 2:25" rather than which knife.
  Questions about one specific item cannot be answered until the identity step exists.
- Some real changes are invisible by design: one item swapped for another of its class, and
  an item added while another of its class is removed in the same interval.
- A photo whose framing leaves an object out looks like a removal if it lasts for 2 photos or
  more. The rule does not guard against longer misses: in the second-kitchen sessions, objects
  missing from 2 to 4 photos in a row gave removed-then-added pairs.
- The [evaluation protocol](../evaluation-protocol.md) matches events by `object_id` and box
  IoU, which class-level events do not have. Scoring this tracker needs a class-level matching
  rule agreed in the protocol before any evaluation run.
- The assistant and history service must read `class_count_events` for counting runs.
