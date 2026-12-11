import type { VideoJob } from "./schemas";

/*
 * What the "Add a video" panel shows: which files it accepts, and each step of
 * turning a video into a session (service videos.py), in words. Plain functions
 * so they can be tested without a browser.
 */

/** The panel's anchor: the landing page links to `/app#add-video`, which opens it. */
export const VIDEO_PANEL_ID = "add-video";

/** The service's limit (MAX_VIDEO_BYTES in packages/service/.../videos.py). */
export const MAX_VIDEO_BYTES = 4 * 1024 ** 3;
export const VIDEO_TYPES: Readonly<Record<string, string>> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
};
/** How often the panel asks how the job is going while it runs. */
export const POLL_INTERVAL_MS = 1_500;
export const JOB_ID_PATTERN = /^[0-9a-f]{32}$/;
export const MAX_FILENAME_CHARACTERS = 200;

/** The media type to send for a picked file, or an error to show instead. */
export function videoMediaType(file: {
  name: string;
  type: string;
  size: number;
}): { ok: true; type: string } | { ok: false; message: string } {
  const extension = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
  const byType = Object.values(VIDEO_TYPES).includes(file.type)
    ? file.type
    : null;
  const type = byType ?? VIDEO_TYPES[extension] ?? null;
  if (type === null) {
    return {
      ok: false,
      message: "Pick an MP4 or MOV video recorded with the phone's camera.",
    };
  }
  if (file.size === 0) {
    return { ok: false, message: "That file is empty." };
  }
  if (file.size > MAX_VIDEO_BYTES) {
    return {
      ok: false,
      message: `That video is ${formatBytes(file.size)}; the limit is 4 GB. Record a shorter one.`,
    };
  }
  return { ok: true, type };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/**
 * A `datetime-local` value ("2026-12-09T14:30") as ISO 8601 with this
 * browser's UTC offset at that moment, or null when empty or invalid.
 */
export function localInputToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return null;
  const moment = new Date(value);
  if (Number.isNaN(moment.getTime())) return null;
  const offsetMinutes = -moment.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const hours = String(Math.floor(Math.abs(offsetMinutes) / 60)).padStart(
    2,
    "0",
  );
  const minutes = String(Math.abs(offsetMinutes) % 60).padStart(2, "0");
  const seconds = value.length === 16 ? ":00" : "";
  return `${value}${seconds}${sign}${hours}:${minutes}`;
}

export type StepState = "done" | "active" | "pending" | "failed";

export interface UploadStep {
  key: "upload" | "frames" | "detect" | "save";
  label: string;
  state: StepState;
  detail: string | null;
}

const ORDER: VideoJob["stage"][] = [
  "uploading",
  "finding_frames",
  "detecting",
  "saving",
  "done",
];

function stepState(
  stage: VideoJob["stage"],
  step: VideoJob["stage"],
  failedAt: VideoJob["stage"] | null,
): StepState {
  if (stage === "failed") {
    if (failedAt === step) return "failed";
    return failedAt !== null && ORDER.indexOf(step) < ORDER.indexOf(failedAt)
      ? "done"
      : "pending";
  }
  const now = ORDER.indexOf(stage);
  const here = ORDER.indexOf(step);
  return here < now ? "done" : here === now ? "active" : "pending";
}

/**
 * The four steps with their state and a line of progress. Before the service
 * has answered, `upload` carries the browser's own upload progress.
 */
export function uploadSteps(
  job: VideoJob | null,
  upload: { sent: number; total: number } | null,
): UploadStep[] {
  const stage = job?.stage ?? "uploading";
  const failedAt = job?.stage === "failed" ? (job.failed_stage ?? null) : null;
  const state = (step: VideoJob["stage"]) => stepState(stage, step, failedAt);
  const percent =
    upload && upload.total > 0
      ? Math.min(100, Math.round((upload.sent / upload.total) * 100))
      : null;
  const seconds =
    job?.seconds_read != null && job.video_seconds
      ? `${job.seconds_read} of ${job.video_seconds} seconds read`
      : null;
  return [
    {
      key: "upload",
      label: "Upload the video",
      state: state("uploading"),
      detail:
        job && job.uploaded_bytes > 0
          ? formatBytes(job.uploaded_bytes)
          : percent !== null && upload
            ? `${percent}% of ${formatBytes(upload.total)}`
            : null,
    },
    {
      key: "frames",
      label: "Find the still moments, a look every half second",
      state: state("finding_frames"),
      detail:
        job?.frame_count != null
          ? `${job.frame_count} still frames from ${job.video_seconds ?? 0} seconds`
          : seconds,
    },
    {
      key: "detect",
      label: "Find the objects in each frame",
      state: state("detecting"),
      detail:
        job?.frame_count != null && state("detecting") === "active"
          ? `${job.frame_count} frames`
          : null,
    },
    {
      key: "save",
      label: "Write the session into the history and find what moved",
      state: state("saving"),
      detail: null,
    },
  ];
}

/** Where the frames' times came from, for the panel's note. */
export function startTimeNote(job: VideoJob): string | null {
  if (!job.started_at || !job.start_time_source) return null;
  const source = {
    "apple-creationdate": "the phone's recording time",
    mvhd: "the video file's clock",
    given: "the time you entered",
  }[job.start_time_source];
  return `Times count from ${source}.`;
}

/**
 * Each stage's share of the whole job, for the panel's picture. A stage moves
 * within its share only by what is measured (bytes sent, seconds of video
 * read); the others hold at their start until the service reports the next
 * stage, so the picture never runs ahead of the job.
 */
export const STAGE_SHARES: Record<
  Exclude<VideoJob["stage"], "done" | "failed">,
  readonly [start: number, end: number]
> = {
  uploading: [0, 0.3],
  finding_frames: [0.3, 0.75],
  detecting: [0.75, 0.92],
  saving: [0.92, 0.98],
};

/** How far along the job is, from 0 to 1. A failed job stays where it stopped. */
export function jobProgress(
  job: VideoJob | null,
  upload: { sent: number; total: number } | null,
): number {
  if (job?.stage === "done") return 1;
  const stage =
    job?.stage === "failed"
      ? (job.failed_stage ?? "uploading")
      : (job?.stage ?? "uploading");
  const [start, end] = STAGE_SHARES[stage];
  let within = 0;
  if (job?.stage !== "failed") {
    if (stage === "uploading" && upload && upload.total > 0) {
      within = upload.sent / upload.total;
    } else if (
      stage === "finding_frames" &&
      job?.seconds_read != null &&
      job.video_seconds
    ) {
      within = job.seconds_read / job.video_seconds;
    }
  }
  return start + (end - start) * Math.min(1, Math.max(0, within));
}
