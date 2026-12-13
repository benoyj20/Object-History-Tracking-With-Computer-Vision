import { COUNTER_RENDER, RENDERED_OBJECTS } from "./counter-render";
import { formatClock, formatDay, secondsForAll } from "./format";
import { DEMO_CHANGES, DEMO_PHOTOS, type DemoChange } from "./landing-demo";
import type { StoryPhoto } from "./landing-story";
import { photoUrl } from "./params";
import type {
  CountChange,
  Events,
  Health,
  PhotoRef,
  Session,
  SessionList,
  Snapshot,
  SnapshotObject,
} from "./schemas";
import type { ServiceResult } from "./service-client";
import type { SessionBoxes } from "./session-boxes";
import { buildLanes } from "./timeline";

/*
 * The data behind the landing page's "Lock on" counter, in one shape for both
 * sources: the Blender render of the synthetic demo morning, or the newest
 * session the history service reports (its real photo, the detector's boxes and
 * the confirmed changes), read when the page is served. Everything live comes
 * from validated service answers; when any of them is missing the page falls
 * back to the demo and says why. Plain functions so tests can check the
 * selection and fallback without a service.
 */

/** A rectangle as fractions of the image's width and height. */
export interface FractionBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ExplorerObject {
  /** Unique within one photo; a class can have several boxes. */
  key: string;
  className: string;
  box: FractionBox;
  /** SVG path in image pixels traced around the object; null draws its box. */
  outline: string | null;
  /**
   * The region to zoom onto, with the image's own aspect ratio (so `w` and `h`
   * are equal fractions), and a sharper render of it, if there is one.
   */
  closeup: FractionBox & { src: string | null };
}

export type ExplorerSource =
  | {
      kind: "demo";
      /** Why the service's latest session is not shown; null when the demo was asked for. */
      unavailable: string | null;
    }
  | {
      kind: "live";
      /** The history's own description (health.history.data.description). */
      description: string;
      sessionId: string;
      /** "Dec 1, 6:30 pm": the session's first photo, as /app titles it. */
      sessionTitle: string;
      /** The staged photo's ID, for the link into the console. */
      photoId: string;
    };

export interface ExplorerData {
  source: ExplorerSource;
  photos: StoryPhoto[];
  changes: DemoChange[];
  /** Index into `photos` of the photo on the print. */
  stagedIndex: number;
  /** Why that photo: the render's own, the latest change's, or the last one. */
  stagedBecause: "render" | "latest-change" | "last-photo";
  print: {
    src: string;
    /** The image's size in pixels; outlines and the SVG viewBox use it. */
    widthPx: number;
    heightPx: number;
    /** Line art aligned with `src`, swept by the scan, or null. */
    wireframe: string | null;
    /** A full-size copy shown while zoomed in, or null (the demo has close-ups). */
    zoomSrc: string | null;
  };
  /** The staged photo's objects, in the order their class buttons appear. */
  objects: ExplorerObject[];
  /** The class selected on load, or null when the photo has no objects. */
  defaultSelection: string | null;
}

/** The demo morning on the Blender render, optionally saying why it stands in. */
export function demoExplorerData(unavailable: string | null): ExplorerData {
  return {
    source: { kind: "demo", unavailable },
    photos: DEMO_PHOTOS,
    changes: DEMO_CHANGES,
    stagedIndex: COUNTER_RENDER.photoIndex,
    stagedBecause: "render",
    print: {
      src: COUNTER_RENDER.src,
      widthPx: COUNTER_RENDER.width,
      heightPx: COUNTER_RENDER.height,
      wireframe: COUNTER_RENDER.wireframe,
      zoomSrc: null,
    },
    objects: RENDERED_OBJECTS.map((object) => ({
      key: object.className,
      className: object.className,
      box: object.box,
      outline: object.outline,
      closeup: object.closeup,
    })),
    defaultSelection: "spoon",
  };
}

export const DEMO_EXPLORER: ExplorerData = demoExplorerData(null);

/** The service's box edges as a rectangle, or null if its edges are reversed. */
export function boxFraction(box: SnapshotObject["box"]): FractionBox | null {
  if (box.right < box.left || box.bottom < box.top) return null;
  return {
    x: box.left,
    y: box.top,
    w: box.right - box.left,
    h: box.bottom - box.top,
  };
}

/** Margin kept around an object when zooming onto it, as a share of its longer side. */
export const CLOSEUP_MARGIN_SHARE = 0.35;
/**
 * The smallest close-up, as a share of the image (so at most about 3.3x): a
 * 1280 px photo blurs past that even with the full-size copy loaded.
 */
