import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { snapshotSchema, type Snapshot } from "../lib/schemas";
import { timeNotice } from "../lib/time-notice";

const snapshot = (name: string): Snapshot =>
  snapshotSchema.parse(
    JSON.parse(
      readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"),
    ),
  );

describe("timeNotice", () => {
  it("says nothing when the photo is at the time asked for", () => {
    assert.equal(
      timeNotice("2026-12-01T09:36:00-05:00", snapshot("snapshot-photo.json")),
      null,
    );
  });

  it("names the earlier photo when no photo is at that time", () => {
    const notice = timeNotice(
      "2026-12-01T09:39:00-05:00",
      snapshot("snapshot-photo.json"),
    );
    assert.match(notice ?? "", /No photo was taken at 9:39\sam.*9:36\sam/);
  });

  it("says nothing is known before the first photo", () => {
    const notice = timeNotice(
      "2026-11-30T12:00:00-05:00",
      snapshot("snapshot-before-first.json"),
    );
    assert.match(notice ?? "", /No photo was taken at or before/);
  });

  it("says when the time is after the session's last photo", () => {
    const latest = snapshot("snapshot-latest.json");
    const notice = timeNotice("2026-12-01T21:00:00-05:00", {
      ...latest,
      status: "after_session_end",
    });
    assert.match(
      notice ?? "",
      /after this session's last photo, taken at 6:55\spm.*between that photo and now/,
    );
  });

  it("says when the time could not be looked up", () => {
    assert.match(
      timeNotice("2026-12-01T09:00:00-05:00", null) ?? "",
      /could not be looked up/,
    );
  });
});
