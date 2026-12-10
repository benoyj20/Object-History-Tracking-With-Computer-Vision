import { changeOverlay, iou, MATCH_IOU } from "./change-overlay";
import { countOf, formatClock, formatInterval, formatMoment } from "./format";
import { GHOST_BELOW_CONFIDENCE } from "./reconstruction";
import type { CountChange, PhotoRef, SnapshotObject } from "./schemas";
import { arrivalAt, arrivalMs } from "./stage-3d";

/*
 * The 3D view's history layers (components/counter-3d.tsx): what a confirmed
 * change took away earlier, drawn where it was last seen, and a replay of the
 * session's confirmed changes. Display only: everything comes from the
 * service's count changes and the detector's boxes in the change's two photos
 * (`happened_after`, the last with the old count, and `happened_by`, the first
 * with the new one); where an object stood is settled by the same rule as the
 * photo's holograms (lib/change-overlay.ts), or it is not drawn.
 *
 * Which removals show at a photo ("gone"):
 *
 * - a "removed" change confirmed at or before the photo on screen (its
 *   `happened_by` photo is this one or earlier);
 * - unless the class's count has since come back to at least what it was
 *   before the removal (a later change of that class, up to this photo, with
 *   `count_after` >= the removal's `count_before`). The history counts objects
 *   and does not say which cup came back, so a returned count clears the
 *   removal rather than guessing which one it was.
 *
 * Something merely not detected in this photo, without a confirmed change, is
 * never drawn as gone.
 */

export type MissingReason = "ambiguous" | "missing";

export interface OrderedChange {
  change: CountChange;
  /** Index in the session's photos of the last photo with the old count. */
  afterIndex: number;
  /** Index of the first photo with the new count. */
  byIndex: number;
}

/** The session's confirmed changes (never the starting counts), in photo order. */
export function orderedChanges(
  changes: CountChange[],
  photos: PhotoRef[],
): OrderedChange[] {
  const at = new Map(photos.map((photo, index) => [photo.photo_id, index]));
  const list: OrderedChange[] = [];
  for (const change of changes) {
    if (change.change === "present_at_first_photo" || !change.happened_after)
      continue;
    const byIndex = at.get(change.happened_by.photo_id);
    const afterIndex = at.get(change.happened_after.photo_id);
    if (byIndex === undefined || afterIndex === undefined) continue;
    list.push({ change, afterIndex, byIndex });
  }
  // Stable: changes confirmed by the same photo keep the service's order.
  return list.sort((a, b) => a.byIndex - b.byIndex);
}

/** The removals to show as gone at photo `photoIndex` (rule above). */
export function goneAt(
  changes: CountChange[],
  photos: PhotoRef[],
  photoIndex: number,
): OrderedChange[] {
  const upToHere = orderedChanges(changes, photos).filter(
    (entry) => entry.byIndex <= photoIndex,
  );
  return upToHere.filter(
    (entry, i) =>
      entry.change.change === "removed" &&
      !upToHere
        .slice(i + 1)
        .some(
          (later) =>
            later.change.class_name === entry.change.class_name &&
            later.change.count_after >= entry.change.count_before,
        ),
  );
}

/** The photos whose boxes these changes need: each one's two photos. */
export function photosFor(entries: OrderedChange[]): string[] {
  const ids = new Set<string>();
  for (const { change } of entries) {
    if (change.happened_after) ids.add(change.happened_after.photo_id);
    ids.add(change.happened_by.photo_id);
  }
  return [...ids];
}

/** A photo's detections by its ID; null when it could not be loaded. */
export type LoadedObjects = ReadonlyMap<string, SnapshotObject[] | null>;

export interface ChangePlacement {
  /** The detections it was, from the photo before (taken away) or after (put down). */
  objects: SnapshotObject[];
  /** Why none are placed: the boxes do not say which, or a photo did not load. */
  reason: MissingReason | null;
}