export const CLOSEUP_MIN_SHARE = 0.3;

/** A crop with the image's aspect ratio around `box`, kept inside the image. */
export function closeupCrop(box: FractionBox): FractionBox {
  const side = Math.min(
    1,
    Math.max(
      CLOSEUP_MIN_SHARE,
      Math.max(box.w, box.h) * (1 + 2 * CLOSEUP_MARGIN_SHARE),
    ),
  );
  const clampStart = (start: number) => Math.min(1 - side, Math.max(0, start));
  return {
    x: clampStart(box.x + box.w / 2 - side / 2),
    y: clampStart(box.y + box.h / 2 - side / 2),
    w: side,
    h: side,
  };
}

/**
 * The photo to stage: the one that confirmed the session's latest change (so
 * the scan locks onto something that just happened, and the photo shows its
 * result), or the last photo when the session has no changes.
 */
export function stagedPhoto(
  changes: DemoChange[],
  photoCount: number,
): { index: number; because: "latest-change" | "last-photo" } {
  const latest = Math.max(-1, ...changes.map((c) => c.toIndex));
  return latest >= 0
    ? { index: latest, because: "latest-change" }
    : { index: photoCount - 1, because: "last-photo" };
}

/**
 * The session's changes after its first photo, mapped as /app maps them
 * (lib/timeline.ts): `fromIndex` is the last photo with the old count, `toIndex`
 * the first with the new one. Null when a change names a photo the session does
 * not list, since leaving it out would make every later count wrong.
 */
export function storyChanges(
  photos: PhotoRef[],
  events: CountChange[],
): DemoChange[] | null {
  const changes: DemoChange[] = [];
  const lanes = buildLanes(photos, events);
  for (const lane of lanes) {
    for (const { change, afterIndex, byIndex } of lane.changes) {
      if (change.change === "present_at_first_photo") continue;
      if (afterIndex === null) return null;
      changes.push({
        className: change.class_name,
        change: change.change,
        before: change.count_before,
        after: change.count_after,
        fromIndex: afterIndex,
        toIndex: byIndex,
      });
    }
  }
  const mapped = lanes.reduce((n, lane) => n + lane.changes.length, 0);
  if (mapped !== events.length) return null;
  return changes.sort(
    (a, b) => a.toIndex - b.toIndex || a.className.localeCompare(b.className),
  );
}

/** "Dec 1, 6:30 pm", the session title /app uses. */
export function sessionTitle(iso: string): string {
  return `${formatDay(iso)}, ${formatClock(iso)}`;
}

export type LockOnResult =
  { kind: "live"; data: ExplorerData } | { kind: "fallback"; reason: string };

function fallback(reason: string): { kind: "fallback"; reason: string } {
  return { kind: "fallback", reason };
}

function unreachableOrOdd<T>(result: ServiceResult<T>): string {
  return result.kind === "unreachable"
    ? "the history service is not reachable"
    : "the history service sent an unexpected reply";
}

/** The newest session by the service's own order (as /app picks it), or why there is none. */
export function pickLatestSession(
  health: ServiceResult<Health>,
  sessions: ServiceResult<SessionList>,
):
  | { kind: "session"; session: Session; description: string }
  | { kind: "fallback"; reason: string } {
  if (health.kind !== "ok") return fallback(unreachableOrOdd(health));
  const history = health.data.history;
  if (!history.available) {
    return fallback("the history service has no history loaded");
  }
  if (sessions.kind !== "ok") return fallback(unreachableOrOdd(sessions));
  const session = sessions.data.sessions.at(-1);
  if (!session) return fallback("the history has no sessions yet");
  return {
    kind: "session",
    session,
    description:
      history.data?.description ?? "a history the service did not describe",
  };
}

