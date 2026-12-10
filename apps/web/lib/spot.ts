import { z } from "zod";
import { formatClock, formatInterval, formatMoment } from "./format";
import { problemSchema, photoRefSchema } from "./schemas";
import { fetchFromService, query, type ServiceResult } from "./service-client";

/*
 * "How long has a cup been at this spot?" for one box of one photo: the
 * service's `GET /spot` (packages/service/src/objhist_service/routes_spot.py).
 * It needs no identities: it only checks, photo by photo, whether a box of the
 * same class is at the same place after correcting for camera movement.
 *
 * Plain module (no `server-only`): the browser loads answers through this
 * app's relay (`/api/spot`), and the relay passes the service URL from
 * lib/server-config.ts to `getSpot`, so the browser never sees it.
 */

export const spotPhotoSchema = z.strictObject({
  photo: photoRefSchema,
  photo_index: z.number().int().nonnegative(),
});
export type SpotPhoto = z.infer<typeof spotPhotoSchema>;

export const spotStopSchema = z.enum([
  "session_edge",
  "absent",
  "alignment_failed",
  "out_of_view",
]);
export type SpotStop = z.infer<typeof spotStopSchema>;

export const spotSideSchema = z.strictObject({
  stop: spotStopSchema,
  checked_through: spotPhotoSchema,
  not_detected: z.array(spotPhotoSchema),
  lost_at: spotPhotoSchema.nullable(),
});
export type SpotSide = z.infer<typeof spotSideSchema>;

export const spotSchema = z.strictObject({
  method: z.string(),
  match_distance: z.number().positive(),
  miss_tolerance_photos: z.number().int().nonnegative(),
  photo: spotPhotoSchema,
  box: z.number().int().nonnegative(),
  label: z.string(),
  class_name: z.string(),
  session_photo_count: z.number().int().positive(),
  first_seen: spotPhotoSchema,
  before_first: spotPhotoSchema.nullable(),
  last_seen: spotPhotoSchema,
  after_last: spotPhotoSchema.nullable(),
  missed: z.array(spotPhotoSchema),
  earlier: spotSideSchema,
  later: spotSideSchema,
});
export type Spot = z.infer<typeof spotSchema>;

/** The service accepts box indices up to 999 (MAX_BOX_INDEX). */
const BOX_INDEX_PATTERN = /^\d{1,3}$/;

/** A box index from the URL, or null when it is not a plain number 0-999. */
export function parseBoxIndex(value: string | null): number | null {
  return value !== null && BOX_INDEX_PATTERN.test(value) ? Number(value) : null;
}

/** Server side: the service's answer for one box. `baseUrl` is `historyApiUrl()`. */
export async function getSpot(
  baseUrl: string,
  photoId: string,
  box: number,
): Promise<ServiceResult<Spot>> {
  return fetchFromService(
    baseUrl,
    `/spot${query({ photo_id: photoId, box: String(box) })}`,
    spotSchema,
  );
}

export type SpotLoad =
  { ok: true; spot: Spot } | { ok: false; message: string };

type FetchLike = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<Response>;

/**
 * Browser side: one box's answer from `/api/spot`. An answer for a different
 * photo or box than the one asked about is an error, not something to show.
 * Abort errors are rethrown so callers can tell a cancelled load from a failed one.
 */
export async function loadSpot(
  photoId: string,
  box: number,
  signal: AbortSignal,
  fetchImpl: FetchLike = fetch,
): Promise<SpotLoad> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetchImpl(
      `/api/spot?photo=${encodeURIComponent(photoId)}&box=${box}`,
      { signal },
    );
    body = await response.json();
  } catch (error) {
    if (signal.aborted) throw error;
    return { ok: false, message: "The history service could not be reached." };
  }
  const parsed = spotSchema.safeParse(body);
  if (response.ok && parsed.success) {
    if (
      parsed.data.photo.photo.photo_id !== photoId ||
      parsed.data.box !== box
    ) {
      return {
        ok: false,
        message: "The history service answered for a different box.",
      };
    }
    return { ok: true, spot: parsed.data };
  }
  const problem = problemSchema.safeParse(body);
  return {
    ok: false,
    message: problem.success
      ? problem.data.detail
      : "The answer could not be loaded.",
  };
}

// Wording -------------------------------------------------------------------

export interface SpotText {
  /** One sentence: since when (and until when) a box of the class was here. */
  headline: string;
  /** The evidence behind each end, and any photos where it was missed. */
  details: string[];
}

function photoNumber(photo: SpotPhoto): number {
  return photo.photo_index + 1;
}

