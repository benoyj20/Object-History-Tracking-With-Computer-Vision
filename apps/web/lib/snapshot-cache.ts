import { snapshotSchema, type SnapshotObject } from "./schemas";

/*
 * Other photos' detections for the 3D view's history layers (where a
 * taken-away object was last seen, and the session replay), fetched one photo
 * at a time through this app's relay (/api/snapshot) and kept for the session,
 * so stepping from photo to photo does not fetch them again.
 *
 * A photo that could not be loaded answers null and is not kept, so a later
 * visit tries again. A load belongs to its caller's AbortSignal: leaving the 3D
 * view or the photo cancels it. When a caller shares another's pending load and
 * that one is cancelled, it starts its own.
 */

export type FetchLike = (
  input: string,
  init: { signal: AbortSignal },
) => Promise<Pick<Response, "ok" | "json">>;

export class SnapshotCache {
  private readonly done = new Map<string, SnapshotObject[]>();
  private readonly pending = new Map<
    string,
    Promise<SnapshotObject[] | null>
  >();

  constructor(private readonly fetcher: FetchLike) {}

  /** A photo already on screen: no need to fetch it. */
  seed(photoId: string, objects: SnapshotObject[]): void {
    this.done.set(photoId, objects);
  }

  has(photoId: string): boolean {
    return this.done.has(photoId);
  }

  /** The photo's detections, or null when they could not be loaded. Rejects only when `signal` is aborted. */
  async load(
    photoId: string,
    signal: AbortSignal,
  ): Promise<SnapshotObject[] | null> {
    signal.throwIfAborted();
    const hit = this.done.get(photoId);
    if (hit) return hit;
    let pending = this.pending.get(photoId);
    if (!pending) {
      pending = this.fetchOne(photoId, signal);
      this.pending.set(photoId, pending);
      const forget = () => {
        if (this.pending.get(photoId) === pending) this.pending.delete(photoId);
      };
      pending.then(forget, forget);
    }
    try {
      return await pending;
    } catch (error) {
      // Someone else's load was cancelled; this caller still wants it.
      if (signal.aborted) throw error;
      return this.load(photoId, signal);
    }
  }

  private async fetchOne(
    photoId: string,
    signal: AbortSignal,
  ): Promise<SnapshotObject[] | null> {
    try {
      const response = await this.fetcher(
        `/api/snapshot?photo=${encodeURIComponent(photoId)}`,
        { signal },
      );
      const parsed = snapshotSchema.safeParse(await response.json());
      if (!response.ok || !parsed.success) return null;
      this.done.set(photoId, parsed.data.objects);
      return parsed.data.objects;
    } catch (error) {
      if (signal.aborted) throw error;
      return null;
    }
  }
}

let current: { sessionId: string; cache: SnapshotCache } | null = null;

/** The cache for one session; asking for another session starts afresh. */
export function sessionSnapshotCache(sessionId: string): SnapshotCache {
  if (current?.sessionId !== sessionId) {
    current = {
      sessionId,
      cache: new SnapshotCache((input, init) => fetch(input, init)),
    };
  }
  return current.cache;
}
