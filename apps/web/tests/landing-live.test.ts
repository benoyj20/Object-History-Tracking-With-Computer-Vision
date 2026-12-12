import assert from "node:assert/strict";
import test from "node:test";
import { objectHistory } from "../lib/counter-history";
import {
  boxFraction,
  CLOSEUP_MIN_SHARE,
  closeupCrop,
  confirmPhoto,
  DEMO_EXPLORER,
  explorerData,
  liveExplorer,
  pickLatestSession,
  stagedPhoto,
  storyChanges,
  withDeadline,
  type LockOnResult,
} from "../lib/landing-live";
import { countsAt } from "../lib/landing-story";
import type {
  CountChange,
  Events,
  Health,
  PhotoRef,
  Session,
  SessionList,
  Snapshot,
} from "../lib/schemas";
import type { ServiceResult } from "../lib/service-client";
import type { SessionBoxes } from "../lib/session-boxes";

/*
 * Synthetic fixtures only: a made-up three-photo session ("test-session"),
 * never a real capture.
 */

/** lib/format.ts joins times with no-break spaces; compare the words (\s matches them). */
function plain(text: string): string {
  return text.replace(/\s/g, " ");
}

const SESSION = "test-session";

function ref(n: number, iso: string): PhotoRef {
  return {
    photo_id: `${SESSION}/00000${n}.jpg`,
    session_id: SESSION,
    captured_at: iso,
  };
}

const PHOTOS = [
  ref(1, "2026-12-01T18:30:00-05:00"),
  ref(2, "2026-12-01T18:30:05-05:00"),
  ref(3, "2026-12-01T18:30:10-05:00"),
];

const SESSION_SUMMARY: Session = {
  session_id: SESSION,
  photo_count: 3,
  first_photo: PHOTOS[0],
  last_photo: PHOTOS[2],
  change_count: 1,
  move_count: null,
  name: null,
};

function ok<T>(data: T): ServiceResult<T> {
  return { kind: "ok", data };
}

const UNREACHABLE = {
  kind: "unreachable",
  message: "The history service is not running or cannot be reached.",
} as const;

function health(available: boolean, description: string | null): Health {
  return {
    status: available ? "ok" : "degraded",
    history: {
      available,
      reason: available ? null : "missing_file",
      detail: available ? null : "no history file",
      loaded_at: null,
      session_count: available ? 1 : 0,
      photo_count: available ? 3 : 0,
      data:
        description === null
          ? null
          : {
              preset: "test",
              description,
              detector_version: "test-detector",
              tracker_version: "test-tracker",
              tracker_run_ids: [1],
            },
      sessions_without_run: [],
    },
    assistant: { configured: false, model: null, detail: null },
  };
}

function sessions(list: Session[]): SessionList {
  return { sessions: list, sessions_without_run: [] };
}

function object(
  className: string,
  box: { left: number; top: number; right: number; bottom: number },
) {
  return {
    label: `${className} 1`,
    class_name: className,
    confidence: 0.9,
    box,
    region: "middle centre",
    nearest: [],
  };
}

const CUP = object("cup", { left: 0.1, top: 0.2, right: 0.2, bottom: 0.4 });
const PLATE = object("plate", {
  left: 0.4,
  top: 0.4,
  right: 0.8,
  bottom: 0.8,
});

function boxes(objectsPerPhoto: ReturnType<typeof object>[][]): SessionBoxes {
  return {
    session_id: SESSION,
    aligned: false,
    reference_photo: PHOTOS[0],
    alignment: null,
    photos: PHOTOS.map((photo, i) => ({
      photo,
      photo_index: i,
      width_px: 1920,
      height_px: 1080,
      objects: objectsPerPhoto[i] ?? [],
      aligned: null,
      alignment_inliers: null,
      reference_boxes: null,
    })),
  };
}

function change(
  className: string,
  kind: CountChange["change"],
  before: number,
  after: number,
  afterPhoto: PhotoRef | null,
  byPhoto: PhotoRef,
): CountChange {
  return {
    session_id: SESSION,
    class_name: className,
    change: kind,
    count_before: before,
    count_after: after,
    happened_after: afterPhoto,
    happened_by: byPhoto,
  };
}

