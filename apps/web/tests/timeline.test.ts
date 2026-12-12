import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { changeLog, changeTitle, startingCounts } from "../lib/change-log";
import { describeEvidence } from "../lib/evidence";
import {
  askResponseSchema,
  eventsSchema,
  sessionPhotosSchema,
} from "../lib/schemas";
import {
  buildLanes,
  changeIndexes,
  changesAt,
  nextChange,
  previousChange,
} from "../lib/timeline";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const photos = sessionPhotosSchema.parse(fixture("session-photos.json")).photos;
const events = eventsSchema.parse(fixture("events-session.json")).events;

test("lanes follow only the recorded changes", () => {
  const lanes = buildLanes(photos, events);
  const cup = lanes.find((lane) => lane.className === "cup");
  assert.ok(cup);
  // Two cups from the first photo; one taken away, confirmed at photo 4 (index 3).
  assert.deepEqual(cup.counts, [2, 2, 2, 1, 1, 1, 1, 1, 1, 1]);
  const removal = cup.changes.find((c) => c.change.change === "removed");
  assert.deepEqual([removal?.afterIndex, removal?.byIndex], [2, 3]);
  const spoon = lanes.find((lane) => lane.className === "spoon");
  assert.deepEqual(spoon?.counts.slice(5, 8), [0, 1, 1]);
});

test("change navigation", () => {
  const lanes = buildLanes(photos, events);
  const indexes = changeIndexes(lanes);
  // Cup removed (first seen gone at index 3), spoon added (6), knife removed (8).
  assert.deepEqual(indexes, [3, 6, 8]);
  assert.equal(previousChange(indexes, 3), null);
  assert.equal(nextChange(indexes, 3), 6);
  assert.equal(previousChange(indexes, 8), 6);
  assert.equal(changesAt(lanes, 6).length, 1);
  assert.equal(changesAt(lanes, 7).length, 0);
});

test("evidence is described from the lookup's own result", () => {
  const answer = askResponseSchema.parse(fixture("ask-answered.json"));
  const view = describeEvidence(answer.evidence[0]);
  assert.match(view.title, /^Counts at 9:20/);
  assert.match(view.detail ?? "", /1 cup/);
  assert.deepEqual(view.jump, {
    session: "2026-12-01-0900",
    at: "2026-12-01T09:18:00-05:00",
    // A counts lookup is about no one class, so it points at none.
    className: null,
  });
  const rejected = describeEvidence({
    tool: "run_sql",
    arguments: {},
    result: { error: "unknown tool" },
    is_error: true,
  });
  assert.equal(rejected.isError, true);
});

test("a change lookup jumps to its latest confirmed change", () => {
  const change = (
    kind: string,
    after: string | null,
    by: string,
  ): Record<string, unknown> => ({
    session_id: "2026-12-01-0900",
    class_name: "knife",
    change: kind,
    count_before: kind === "removed" ? 1 : 0,
    count_after: kind === "removed" ? 0 : 1,
    happened_after: after,
    happened_by: by,
  });
  const view = describeEvidence({
    tool: "class_events",
    arguments: { class_name: "knife", session_id: null },
    result: {
      events: [
        change("present_at_first_photo", null, "2026-12-01T09:00:00-05:00"),
        change(
          "removed",
          "2026-12-01T09:42:00-05:00",
          "2026-12-01T09:48:00-05:00",
        ),
      ],
      truncated: false,
    },
    is_error: false,
  });
  assert.equal(view.title, "Changes (knife)");
  assert.match(
    view.detail ?? "",
    /^2 changes found; latest: knife taken away between 9:42 and 9:48/,
  );
  assert.deepEqual(view.jump, {
    session: "2026-12-01-0900",
    at: "2026-12-01T09:48:00-05:00",
    // The jump points at the class the change was about.
    className: "knife",
  });

  const onlyStart = describeEvidence({
    tool: "class_events",
    arguments: { class_name: "knife", session_id: null },
    result: {
      events: [
        change("present_at_first_photo", null, "2026-12-01T09:00:00-05:00"),
      ],
      truncated: false,
    },
    is_error: false,
  });
  assert.equal(onlyStart.jump, null);
  assert.equal(onlyStart.detail, "1 change found");
});

test("the change log reads as plain sentences, oldest first", () => {
  const lanes = buildLanes(photos, events);
  const log = changeLog(lanes, photos);

  assert.deepEqual(
    log.map((entry) => entry.title),
    ["A cup was taken away", "A spoon was put down", "A knife was taken away"],
  );
  const cup = log[0];
  assert.equal(cup.before?.captured_at, "2026-12-01T09:12:00-05:00");
  assert.equal(cup.after.captured_at, "2026-12-01T09:18:00-05:00");
  assert.equal(
    startingCounts(lanes),
    "2 cups, 1 fork, 1 glass, 1 knife, 1 plate",
  );
});

test("change titles handle several items and vowels", () => {
  const [entry] = changeLog(buildLanes(photos, events), photos);
  const several = {
    ...entry.change,
    change: { ...entry.change.change, count_before: 3, count_after: 1 },
  };
  assert.equal(changeTitle(several), "2 cups were taken away");
  const egg = {
    ...entry.change,
    change: {
      ...entry.change.change,
      class_name: "egg",
      change: "added" as const,
      count_before: 0,
      count_after: 1,
    },
  };
  assert.equal(changeTitle(egg), "An egg was put down");
});