/** Which detections a change put down or took away, by lib/change-overlay.ts's rule. */
export function placeChange(
  change: CountChange,
  loaded: LoadedObjects,
  image: { width: number; height: number },
): ChangePlacement {
  const after = change.happened_after
    ? (loaded.get(change.happened_after.photo_id) ?? null)
    : null;
  const by = loaded.get(change.happened_by.photo_id) ?? null;
  if (!after || !by) return { objects: [], reason: "missing" };
  const plan = changeOverlay(
    [change],
    change.happened_by.photo_id,
    by,
    after,
    image,
  );
  if (plan.marks.length === 0) return { objects: [], reason: "ambiguous" };
  const pool = change.change === "added" ? by : after;
  // The marks carry the chosen detections' own boxes.
  const objects = pool.filter((object) =>
    plan.marks.some((mark) => mark.box === object.box),
  );
  return { objects, reason: null };
}

function changeCount(change: CountChange): number {
  return Math.abs(change.count_after - change.count_before);
}

function what(change: CountChange): string {
  const count = changeCount(change);
  return count === 1 ? change.class_name : countOf(count, change.class_name);
}

/** The interval, without its day and zone when they are the same as usual. */
function shortInterval(change: CountChange): string {
  const full = formatInterval(
    change.happened_after?.captured_at ?? null,
    change.happened_by.captured_at,
  );
  const short = full.replace(/, [A-Z][a-z]{2}\s\d{1,2}\s\(UTC[^)]*\)$/, "");
  return short.includes("(UTC") ? full : short;
}

/** On the hologram: "knife · gone between 9:42 and 9:48 am". */
export function goneTag(change: CountChange): string {
  return `${what(change)} · gone ${shortInterval(change)}`;
}

/** In the list: "knife, gone between 9:42 and 9:48 am, Dec 1 (UTC−5)". */
export function goneText(change: CountChange): string {
  return `${what(change)}, gone ${formatInterval(
    change.happened_after?.captured_at ?? null,
    change.happened_by.captured_at,
  )}`;
}

export function missingText(reason: MissingReason, className: string): string {
  return reason === "ambiguous"
    ? `not placed: the boxes do not say which ${className} it was`
    : "not placed: its photos could not be loaded";
}

/* ------------------------------------------------------------- replay */

export interface StageItem {
  key: string;
  object: SnapshotObject;
}

export interface ReplayStep {
  change: CountChange;
  kind: "put" | "took";
  /** What stands after this change. */
  standing: StageItem[];
  /** Put down here: drops in. */
  arrived: StageItem[];
  /** Taken away here, where it was last seen: lifts out as a hologram. */
  lifted: StageItem[];
  /** Why it is not drawn, when it is not. */
  reason: MissingReason | null;
}

export interface ReplayPlan {
  start: PhotoRef;
  startItems: StageItem[];
  steps: ReplayStep[];
}

/** The photos a replay needs: the first, and each change's two. */
export function replayPhotoIds(
  changes: CountChange[],
  photos: PhotoRef[],
): string[] {
  if (photos.length === 0) return [];
  const ids = new Set([photos[0].photo_id]);
  for (const id of photosFor(orderedChanges(changes, photos))) ids.add(id);
  return [...ids];
}

/**
 * The replay: the first photo's detections, then each confirmed change in
 * order. Put down adds the detections it placed; taken away lifts out the
 * standing object of its class at about the place it was last seen (MATCH_IOU),
 * drawn at that last-seen box. A change the boxes cannot place changes nothing
 * on the counter, and its caption says so. Null when the first photo did not load.
 */
export function buildReplay(
  changes: CountChange[],
  photos: PhotoRef[],
  loaded: LoadedObjects,
  image: { width: number; height: number },
): ReplayPlan | null {
  const start = photos[0];
  const first = start ? loaded.get(start.photo_id) : null;
  if (!start || !first) return null;
  const startItems = first.map((object, i) => ({
    key: `start-${i}`,
    object,
  }));
  let standing = startItems;
  const steps: ReplayStep[] = [];
  orderedChanges(changes, photos).forEach(({ change }, k) => {
    const kind = change.change === "added" ? "put" : "took";
    const placement = placeChange(change, loaded, image);
    const arrived: StageItem[] = [];
    const lifted: StageItem[] = [];
    let next = standing;
    placement.objects.forEach((object, m) => {
      if (kind === "put") {
        arrived.push({ key: `c${k}-${m}`, object });
        return;
      }
      let best: StageItem | null = null;
      let bestOverlap = MATCH_IOU;
      for (const item of next) {
        if (item.object.class_name !== object.class_name) continue;
        const overlap = iou(item.object.box, object.box);
        if (overlap >= bestOverlap) {
          best = item;
          bestOverlap = overlap;
        }
      }
      if (best) next = next.filter((item) => item !== best);
      lifted.push({ key: best?.key ?? `c${k}-${m}`, object });
    });
    standing = [...next, ...arrived];
    steps.push({
      change,
      kind,
      standing,
      arrived,
      lifted,
      reason: placement.reason,
    });
  });
  return { start, startItems, steps };
}