/** The live explorer for `session` from its boxes and events, or why it cannot be built. */
export function liveExplorer(
  picked: { session: Session; description: string },
  boxes: ServiceResult<SessionBoxes>,
  events: ServiceResult<Events>,
): LockOnResult {
  const sessionId = picked.session.session_id;
  if (boxes.kind !== "ok") return fallback(unreachableOrOdd(boxes));
  if (events.kind !== "ok") return fallback(unreachableOrOdd(events));
  if (
    boxes.data.session_id !== sessionId ||
    events.data.events.some((e) => e.session_id !== sessionId)
  ) {
    return fallback("the history service answered for another session");
  }
  // A truncated list would leave counts wrong from the first missing change on.
  if (events.data.truncated) {
    return fallback(
      "the latest session has more changes than one answer holds",
    );
  }
  const photoBoxes = boxes.data.photos;
  if (photoBoxes.some((p, i) => p.photo_index !== i)) {
    return fallback("the history service sent the photos out of order");
  }
  const refs = photoBoxes.map((p) => p.photo);
  const changes = storyChanges(refs, events.data.events);
  if (!changes) {
    return fallback(
      "the latest session's changes name photos it does not list",
    );
  }
  const lanes = buildLanes(refs, events.data.events);

  const photos: StoryPhoto[] = [];
  const seconds = secondsForAll(
    photoBoxes.map((entry) => entry.photo.captured_at),
  );
  for (const [index, entry] of photoBoxes.entries()) {
    const src = photoUrl(entry.photo.photo_id);
    if (!src)
      return fallback("the history service sent a photo it cannot show");
    const photoBoxList: StoryPhoto["boxes"] = [];
    for (const object of entry.objects) {
      const box = boxFraction(object.box);
      if (!box)
        return fallback("the history service sent a box with reversed edges");
      photoBoxList.push({ className: object.class_name, ...box });
    }
    photos.push({
      src,
      // Video frames can be seconds apart, so keep the seconds, on every
      // photo when any has them.
      time: formatClock(entry.photo.captured_at, seconds),
      iso: entry.photo.captured_at,
      boxes: photoBoxList,
      confirmed: Object.fromEntries(
        lanes
          .filter((lane) => (lane.counts[index] ?? 0) > 0)
          .map((lane) => [lane.className, lane.counts[index] ?? 0]),
      ),
    });
  }

  const staged = stagedPhoto(changes, photos.length);
  const stagedEntry = photoBoxes[staged.index];
  const zoomSrc = stagedEntry
    ? photoUrl(stagedEntry.photo.photo_id, "full")
    : null;
  const stagedPhotoData = photos[staged.index];
  if (
    !stagedEntry ||
    !stagedPhotoData ||
    !zoomSrc ||
    stagedEntry.width_px <= 0 ||
    stagedEntry.height_px <= 0
  ) {
    return fallback("the latest session's photo has no known size");
  }

  const objects: ExplorerObject[] = stagedPhotoData.boxes
    .map(({ className, ...box }, k) => ({
      key: `${className}-${k}`,
      className,
      box,
      outline: null,
      closeup: { ...closeupCrop(box), src: null },
    }))
    .sort(
      (a, b) => a.className.localeCompare(b.className) || a.box.x - b.box.x,
    );

  const locked = changes.filter((c) => c.toIndex <= staged.index).at(-1);
  const defaultSelection =
    (locked && objects.some((o) => o.className === locked.className)
      ? locked.className
      : null) ??
    objects[0]?.className ??
    Object.keys(stagedPhotoData.confirmed ?? {})[0] ??
    null;

  return {
    kind: "live",
    data: {
      source: {
        kind: "live",
        description: picked.description,
        sessionId,
        sessionTitle: sessionTitle(picked.session.first_photo.captured_at),
        photoId: stagedEntry.photo.photo_id,
      },
      photos,
      changes,
      stagedIndex: staged.index,
      stagedBecause: staged.because,
      print: {
        src: stagedPhotoData.src,
        widthPx: stagedEntry.width_px,
        heightPx: stagedEntry.height_px,
        wireframe: null,
        zoomSrc,
      },
      objects,
      defaultSelection,
    },
  };
}

/** Keeps the live explorer only if the service still has the staged photo's file. */
export function confirmPhoto(
  built: LockOnResult,
  snapshot: ServiceResult<Snapshot>,
): LockOnResult {
  if (built.kind !== "live" || built.data.source.kind !== "live") return built;
  if (snapshot.kind !== "ok") return fallback(unreachableOrOdd(snapshot));
  const photo = snapshot.data.photo;
  if (photo?.photo_id !== built.data.source.photoId) {
    return fallback("the history service answered for another photo");
  }
  if (!snapshot.data.image?.available) {
    return fallback("the latest session's photo file is missing");
  }
  return built;
}

/** What the explorer shows for a result: the live session, or the demo saying why. */
export function explorerData(result: LockOnResult): ExplorerData {
  return result.kind === "live" ? result.data : demoExplorerData(result.reason);
}

/**
 * Resolves to `work`, or to `onTimeout()` if it takes longer than `ms`. The
 * service client bounds each request on its own (READ_TIMEOUT_MS); this bounds
 * the several requests behind Lock on together. Rejections pass through.
 */
export async function withDeadline<T>(
  work: Promise<T>,
  ms: number,
  onTimeout: () => T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(onTimeout()), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
