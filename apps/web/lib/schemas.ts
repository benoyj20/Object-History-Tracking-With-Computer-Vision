import { z } from "zod";
import { SESSION_ID_PATTERN } from "@/lib/params";

/*
 * Schemas of the history service's responses. They mirror
 * packages/service/src/objhist_service/schemas.py; the recorded fixtures in
 * tests/fixtures (regenerated with `uv run python -m objhist_service.export_fixtures`)
 * are parsed by tests/schemas.test.ts, so a change on either side fails CI.
 * Objects are strict: an unexpected field is a contract mismatch, not something
 * to ignore.
 */

/** ISO 8601 with an explicit UTC offset, as the history stores photo times. */
export const isoWithOffset = z.iso.datetime({ offset: true });

export const photoRefSchema = z.strictObject({
  photo_id: z.string().min(1),
  session_id: z.string().min(1),
  captured_at: isoWithOffset,
});
export type PhotoRef = z.infer<typeof photoRefSchema>;

export const dataVersionSchema = z.strictObject({
  preset: z.string(),
  description: z.string(),
  detector_version: z.string(),
  tracker_version: z.string(),
  tracker_run_ids: z.array(z.number().int()),
});
export type DataVersion = z.infer<typeof dataVersionSchema>;

export const historyReasonSchema = z.enum([
  "missing_file",
  "schema_mismatch",
  "preset_invalid",
  "no_runs",
  "inconsistent",
]);

export const healthSchema = z.strictObject({
  status: z.enum(["ok", "degraded"]),
  history: z.strictObject({
    available: z.boolean(),
    reason: historyReasonSchema.nullable().optional(),
    detail: z.string().nullable().optional(),
    loaded_at: isoWithOffset.nullable().optional(),
    session_count: z.number().int(),
    photo_count: z.number().int(),
    data: dataVersionSchema.nullable().optional(),
    sessions_without_run: z.array(z.string()),
  }),
  assistant: z.strictObject({
    configured: z.boolean(),
    model: z.string().nullable().optional(),
    detail: z.string().nullable().optional(),
  }),
});
export type Health = z.infer<typeof healthSchema>;

export const sessionSchema = z.strictObject({
  session_id: z.string(),
  photo_count: z.number().int().positive(),
  first_photo: photoRefSchema,
  last_photo: photoRefSchema,
  change_count: z.number().int().nonnegative(),
  /**
   * Moves recorded for the session, or null when they were not recorded:
   * then nothing is known about moves, which is not the same as none.
   */
  move_count: z.number().int().nonnegative().nullable(),
  /**
   * A display name people gave the session, or null. It only labels the
   * session: the ID and the photo times stay its identity (lib/session-name.ts).
   */
  name: z.string().min(1).nullable(),
});
export type Session = z.infer<typeof sessionSchema>;

export const sessionListSchema = z.strictObject({
  sessions: z.array(sessionSchema),
  sessions_without_run: z.array(z.string()),
});
export type SessionList = z.infer<typeof sessionListSchema>;

export const sessionPhotosSchema = z.strictObject({
  session_id: z.string(),
  photos: z.array(photoRefSchema).min(1),
});
export type SessionPhotos = z.infer<typeof sessionPhotosSchema>;

/** What the detector counted in each photo, before the 2-photo confirmation rule. */
export const sessionDetectedCountsSchema = z.strictObject({
  session_id: z.string(),
  photos: z
    .array(
      z.strictObject({
        photo: photoRefSchema,
        counts: z.record(z.string(), z.number().int().nonnegative()),
      }),
    )
    .min(1),
});
export type SessionDetectedCounts = z.infer<typeof sessionDetectedCountsSchema>;

export const countChangeSchema = z.strictObject({
  session_id: z.string(),
  class_name: z.string(),
  change: z.enum(["added", "removed", "present_at_first_photo"]),
  count_before: z.number().int().nonnegative(),
  count_after: z.number().int().nonnegative(),
  happened_after: photoRefSchema.nullable(),
  happened_by: photoRefSchema,
});
export type CountChange = z.infer<typeof countChangeSchema>;

export const countsStatusSchema = z.enum([
  "within_session",
  "after_session_end",
  "before_first_photo",
]);

export const countsSchema = z.strictObject({
  requested_at: isoWithOffset.nullable(),
  status: countsStatusSchema,
  as_of: photoRefSchema.nullable(),
  counts: z.record(z.string(), z.number().int().positive()),
  changes_in_progress: z.array(countChangeSchema),
  next_photo: photoRefSchema.nullable(),
});
export type Counts = z.infer<typeof countsSchema>;

export const eventsSchema = z.strictObject({
  events: z.array(countChangeSchema),
  truncated: z.boolean(),
  known_classes: z.array(z.string()),
});
export type Events = z.infer<typeof eventsSchema>;

const fraction = z.number().min(0).max(1);

export const snapshotObjectSchema = z.strictObject({
  label: z.string(),
  class_name: z.string(),
  confidence: fraction,
  box: z.strictObject({
    left: fraction,
    top: fraction,
    right: fraction,
    bottom: fraction,
  }),
  region: z.string(),
  /** The box nearest this one in the same photo, or every equally near one.
   * A side is given only when one whole box lies past the other's whole box
   * (objhist_assistant.spatial); both null means the boxes overlap. */
  nearest: z.array(
    z.strictObject({
      label: z.string(),
      horizontal: z.enum(["left", "right"]).nullable(),
      vertical: z.enum(["above", "below"]).nullable(),
    }),
  ),
});
export type SnapshotObject = z.infer<typeof snapshotObjectSchema>;