export function startCaption(plan: ReplayPlan): string {
  return `Start: the first photo's detections, ${formatMoment(plan.start.captured_at, true)}.`;
}

/** "Change 2 of 3: spoon put down between 9:30 and 9:36 am, Dec 1 (UTC−5)." */
export function stepCaption(plan: ReplayPlan, step: number): string {
  if (step <= 0) return startCaption(plan);
  const s = plan.steps[step - 1];
  const interval = formatInterval(
    s.change.happened_after?.captured_at ?? null,
    s.change.happened_by.captured_at,
  );
  const verb = s.kind === "put" ? "put down" : "taken away";
  const base = `Change ${step} of ${plan.steps.length}: ${what(s.change)} ${verb} ${interval}.`;
  if (s.reason === "ambiguous")
    return `${base} The boxes do not say which ${s.change.class_name}, so it is not drawn.`;
  if (s.reason === "missing")
    return `${base} Its photos could not be loaded, so it is not drawn.`;
  return base;
}

export function endCaption(plan: ReplayPlan): string {
  const last = plan.steps.at(-1);
  if (!last) return "There are no confirmed changes to replay.";
  return `Replay finished: the counter as the last change left it, by ${formatClock(last.change.happened_by.captured_at, true)}.`;
}

/** The replay's timing, in milliseconds, after the start's own arrival. */
export const REPLAY = {
  startHoldMs: 1200,
  changeMs: 1100,
  holdMs: 2000,
} as const;

export interface ReplayMoment {
  /** 0 is the start; k is the k-th change. */
  step: number;
  /** How far into the step's change, 0 to 1 (1 at the start step once landed). */
  progress: number;
  done: boolean;
}

/** How long the start is shown, its objects arriving first. */
export function startMs(plan: ReplayPlan): number {
  return arrivalMs(plan.startItems.length) + REPLAY.startHoldMs;
}

export function replayLengthMs(plan: ReplayPlan): number {
  return startMs(plan) + plan.steps.length * (REPLAY.changeMs + REPLAY.holdMs);
}

export function replayMoment(
  plan: ReplayPlan,
  elapsedMs: number,
): ReplayMoment {
  const n = plan.steps.length;
  if (elapsedMs >= replayLengthMs(plan)) {
    return { step: n, progress: 1, done: true };
  }
  const intoChanges = elapsedMs - startMs(plan);
  if (intoChanges < 0) return { step: 0, progress: 1, done: false };
  const each = REPLAY.changeMs + REPLAY.holdMs;
  const step = Math.min(n, Math.floor(intoChanges / each) + 1);
  const into = intoChanges - (step - 1) * each;
  return {
    step,
    progress: Math.min(1, Math.max(0, into / REPLAY.changeMs)),
    done: false,
  };
}

/* ------------------------------------------------------------- scenes */

/** How high an arriving or departing object is drawn above the counter. */
export const LIFT_M = 0.16;

export type ActorTarget =
  | { kind: "detection"; index: number }
  | { kind: "gone"; id: string }
  | { kind: "replay" };

/** One object as the canvas draws it at a moment. */
export interface Actor {
  key: string;
  object: SnapshotObject;
  /** 0 a cyan hologram to 1 solid; uncertain detections stay holograms. */
  solid: number;
  /** 0 to 1: how far it has turned into an amber hologram (taken away). */
  amber: number;
  alpha: number;
  /** Metres above the counter. */
  liftM: number;
  /** Ringed: put down at this replay step, or pointed at. */
  ring: boolean;
  /** Its number in the photo's list, for a detection. */
  number: number | null;
  /** A label drawn over it. */
  tag: string | null;
  target: ActorTarget;
}

const share = (t: number) => Math.min(1, Math.max(0, t));
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeIn = (t: number) => t ** 2;

function solidCap(object: SnapshotObject): number {
  return object.confidence < GHOST_BELOW_CONFIDENCE ? 0 : 1;
}

