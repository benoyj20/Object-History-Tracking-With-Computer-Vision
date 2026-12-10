import assert from "node:assert/strict";
import test from "node:test";
import { problemSchema, videoJobSchema, type VideoJob } from "../lib/schemas";
import {
  formatBytes,
  jobProgress,
  localInputToIso,
  STAGE_SHARES,
  MAX_VIDEO_BYTES,
  startTimeNote,
  uploadSteps,
  videoMediaType,
} from "../lib/video-upload";

/** A job as the service reports it (VideoJobOut in packages/service/.../schemas.py). */
function job(changes: Partial<VideoJob> = {}): VideoJob {
  return videoJobSchema.parse({
    job_id: "0123456789abcdef0123456789abcdef",
    filename: "IMG_0420.MOV",
    stage: "finding_frames",
    created_at: "2026-12-09T14:31:00-05:00",
    finished_at: null,
    uploaded_bytes: 104_857_600,
    seconds_read: null,
    video_seconds: null,
    session_id: null,
    frame_count: null,
    started_at: null,
    start_time_source: null,
    error: null,
    failed_stage: null,
    ...changes,
  });
}

const states = (steps: ReturnType<typeof uploadSteps>) =>
  steps.map((step) => step.state);

test("the service's job and its new problem types parse", () => {
  assert.equal(job().stage, "finding_frames");
  assert.throws(() => job({ job_id: "../../etc" }));
  for (const type of ["video-invalid", "video-busy", "video-not-found"]) {
    assert.ok(
      problemSchema.safeParse({ type, title: "t", status: 409, detail: "d" })
        .success,
      type,
    );
  }
});

test("phone videos are accepted by type or by extension", () => {
  assert.deepEqual(
    videoMediaType({ name: "IMG_0420.MOV", type: "", size: 10 }),
    { ok: true, type: "video/quicktime" },
  );
  assert.deepEqual(
    videoMediaType({ name: "clip", type: "video/mp4", size: 10 }),
    { ok: true, type: "video/mp4" },
  );
  assert.equal(
    videoMediaType({ name: "photo.jpg", type: "image/jpeg", size: 10 }).ok,
    false,
  );
  assert.equal(
    videoMediaType({ name: "a.mp4", type: "video/mp4", size: 0 }).ok,
    false,
  );
  const tooBig = videoMediaType({
    name: "a.mp4",
    type: "video/mp4",
    size: MAX_VIDEO_BYTES + 1,
  });
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.ok ? "" : tooBig.message, /4\.0 GB; the limit is 4 GB/);
});

test("sizes read as KB, MB or GB", () => {
  assert.equal(formatBytes(2_000), "2 KB");
  assert.equal(formatBytes(350 * 1024 ** 2), "350 MB");
  assert.equal(formatBytes(1.5 * 1024 ** 3), "1.5 GB");
});

test("a typed start time gets this browser's UTC offset", () => {
  const iso = localInputToIso("2026-12-09T14:30");
  assert.ok(iso);
  assert.match(iso, /^2026-12-09T14:30:00[+-]\d{2}:\d{2}$/);
  // The same instant as the browser reads the typed local time.
  assert.equal(Date.parse(iso), new Date("2026-12-09T14:30").getTime());
  assert.equal(
    localInputToIso("2026-12-09T14:30:05")?.slice(0, 19),
    "2026-12-09T14:30:05",
  );
  assert.equal(localInputToIso(""), null);
  assert.equal(localInputToIso("yesterday"), null);
});

test("while uploading, the first step shows the browser's progress", () => {
  const steps = uploadSteps(null, { sent: 25, total: 100 });
  assert.deepEqual(states(steps), ["active", "pending", "pending", "pending"]);
  assert.equal(steps[0].detail, "25% of 1 KB");
});

test("each stage marks the steps before it done", () => {
  const reading = uploadSteps(
    job({ seconds_read: 42, video_seconds: 180 }),
    null,
  );
  assert.deepEqual(states(reading), ["done", "active", "pending", "pending"]);
  assert.equal(reading[0].detail, "100 MB");
  assert.equal(reading[1].detail, "42 of 180 seconds read");

  const detecting = uploadSteps(
    job({
      stage: "detecting",
      session_id: "video-2026-12-09-143005",
      frame_count: 31,
      video_seconds: 180,
    }),
    null,
  );
  assert.deepEqual(states(detecting), ["done", "done", "active", "pending"]);
  assert.equal(detecting[1].detail, "31 still frames from 180 seconds");
  assert.equal(detecting[2].detail, "31 frames");

  assert.deepEqual(states(uploadSteps(job({ stage: "done" }), null)), [
    "done",
    "done",
    "done",
    "done",
  ]);
});

test("a failed job marks the step that failed and leaves the rest undone", () => {
  const failed = uploadSteps(
    job({
      stage: "failed",
      failed_stage: "detecting",
      error: "The detector failed.",
    }),
    null,
  );
  assert.deepEqual(states(failed), ["done", "done", "failed", "pending"]);
});

test("the note says where the frames' times came from", () => {
  assert.equal(startTimeNote(job()), null);
  assert.equal(
    startTimeNote(
      job({
        started_at: "2026-12-09T14:30:05-05:00",
        start_time_source: "apple-creationdate",
      }),
    ),
    "Times count from the phone's recording time.",
  );
});

test("the job's picture moves only with measured progress", () => {
  assert.equal(jobProgress(null, null), 0);
  assert.equal(jobProgress(null, { sent: 50, total: 100 }), 0.15);
  // Reading frames: by the seconds read.
  assert.equal(
    jobProgress(job({ seconds_read: 30, video_seconds: 60 }), null),
    0.3 + (0.75 - 0.3) * 0.5,
  );
  // No measure while detecting: it holds at the stage's start.
  assert.equal(
    jobProgress(job({ stage: "detecting" }), null),
    STAGE_SHARES.detecting[0],
  );
  assert.equal(jobProgress(job({ stage: "done" }), null), 1);
  assert.equal(
    jobProgress(job({ stage: "failed", failed_stage: "detecting" }), null),
    STAGE_SHARES.detecting[0],
    "a failed job stays where it stopped",
  );
  // Never past its stage, even if the counts overshoot.
  assert.equal(
    jobProgress(job({ seconds_read: 90, video_seconds: 60 }), null),
    STAGE_SHARES.finding_frames[1],
  );
});

test("a job says when it needs the start time, and carries its session name", () => {
  const failed = job({
    stage: "failed",
    failed_stage: "finding_frames",
    failure_reason: "start_time_missing",
    error:
      "The video does not say when it was recorded; enter the time recording started.",
    name: "Breakfast clean-up",
  });
  assert.equal(failed.failure_reason, "start_time_missing");
  assert.equal(failed.name, "Breakfast clean-up");
  // Unknown reasons are a contract mismatch, not something to guess at.
  assert.throws(() => job({ failure_reason: "other" as never }));
  // Older services without the new fields still parse.
  assert.equal(job().failure_reason, undefined);
});