export const snapshotSchema = z.strictObject({
  status: countsStatusSchema,
  photo: photoRefSchema.nullable(),
  previous_photo: photoRefSchema.nullable(),
  next_photo: photoRefSchema.nullable(),
  photo_index: z.number().int().nonnegative().nullable(),
  session_photo_count: z.number().int().positive().nullable(),
  image: z
    .strictObject({
      width_px: z.number().int().nonnegative(),
      height_px: z.number().int().nonnegative(),
      available: z.boolean(),
    })
    .nullable(),
  objects: z.array(snapshotObjectSchema),
  confirmed: countsSchema,
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export const evidenceSchema = z.strictObject({
  tool: z.string(),
  arguments: z.unknown(),
  result: z.unknown(),
  is_error: z.boolean(),
});
export type Evidence = z.infer<typeof evidenceSchema>;

export const askOutcomeSchema = z.enum(["answered", "declined", "incomplete"]);

/**
 * The service's check of the answer: each time and count it states, and
 * whether a lookup in `evidence` returned it. `text` is model output.
 */
export const answerClaimSchema = z.strictObject({
  kind: z.enum(["time", "interval", "count"]),
  text: z.string(),
  status: z.enum(["supported", "unsupported"]),
  evidence_index: z.number().int().nonnegative().nullable(),
  field: z.string().nullable(),
});
export const answerCheckSchema = z.strictObject({
  status: z.enum(["verified", "unverified", "no_claims"]),
  claims: z.array(answerClaimSchema),
});
export type AnswerCheck = z.infer<typeof answerCheckSchema>;

export const askResponseSchema = z.strictObject({
  conversation_id: z.string().regex(/^[0-9a-f]{32}$/),
  turn: z.number().int().positive(),
  max_turns: z.number().int().positive(),
  outcome: askOutcomeSchema,
  text: z.string(),
  asked_at: isoWithOffset,
  model: z.string(),
  models: z.array(z.string()),
  fell_back: z.boolean(),
  prompt_version: z.string(),
  data: dataVersionSchema,
  history_through: photoRefSchema.nullable(),
  evidence: z.array(evidenceSchema),
  check: answerCheckSchema,
});
export type AskResponse = z.infer<typeof askResponseSchema>;

/** Questions the browser may send; the service applies the same limits. */
export const MAX_QUESTION_CHARACTERS = 2000;
export const askRequestSchema = z.strictObject({
  question: z.string().trim().min(1).max(MAX_QUESTION_CHARACTERS),
  conversation_id: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .nullable()
    .optional(),
  /** The session the page shows: the answer comes from that session alone. */
  session_id: z.string().regex(SESSION_ID_PATTERN).optional(),
});
export type AskRequest = z.infer<typeof askRequestSchema>;

export const problemTypeSchema = z.enum([
  "invalid-request",
  "not-found",
  "history-unavailable",
  "history-inconsistent",
  "assistant-unconfigured",
  "assistant-busy",
  "assistant-timeout",
  "assistant-upstream",
  "conversation-not-found",
  "conversation-full",
  "photo-unavailable",
  "video-invalid",
  "video-busy",
  "video-not-found",
  "session-names-unavailable",
  "http-error",
  // Added by this app's relay routes, never by the service:
  "service-unreachable",
  "invalid-response",
]);
export type ProblemType = z.infer<typeof problemTypeSchema>;

export const problemSchema = z.strictObject({
  type: problemTypeSchema,
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
  retry_after_seconds: z.number().int().positive().optional(),
  invalid_fields: z
    .array(z.strictObject({ location: z.string(), message: z.string() }))
    .optional(),
});
export type Problem = z.infer<typeof problemSchema>;

/** An uploaded video on its way to becoming a session (service videos.py). */
export const videoJobSchema = z.strictObject({
  job_id: z.string().regex(/^[0-9a-f]{32}$/),
  filename: z.string(),
  stage: z.enum([
    "uploading",
    "finding_frames",
    "detecting",
    "saving",
    "done",
    "failed",
  ]),
  created_at: isoWithOffset,
  finished_at: isoWithOffset.nullable().optional(),
  uploaded_bytes: z.number().int().nonnegative(),
  seconds_read: z.number().int().nonnegative().nullable().optional(),
  video_seconds: z.number().int().nonnegative().nullable().optional(),
  session_id: z.string().nullable().optional(),
  frame_count: z.number().int().nonnegative().nullable().optional(),
  started_at: isoWithOffset.nullable().optional(),
  start_time_source: z
    .enum(["apple-creationdate", "mvhd", "given"])
    .nullable()
    .optional(),
  error: z.string().nullable().optional(),
  failed_stage: z
    .enum(["uploading", "finding_frames", "detecting", "saving"])
    .nullable()
    .optional(),
  /** `start_time_missing`: send the video again with the time recording started. */
  failure_reason: z.enum(["start_time_missing"]).nullable().optional(),
  /** The session name sent with the upload. */
  name: z.string().nullable().optional(),
  /** Why that name was not saved; the session was still added. */
  name_error: z.string().nullable().optional(),
});
export type VideoJob = z.infer<typeof videoJobSchema>;

/*
 * The shapes of the assistant's tool results that the evidence list reads.
 * Results are the assistant's own JSON (packages/assistant/.../tools.py); only
 * the fields used for display are checked, and anything else falls back to a
 * plain description.
 */
export const toolPhotoSchema = z.object({
  session_id: z.string(),
  photo_at: isoWithOffset,
});