// The plate is there from the start; a cup is put down between photos 1 and 2.
const EVENTS: Events = {
  events: [
    change("plate", "present_at_first_photo", 0, 1, null, PHOTOS[0]),
    change("cup", "added", 0, 1, PHOTOS[0], PHOTOS[1]),
  ],
  truncated: false,
  known_classes: ["cup", "plate"],
};

const BOXES = boxes([[PLATE], [PLATE, CUP], [PLATE, CUP]]);
const PICKED = {
  session: SESSION_SUMMARY,
  description: "Synthetic test history",
};

function snapshot(photo: PhotoRef, available: boolean): Snapshot {
  return {
    status: "within_session",
    photo,
    previous_photo: null,
    next_photo: null,
    photo_index: 1,
    session_photo_count: 3,
    image: { width_px: 1920, height_px: 1080, available },
    objects: [],
    confirmed: {
      requested_at: null,
      status: "within_session",
      as_of: photo,
      counts: {},
      changes_in_progress: [],
      next_photo: null,
    },
  };
}

function live(result: LockOnResult) {
  assert.equal(result.kind, "live", JSON.stringify(result));
  if (result.kind !== "live") throw new Error("not live");
  return result.data;
}

test("service boxes become fractions; reversed edges are refused", () => {
  assert.deepEqual(
    boxFraction({ left: 0.25, top: 0.5, right: 0.75, bottom: 0.625 }),
    { x: 0.25, y: 0.5, w: 0.5, h: 0.125 },
  );
  assert.equal(
    boxFraction({ left: 0.5, top: 0.1, right: 0.4, bottom: 0.2 }),
    null,
  );
});

test("close-ups keep the image's aspect, a margin, and stay inside it", () => {
  const small = closeupCrop({ x: 0.5, y: 0.5, w: 0.02, h: 0.02 });
  assert.equal(small.w, CLOSEUP_MIN_SHARE);
  assert.equal(small.h, small.w);
  const edge = closeupCrop({ x: 0.9, y: 0.0, w: 0.1, h: 0.3 });
  assert.ok(edge.w >= 0.3 * 1.7 - 1e-9);
  assert.ok(edge.x + edge.w <= 1 && edge.y >= 0);
  const huge = closeupCrop({ x: 0, y: 0, w: 0.9, h: 1 });
  assert.deepEqual(huge, { x: 0, y: 0, w: 1, h: 1 });
});

test("the staged photo confirms the latest change, else it is the last photo", () => {
  assert.deepEqual(stagedPhoto([], 5), { index: 4, because: "last-photo" });
  const changes = storyChanges(PHOTOS, EVENTS.events);
  assert.deepEqual(stagedPhoto(changes ?? [], 3), {
    index: 1,
    because: "latest-change",
  });
});

test("changes map as /app maps them: last photo with the old count, first with the new", () => {
  assert.deepEqual(storyChanges(PHOTOS, EVENTS.events), [
    {
      className: "cup",
      change: "added",
      before: 0,
      after: 1,
      fromIndex: 0,
      toIndex: 1,
    },
  ]);
  const stray = ref(9, "2026-12-01T19:00:00-05:00");
  assert.equal(
    storyChanges(PHOTOS, [change("cup", "added", 0, 1, PHOTOS[0], stray)]),
    null,
  );
});

test("the newest session is the service's last, labelled with the history's description", () => {
  const older = { ...SESSION_SUMMARY, session_id: "older" };
  const picked = pickLatestSession(
    ok(health(true, "Synthetic test history")),
    ok(sessions([older, SESSION_SUMMARY])),
  );
  assert.equal(picked.kind, "session");
  if (picked.kind !== "session") return;
  assert.equal(picked.session.session_id, SESSION);
  assert.equal(picked.description, "Synthetic test history");
});