/** "photo 5", "photos 9 and 10", "photos 2, 3 and 4", in time order. */
export function photoList(photos: SpotPhoto[]): string {
  const numbers = photos.map(photoNumber).sort((a, b) => a - b);
  if (numbers.length === 1) return `photo ${numbers[0]}`;
  const head = numbers.slice(0, -1).join(", ");
  return `photos ${head} and ${numbers[numbers.length - 1]}`;
}

function withArticle(className: string): string {
  return `${/^[aeiou]/i.test(className) ? "An" : "A"} ${className}`;
}

function earlierStart(spot: Spot, ended: boolean): string {
  const word = ended ? "from" : "since";
  const first = spot.first_seen.photo.captured_at;
  const { earlier, before_first: before } = spot;
  if (earlier.stop === "absent" && before !== null) {
    return `${word} ${formatInterval(before.photo.captured_at, first)}`;
  }
  if (earlier.stop === "session_edge" && earlier.not_detected.length === 0) {
    return `${word} the session’s first photo at ${formatMoment(first, true)}`;
  }
  return `${word} ${formatMoment(first, true)} or earlier`;
}

function cannotFollow(side: SpotSide, direction: "before" | "after"): string {
  const checked = side.checked_through;
  const when = `${direction} ${formatClock(checked.photo.captured_at, true)} (photo ${photoNumber(checked)})`;
  if (side.stop === "out_of_view" && side.lost_at !== null) {
    return `This spot was outside photo ${photoNumber(side.lost_at)}, so it could not be followed ${when}.`;
  }
  return `The photos could not be lined up to follow this spot ${when}: the camera moved too much, or too few objects matched.`;
}

function earlierDetail(spot: Spot): string {
  const { earlier, class_name: name } = spot;
  const of = `of ${spot.session_photo_count}`;
  const first = `First seen here in photo ${photoNumber(spot.first_seen)} ${of}`;
  const missing =
    earlier.not_detected.length > 0
      ? `no ${name} was detected at this spot in ${photoList(earlier.not_detected)}`
      : null;
  switch (earlier.stop) {
    case "absent":
      return `${first}; ${missing ?? "it was not detected here before that"}.`;
    case "session_edge":
      return missing === null
        ? `Here from the session’s first photo (photo 1 ${of}), so it was placed before that; the time is unknown.`
        : `${first}; ${missing}, at the start of the session. One missed photo alone does not show the spot was empty, so it may have been placed earlier.`;
    default:
      return `${first}${missing === null ? "" : `; ${missing}`}. ${cannotFollow(earlier, "before")} The history can’t tell when it was placed.`;
  }
}

function laterDetail(spot: Spot): string {
  const { later, class_name: name } = spot;
  const of = `of ${spot.session_photo_count}`;
  const last = `Last seen here in photo ${photoNumber(spot.last_seen)} ${of}`;
  const missing =
    later.not_detected.length > 0
      ? `no ${name} was detected at this spot in ${photoList(later.not_detected)}`
      : null;
  switch (later.stop) {
    case "absent":
      return `${last}; ${missing ?? "it was not detected here after that"}.`;
    case "session_edge":
      return missing === null
        ? `Still here in the session’s last photo (photo ${spot.session_photo_count} ${of}, ${formatClock(spot.last_seen.photo.captured_at, true)}).`
        : `${last}; ${missing}, at the end of the session. That alone does not show it was taken away.`;
    default:
      return `${last}${missing === null ? "" : `; ${missing}`}. ${cannotFollow(later, "after")} The history can’t tell how long it stayed.`;
  }
}

function missedDetail(spot: Spot): string | null {
  if (spot.missed.length === 0) return null;
  const rule =
    spot.miss_tolerance_photos === 1
      ? "a single missed photo between two sightings"
      : `up to ${spot.miss_tolerance_photos} missed photos in a row between two sightings`;
  return `The detector missed it in ${photoList(spot.missed)}; ${rule} still counts as here.`;
}

/**
 * The answer in words. Each end is an interval between two photos, or says
 * why the history cannot tell; "not detected" is never worded as "removed".
 */
export function describeSpot(spot: Spot): SpotText {
  const ended = spot.later.stop === "absent" && spot.after_last !== null;
  const start = earlierStart(spot, ended);
  const end =
    ended && spot.after_last !== null
      ? ` until ${formatInterval(spot.last_seen.photo.captured_at, spot.after_last.photo.captured_at)}`
      : "";
  const verb = ended ? "was" : "has been";
  const missed = missedDetail(spot);
  return {
    headline: `${withArticle(spot.class_name)} ${verb} at this spot ${start}${end}.`,
    details: [
      earlierDetail(spot),
      laterDetail(spot),
      ...(missed === null ? [] : [missed]),
    ],
  };
}
