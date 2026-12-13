import { countOf, regionLabel } from "./format";
import {
  problemSchema,
  snapshotSchema,
  type Snapshot,
  type SnapshotObject,
} from "./schemas";

/*
 * Helpers for comparing two photos (such as the two that bound one change):
 * loading each photo's snapshot through this app's relay, and describing the
 * boxes in words (the text alternative to the drawn boxes).
 */

export type SnapshotLoad =
  { ok: true; snapshot: Snapshot } | { ok: false; message: string };

type FetchLike = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<Response>;

/**
 * One photo's snapshot from `/api/snapshot`. A response for a different photo
 * than the one asked for is an error, not something to show. Abort errors are
 * rethrown so callers can tell a cancelled load from a failed one.
 */
export async function loadSnapshot(
  photoId: string,
  signal: AbortSignal,
  fetchImpl: FetchLike = fetch,
): Promise<SnapshotLoad> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetchImpl(
      `/api/snapshot?photo=${encodeURIComponent(photoId)}`,
      { signal },
    );
    body = await response.json();
  } catch (error) {
    if (signal.aborted) throw error;
    return { ok: false, message: "The history service could not be reached." };
  }
  const parsed = snapshotSchema.safeParse(body);
  if (response.ok && parsed.success) {
    if (parsed.data.photo?.photo_id !== photoId) {
      return {
        ok: false,
        message: "The history service answered for a different photo.",
      };
    }
    return { ok: true, snapshot: parsed.data };
  }
  const problem = problemSchema.safeParse(body);
  return {
    ok: false,
    message: problem.success
      ? problem.data.detail
      : "The photo could not be loaded.",
  };
}

export interface ClassBox {
  /** Position in the snapshot's object list; the drawn badge shows this plus one. */
  index: number;
  object: SnapshotObject;
}

/** The boxes of one class in a snapshot, in the service's order. */
export function boxesOfClass(
  objects: SnapshotObject[],
  className: string,
): ClassBox[] {
  return objects
    .map((object, index) => ({ index, object }))
    .filter(({ object }) => object.class_name === className);
}

/** "Detector saw 2 cups", or "Detector saw no cups". */
export function detectorSawText(count: number, className: string): string {
  return count === 0
    ? `Detector saw no ${countOf(0, className).replace(/^0 /, "")}`
    : `Detector saw ${countOf(count, className)}`;
}

/**
 * Every class's boxes in one line, in class order: "Detector saw 2 cups,
 * 1 fork", or "Detector saw nothing" when the photo has no boxes.
 */
export function detectorSawAllText(objects: SnapshotObject[]): string {
  const perClass = new Map<string, number>();
  for (const { class_name: name } of objects)
    perClass.set(name, (perClass.get(name) ?? 0) + 1);
  if (perClass.size === 0) return "Detector saw nothing";
  const parts = [...perClass.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, count]) => countOf(count, name));
  return `Detector saw ${parts.join(", ")}`;
}

/** "cup 1, middle left, 86%". */
export function describeBox(object: SnapshotObject): string {
  return `${object.label}, ${regionLabel(object.region)}, ${Math.round(object.confidence * 100)}%`;
}

/** CSS aspect-ratio for a snapshot's photo; 4:3 when the size is unknown. */
export function photoAspect(image: Snapshot["image"]): string {
  return image && image.width_px > 0 && image.height_px > 0
    ? `${image.width_px} / ${image.height_px}`
    : "4 / 3";
}