test("every way the service can fail falls back to the demo with a reason", () => {
  const cases: [ReturnType<typeof pickLatestSession>, string][] = [
    [
      pickLatestSession(UNREACHABLE, UNREACHABLE),
      "the history service is not reachable",
    ],
    [
      pickLatestSession({ kind: "invalid", message: "bad" }, UNREACHABLE),
      "the history service sent an unexpected reply",
    ],
    [
      pickLatestSession(ok(health(false, null)), UNREACHABLE),
      "the history service has no history loaded",
    ],
    [
      pickLatestSession(ok(health(true, "x")), ok(sessions([]))),
      "the history has no sessions yet",
    ],
  ];
  for (const [result, reason] of cases) {
    assert.deepEqual(result, { kind: "fallback", reason });
    const data = explorerData(result);
    assert.deepEqual(data.source, { kind: "demo", unavailable: reason });
    assert.equal(data.photos, DEMO_EXPLORER.photos);
  }
  assert.deepEqual(liveExplorer(PICKED, UNREACHABLE, ok(EVENTS)), {
    kind: "fallback",
    reason: "the history service is not reachable",
  });
  assert.equal(
    liveExplorer(PICKED, ok(BOXES), ok({ ...EVENTS, truncated: true })).kind,
    "fallback",
  );
});

test("a live session stages the photo of its latest change, with relay URLs and confirmed counts", () => {
  const data = live(liveExplorer(PICKED, ok(BOXES), ok(EVENTS)));
  assert.equal(data.source.kind, "live");
  if (data.source.kind !== "live") return;
  assert.equal(data.source.description, "Synthetic test history");
  assert.equal(data.source.sessionId, SESSION);
  assert.equal(plain(data.source.sessionTitle), "Dec 1, 6:30 pm");
  assert.equal(data.source.photoId, `${SESSION}/000002.jpg`);
  assert.equal(data.stagedIndex, 1);
  assert.equal(data.stagedBecause, "latest-change");
  assert.equal(data.print.src, `/api/photos/${SESSION}/000002.jpg?size=1280`);
  assert.equal(
    data.print.zoomSrc,
    `/api/photos/${SESSION}/000002.jpg?size=full`,
  );
  assert.deepEqual([data.print.widthPx, data.print.heightPx], [1920, 1080]);
  // Seconds are kept: video frames are seconds apart.
  assert.deepEqual(
    data.photos.map((p) => plain(p.time)),
    // Seconds on every photo when any has them, so 6:30:00 never reads as
    // rounded beside 6:30:05.
    ["6:30:00 pm", "6:30:05 pm", "6:30:10 pm"],
  );
  assert.deepEqual(
    data.objects.map((o) => [o.key, o.outline]),
    [
      ["cup-1", null],
      ["plate-0", null],
    ],
  );
  assert.equal(data.defaultSelection, "cup");
  const counts = countsAt(data.photos, data.changes, 2);
  assert.deepEqual(Object.fromEntries(counts), { plate: 1, cup: 1 });
  const cup = objectHistory("cup", data.photos, data.changes, 1);
  assert.deepEqual(
    cup.entries.filter((e) => e.mark === "between").map((e) => plain(e.time)),
    ["6:30:00–6:30:05 pm"],
  );
});

test("the starting count is the service's, not the first photo's boxes", () => {
  // The detector missed the plate in the first photo; the service still confirmed it.
  const data = live(
    liveExplorer(
      PICKED,
      ok(boxes([[], [PLATE, CUP], [PLATE, CUP]])),
      ok(EVENTS),
    ),
  );
  assert.equal(countsAt(data.photos, data.changes, 0).get("plate"), 1);
  const plate = objectHistory("plate", data.photos, data.changes, 1);
  assert.equal(plate.slips, 1);
});

test("a missing photo file falls back; a present one keeps the live session", () => {
  const built = liveExplorer(PICKED, ok(BOXES), ok(EVENTS));
  assert.equal(confirmPhoto(built, ok(snapshot(PHOTOS[1], true))).kind, "live");
  assert.deepEqual(confirmPhoto(built, ok(snapshot(PHOTOS[1], false))), {
    kind: "fallback",
    reason: "the latest session's photo file is missing",
  });
  assert.equal(
    confirmPhoto(built, ok(snapshot(PHOTOS[2], true))).kind,
    "fallback",
  );
});

test("the deadline answers for a service that never does", async () => {
  const never = new Promise<string>(() => {});
  assert.equal(await withDeadline(never, 1, () => "timed out"), "timed out");
  assert.equal(
    await withDeadline(Promise.resolve("answered"), 1_000, () => "timed out"),
    "answered",
  );
});