function detection(item: StageItem, extra: Partial<Actor> = {}): Actor {
  return {
    key: item.key,
    object: item.object,
    solid: solidCap(item.object),
    amber: 0,
    alpha: 1,
    liftM: 0,
    ring: false,
    number: null,
    tag: null,
    target: { kind: "replay" },
    ...extra,
  };
}

function arrivingScene(
  items: StageItem[],
  elapsedMs: number,
  numbered: boolean,
): Actor[] {
  const actors: Actor[] = [];
  if (elapsedMs < 0) return actors;
  items.forEach((item, index) => {
    const arrival = arrivalAt(elapsedMs, index);
    if (!arrival.shown) return;
    actors.push(
      detection(item, {
        solid: Math.min(solidCap(item.object), arrival.solid),
        liftM: LIFT_M * (1 - arrival.drop),
        number: numbered ? index + 1 : null,
        target: numbered ? { kind: "detection", index } : { kind: "replay" },
      }),
    );
  });
  return actors;
}

/**
 * The photo's own detections, `elapsedMs` into their arrival (each drops in
 * as a hologram and turns solid); negative before it starts, Infinity without
 * one (reduced motion).
 */
export function photoScene(
  objects: SnapshotObject[],
  elapsedMs: number,
): Actor[] {
  return arrivingScene(
    objects.map((object, index) => ({ key: `photo-${index}`, object })),
    elapsedMs,
    true,
  );
}

export interface GonePlaced {
  id: string;
  change: CountChange;
  objects: SnapshotObject[];
}

/** Taken-away objects where they were last seen, faded in by `fade`. */
export function goneScene(gone: GonePlaced[], fade: number): Actor[] {
  return gone.flatMap((g) =>
    g.objects.map((object, j) => ({
      key: `gone-${g.id}-${j}`,
      object,
      solid: 0,
      amber: 1,
      alpha: 0.95 * share(fade),
      liftM: 0,
      ring: false,
      number: null,
      tag: j === 0 ? goneTag(g.change) : null,
      target: { kind: "gone", id: g.id } as const,
    })),
  );
}

/** A replay step held still: what stands, what came (ringed), what left (amber). */
export function replayStepScene(plan: ReplayPlan, step: number): Actor[] {
  if (step <= 0) return plan.startItems.map((item) => detection(item));
  const s = plan.steps[Math.min(step, plan.steps.length) - 1];
  const came = new Set(s.arrived.map((item) => item.key));
  return [
    ...s.standing.map((item) => detection(item, { ring: came.has(item.key) })),
    ...s.lifted.map((item) =>
      detection(item, { solid: 0, amber: 1, alpha: 0.9 }),
    ),
  ];
}

/** The replay as it plays, `elapsedMs` in. */
export function replayScene(plan: ReplayPlan, elapsedMs: number): Actor[] {
  const moment = replayMoment(plan, elapsedMs);
  if (moment.done) return replayStepScene(plan, plan.steps.length);
  if (moment.step === 0)
    return arrivingScene(plan.startItems, elapsedMs, false);
  const s = plan.steps[moment.step - 1];
  const p = moment.progress;
  const came = new Set(s.arrived.map((item) => item.key));
  const before =
    moment.step === 1 ? plan.startItems : plan.steps[moment.step - 2].standing;
  const wasThere = new Set(before.map((item) => item.key));
  const actors = s.standing.map((item) => {
    if (!came.has(item.key)) return detection(item);
    // Put down: drops in as a hologram, then turns solid, and stays ringed.
    return detection(item, {
      solid: Math.min(solidCap(item.object), share((p - 0.45) / 0.4)),
      liftM: LIFT_M * (1 - easeOut(share(p / 0.6))),
      ring: true,
    });
  });
  if (p < 1) {
    for (const item of s.lifted) {
      // Taken away: turns amber where it stood, then rises and fades out.
      const standing = wasThere.has(item.key);
      const amber = standing ? share(p / 0.3) : 1;
      actors.push(
        detection(item, {
          solid: standing ? solidCap(item.object) * (1 - amber) : 0,
          amber,
          liftM: LIFT_M * easeIn(share((p - 0.25) / 0.75)),
          alpha:
            (standing ? 1 : share(p / 0.2)) * (1 - share((p - 0.45) / 0.55)),
        }),
      );
    }
  }
  return actors;
}
