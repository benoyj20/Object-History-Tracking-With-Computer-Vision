import { z } from "zod";
import { fetchFromService, query, type ServiceResult } from "./service-client";
import { photoRefSchema, snapshotObjectSchema } from "./schemas";

/*
 * Every photo's detector boxes in one session, from
 * `GET /sessions/{id}/boxes?aligned=true|false`
 * (packages/service/src/objhist_service/routes_boxes.py). Plain module, no
 * `server-only`, so tests and client components can import the schema; the
 * fetch takes the service's base URL, which only the server knows
 * (lib/server-config.ts), so it can only be called from server code.
 */

/**
 * A box in the first photo's frame, as fractions of its width and height.
 * Deliberately not limited to 0–1: a box can lie (partly) outside the first
 * photo's view after correcting for the camera moving.
 */
export const referenceBoxSchema = z.strictObject({
  left: z.number(),
  top: z.number(),
  right: z.number(),
  bottom: z.number(),
});
export type ReferenceBox = z.infer<typeof referenceBoxSchema>;

export const photoBoxesSchema = z.strictObject({
  photo: photoRefSchema,
  photo_index: z.number().int().nonnegative(),
  width_px: z.number().int().nonnegative(),
  height_px: z.number().int().nonnegative(),
  objects: z.array(snapshotObjectSchema),
  /** Null when alignment was not requested. */
  aligned: z.boolean().nullable(),
  alignment_inliers: z.number().int().nonnegative().nullable(),
  /** Parallel to `objects`; null when the photo was not aligned. */
  reference_boxes: z.array(referenceBoxSchema).nullable(),
});
export type PhotoBoxes = z.infer<typeof photoBoxesSchema>;

export const sessionBoxesSchema = z.strictObject({
  session_id: z.string(),
  aligned: z.boolean(),
  reference_photo: photoRefSchema,
  alignment: z
    .strictObject({
      inlier_distance: z.number().positive(),
      min_inliers: z.number().int().positive(),
      max_zoom: z.number().positive(),
      /** Null when any rotation is accepted. */
      max_rotation_degrees: z.number().positive().max(180).nullable(),
      /** Null when the fitted movement is always used, even for a still camera. */
      still_camera_distance: z.number().positive().nullable(),
    })
    .nullable(),
  photos: z.array(photoBoxesSchema).min(1),
});
export type SessionBoxes = z.infer<typeof sessionBoxesSchema>;

/** Server-side: the boxes of every photo in `session`, validated. */
export async function getSessionBoxes(
  baseUrl: string,
  session: string,
  aligned: boolean,
): Promise<ServiceResult<SessionBoxes>> {
  return fetchFromService(
    baseUrl,
    `/sessions/${encodeURIComponent(session)}/boxes${query({ aligned: String(aligned) })}`,
    sessionBoxesSchema,
  );
}

/** The browser-facing relay URL (app/api/session-boxes/route.ts). */
export function sessionBoxesUrl(session: string, aligned: boolean): string {
  return `/api/session-boxes${query({ session, aligned: String(aligned) })}`;
}
