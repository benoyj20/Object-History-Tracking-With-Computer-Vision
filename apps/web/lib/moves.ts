import { z } from "zod";
import { formatInterval, regionLabel } from "./format";
import { referenceBoxSchema } from "./session-boxes";
import { photoRefSchema, snapshotObjectSchema } from "./schemas";
import { fetchFromService, query, type ServiceResult } from "./service-client";

/*
 * Where objects moved within one session: the service's
 * `GET /sessions/{id}/moves` and `GET /move-trails`
 * (packages/service/src/objhist_service/routes_moves.py, ADR 0012).
 *
 * A move belongs to a class, not to an identified object: some box of the
 * class left one spot and a box of the class is at another. Photos are
 * sparse, so it happened between the move's two photos, never at one moment.
 * When moves were not recorded for a session, nothing is known about them;
 * that is not the same as "nothing moved", and the page must say which.
 *
 * Plain module (no `server-only`): the browser loads trails through this
 * app's relay (`/api/move-trails`); the fetchers take the service URL, which
 * only the server knows.
 */

type Box = z.infer<typeof snapshotObjectSchema>["box"];

export const moveEndSchema = z.strictObject({
  photo: photoRefSchema,
  photo_index: z.number().int().nonnegative(),
  /** Index in that photo's `/snapshot` objects. */
  box: z.number().int().nonnegative(),
  /** "cup 2": numbers the boxes of that photo only, not an identity. */
  label: z.string(),
  /** In that photo's own frame, as fractions of its width and height. */
  position: snapshotObjectSchema.shape.box,
});
export type MoveEnd = z.infer<typeof moveEndSchema>;

export const moveSchema = z.strictObject({
  class_name: z.string(),
  before: moveEndSchema,
  after: moveEndSchema,
  /** How far the point it stands on shifted, in units of the photo's long side
   * (compared directly for a `fixed` run, after lining up for a `lined_up` one). */
  distance_long_sides: z.number().positive(),
});
export type Move = z.infer<typeof moveSchema>;

export const sessionMovesSchema = z
  .strictObject({
    session_id: z.string(),
    status: z.enum(["recorded", "not_recorded"]),
    tracker_run_id: z.number().int().positive().nullable(),
    min_move_distance: z.number().positive().nullable(),
    /** `fixed`: positions compared directly, the camera assumed still (ADR
     * 0012). `lined_up`: runs before 2026-12-12 lined each pair of photos up
     * first and never compared photos they could not line up. */
    camera: z.enum(["fixed", "lined_up"]).nullable(),
    moves: z.array(moveSchema),
  })
  .refine(
    (value) =>
      value.status === "recorded"
        ? value.camera !== null
        : value.moves.length === 0 &&
          value.tracker_run_id === null &&
          value.camera === null,
    { message: "moves that were not recorded cannot list any" },
  );
export type SessionMoves = z.infer<typeof sessionMovesSchema>;

export const moveTrailSchema = z.strictObject({
  move: moveSchema,
  /** The old spot drawn where it stood in its own photo, the camera assumed
   * still; null when the two photos differ in size. */
  from_box: referenceBoxSchema.nullable(),
});
export type MoveTrail = z.infer<typeof moveTrailSchema>;

export const moveTrailsSchema = z.strictObject({
  photo: photoRefSchema,
  method: z.string(),
  trails: z.array(moveTrailSchema),
});
export type MoveTrails = z.infer<typeof moveTrailsSchema>;

/**
 * "No move was recorded", saying what it covers: a `lined_up` run never
 * compared photos it could not line up, so its "none" is only between those
 * that lined up. `className` names the class ("No glass move …").
 */
export function noMoveText(
  camera: SessionMoves["camera"],
  className: string | null = null,
): string {
  const what = className === null ? "move" : `${className} move`;
  return camera === "lined_up"
    ? `No ${what} was recorded between photos that could be lined up.`
    : `No ${what} was recorded.`;
}

/** What the run's way of comparing photos leaves unknown or open to error. */
export function cameraCaveat(camera: SessionMoves["camera"]): string | null {
  if (camera === "lined_up")
    return "Moves across photos that could not be lined up are unknown.";
  if (camera === "fixed")
    return "Moves compare where things stood in each photo, assuming the camera did not move: if it moved, things that stayed put can seem to have moved.";
  return null;
}

/** Server-side: the moves of one session, validated. */
export async function getSessionMoves(
  baseUrl: string,
  session: string,
): Promise<ServiceResult<SessionMoves>> {
  return fetchFromService(
    baseUrl,
    `/sessions/${encodeURIComponent(session)}/moves`,
    sessionMovesSchema,
  );
}

/** Server-side: the trails of the moves that arrived in one photo. */
export async function getMoveTrails(
  baseUrl: string,
  photo: string,
): Promise<ServiceResult<MoveTrails>> {
  return fetchFromService(
    baseUrl,
    `/move-trails${query({ photo_id: photo })}`,
    moveTrailsSchema,
  );
}

/** The browser-facing relay URL (app/api/move-trails/route.ts). */
export function moveTrailsUrl(photo: string): string {
  return `/api/move-trails${query({ photo })}`;
}

/** The moves whose new spot was first seen in this photo. */
export function movesInto(moves: readonly Move[], photoId: string): Move[] {
  return moves.filter((move) => move.after.photo.photo_id === photoId);
}

/**
 * What the recorded moves say about each box of one photo, by its
 * `/snapshot` index: it arrived from another spot, it is about to leave, or
 * both. Notes are per class, like the moves themselves.
 */
export function boxMoveNotes(
  moves: readonly Move[],
  photoId: string,
): Map<number, string[]> {
  const notes = new Map<number, string[]>();
  const add = (box: number, note: string) =>
    notes.set(box, [...(notes.get(box) ?? []), note]);
  for (const move of moves) {
    if (move.after.photo.photo_id === photoId)
      add(
        move.after.box,
        `Moved here from the ${regionLabel(regionOf(move.before.position))} of photo ${move.before.photo_index + 1}`,
      );
    if (move.before.photo.photo_id === photoId)
      add(
        move.before.box,
        `Moves to the ${regionLabel(regionOf(move.after.position))} in photo ${move.after.photo_index + 1}`,
      );
  }
  return notes;
}

/** Photo indexes where at least one move arrived, ascending, once each. */
export function moveIndexes(moves: readonly Move[]): number[] {
  return [...new Set(moves.map((move) => move.after.photo_index))].sort(
    (a, b) => a - b,
  );
}

/**
 * How a move sits against a range of photos. A move happened somewhere
 * between its two photos, so one that starts before the range's first photo
 * (or ends after its last) may or may not have happened inside it.
 */
export type MoveFit = "within" | "starts_before" | "ends_after" | "around";

export interface RangeMove {
  move: Move;
  fit: MoveFit;
}

/** How a move between photos `beforeIndex` and `afterIndex` sits against the range. */
export function moveFit(
  beforeIndex: number,
  afterIndex: number,
  earlier: number,
  later: number,
): MoveFit {
  const startsBefore = beforeIndex < earlier;
  const endsAfter = afterIndex > later;
  if (startsBefore && endsAfter) return "around";
  if (startsBefore) return "starts_before";
  return endsAfter ? "ends_after" : "within";
}

/**
 * The moves that could have happened between photo `earlier` and photo
 * `later` (indexes, earlier ≤ later), ordered by the photo they arrived in.
 */
export function movesBetween(
  moves: readonly Move[],
  earlier: number,
  later: number,
): RangeMove[] {
  return moves
    .filter(
      (move) =>
        move.before.photo_index < later && move.after.photo_index > earlier,
    )
    .sort(
      (a, b) =>
        a.after.photo_index - b.after.photo_index ||
        a.before.photo_index - b.before.photo_index,
    )
    .map((move) => ({
      move,
      fit: moveFit(
        move.before.photo_index,
        move.after.photo_index,
        earlier,
        later,
      ),
    }));
}

/** Moves that share their two photos: one step between photos. */
export interface MoveStep {
  key: string;
  before: MoveEnd["photo"];
  beforeIndex: number;
  after: MoveEnd["photo"];
  afterIndex: number;
  moves: Move[];
}

/** The busiest steps first (most moves); steps with as many keep time order. */
export function mostMovesFirst(steps: readonly MoveStep[]): MoveStep[] {
  return steps
    .map((step, order) => ({ step, order }))
    .sort(
      (a, b) => b.step.moves.length - a.step.moves.length || a.order - b.order,
    )
    .map(({ step }) => step);
}

/** The session's moves as steps between photos, oldest first. */
export function moveSteps(moves: readonly Move[]): MoveStep[] {
  const steps = new Map<string, MoveStep>();
  for (const move of moves) {
    const key = `${move.before.photo.photo_id}→${move.after.photo.photo_id}`;
    const step = steps.get(key);
    if (step) step.moves.push(move);
    else
      steps.set(key, {
        key,
        before: move.before.photo,
        beforeIndex: move.before.photo_index,
        after: move.after.photo,
        afterIndex: move.after.photo_index,
        moves: [move],
      });
  }
  return [...steps.values()].sort(
    (a, b) => a.afterIndex - b.afterIndex || a.beforeIndex - b.beforeIndex,
  );
}

/** How many moves each class has, most first, then by name. */
export function movesPerClass(
  moves: readonly Move[],
): { className: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const move of moves)
    counts.set(move.class_name, (counts.get(move.class_name) ?? 0) + 1);
  return [...counts.entries()]
    .map(([className, count]) => ({ className, count }))
    .sort(
      (a, b) => b.count - a.count || a.className.localeCompare(b.className),
    );
}

const THIRDS_ACROSS = ["left", "centre", "right"] as const;
const THIRDS_DOWN = ["top", "middle", "bottom"] as const;

function third<T>(value: number, names: readonly [T, T, T]): T {
  return names[Math.min(2, Math.max(0, Math.floor(value * 3)))];
}

/**
 * Where a box sits in its own photo, in words ("top right"), named as the
 * service names `/snapshot` regions, "middle centre" included.
 */
export function regionOf(box: Box): string {
  const across = third((box.left + box.right) / 2, THIRDS_ACROSS);
  const down = third((box.top + box.bottom) / 2, THIRDS_DOWN);
  return `${down} ${across}`;
}

/**
 * Room a tag needs beside a box, as a share of the photo's height: about
 * 36 px of tag and gap on a phone stage some 200 px tall.
 */
const TAG_ROOM = 0.2;

/**
 * Where a box's "moved" tag goes so the photo does not cut it off: above the
 * box when there is room, else below, else inside its top. It grows toward
 * the wider side of the photo (from the box's right edge when the box's
 * centre is in the right half), so a tag up to half the photo's width never
 * runs off it, even on a narrow portrait photo.
 */
export function tagPlacement(box: Box): {
  vertical: "above" | "below" | "inside";
  alignRight: boolean;
} {
  return {
    vertical:
      box.top >= TAG_ROOM
        ? "above"
        : box.bottom <= 1 - TAG_ROOM
          ? "below"
          : "inside",
    alignRight: (box.left + box.right) / 2 > 0.5,
  };
}

type TagVertical = "above" | "below" | "inside";

export interface TagSpot {
  vertical: TagVertical;
  alignRight: boolean;
  /** No free spot for the full tag: draw the short one ("↝ cup"). */
  compact: boolean;
  /**
   * Neither tag fits clear of the number badges, but the arrow mark alone
   * does: draw only that, in the object's colour; the caption names it.
   */
  markOnly: boolean;
  /** Not even the mark fits: no tag (the box's glow and the caption stay). */
  hidden: boolean;
  /** Where the tag sits in the form drawn (full, short or mark), as shares of the photo. */
  rect: Box;
}

function tagRect(
  box: Box,
  size: { width: number; height: number },
  vertical: TagVertical,
  alignRight: boolean,
  gaps: { gapY: number; insideY: number },
): Box {
  const top =
    vertical === "above"
      ? box.top - gaps.gapY - size.height
      : vertical === "below"
        ? box.bottom + gaps.gapY
        : box.top + gaps.insideY;
  const left = alignRight ? box.right - size.width : box.left;
  return { left, top, right: left + size.width, bottom: top + size.height };
}

function overlaps(a: Box, b: Box): boolean {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  );
}

/**
 * Places the "moved" tags of the boxes moved into one photo so none covers
 * another or leaves the photo. Each tag tries its usual spot (`tagPlacement`)
 * first, then the other edge of its box, then below, above and inside it;
 * one with no free spot is drawn in its short form (the class name alone). Spots that also keep clear of
 * `avoid` (the boxes' number badges, which match the In photo list) come
 * first, even if the tag must shrink for one; a tag covers a badge only when
 * nothing else is free. Sizes and gaps are shares of the photo's width (x)
 * and height (y), as drawn on screen.
 */
export function layoutTags(
  boxes: readonly Box[],
  sizes: readonly { width: number; height: number }[],
  /** `apartX`/`apartY`: the least space kept between two tags. */
  gaps: { gapY: number; insideY: number; apartX?: number; apartY?: number },
  /** Each tag's short form ("↝ cup"), used when the full tag has no free spot. */
  compactSizes: readonly { width: number; height: number }[] = [],
  avoid: readonly Box[] = [],
  /** The arrow mark alone, tried before any tag would cover a badge. */
  markSize: { width: number; height: number } | null = null,
): TagSpot[] {
  const placed: Box[] = [];
  const freeSpot = (
    box: Box,
    size: { width: number; height: number },
    clearOfBadges: boolean,
  ): Omit<TagSpot, "compact" | "markOnly" | "hidden"> | null => {
    const usual = tagPlacement(box);
    const verticals: TagVertical[] = [
      usual.vertical,
      ...(["above", "below", "inside"] as const).filter(
        (v) => v !== usual.vertical,
      ),
    ];
    for (const vertical of verticals) {
      for (const alignRight of [usual.alignRight, !usual.alignRight]) {
        const rect = tagRect(box, size, vertical, alignRight, gaps);
        const inside =
          rect.left >= 0 &&
          rect.right <= 1 &&
          rect.top >= 0 &&
          rect.bottom <= 1;
        if (
          inside &&
          !placed.some((other) =>
            overlaps(
              {
                left: rect.left - (gaps.apartX ?? 0),
                right: rect.right + (gaps.apartX ?? 0),
                top: rect.top - (gaps.apartY ?? 0),
                bottom: rect.bottom + (gaps.apartY ?? 0),
              },
              other,
            ),
          ) &&
          !(clearOfBadges && avoid.some((badge) => overlaps(rect, badge)))
        )
          return { vertical, alignRight, rect };
      }
    }
    return null;
  };
  return boxes.map((box, i) => {
    // Clear of the badges first: full size, short, then the mark alone (a
    // badge's number matches the In photo list, so it outranks the name,
    // which the caption also gives). Then, allowing a badge to be covered,
    // the short tag, then the mark. (The full tag needs no try there: where
    // the short one meets another tag, the longer one does too.) With no
    // free spot at all a tag is left out rather than drawn over another tag
    // (the box's glow and the caption remain).
    const short = compactSizes[i] ?? { width: 0, height: 0 };
    const tries = [
      { size: sizes[i], compact: false, markOnly: false, clear: true },
      { size: short, compact: true, markOnly: false, clear: true },
      ...(markSize === null
        ? []
        : [{ size: markSize, compact: true, markOnly: true, clear: true }]),
      { size: short, compact: true, markOnly: false, clear: false },
      ...(markSize === null
        ? []
        : [{ size: markSize, compact: true, markOnly: true, clear: false }]),
    ];
    for (const { size, compact, markOnly, clear } of tries) {
      const spot = freeSpot(box, size, clear);
      if (spot !== null) {
        placed.push(spot.rect);
        return { ...spot, compact, markOnly, hidden: false };
      }
    }
    const usual = tagPlacement(box);
    return {
      ...usual,
      compact: true,
      markOnly: false,
      hidden: true,
      rect: tagRect(
        box,
        compactSizes[i] ?? { width: 0, height: 0 },
        usual.vertical,
        usual.alignRight,
        gaps,
      ),
    };
  });
}

/** "back right → front left" style path in words, each end in its own photo. */
export function movePath(move: Move): string {
  const to = regionLabel(regionOf(move.after.position));
  const from = regionLabel(regionOf(move.before.position));
  if (from !== to) return `${from} → ${to}`;
  return isShiftWithinPlace(move)
    ? `shifted within the ${to}`
    : `moved within the ${to}`;
}

/**
 * At or above this share of the photo's long side (one region's size), a
 * move is not called a shift even when both ends name the same region: the
 * region is the box's centre in each photo's own frame, while the distance
 * is between standing points after lining the photos up, so a box that
 * grew, or a camera that moved, can keep the name over a long move.
 */
const SHIFT_BELOW_LONG_SIDES = 1 / 3;

/**
 * Whether a move is a short shift with both ends in the same third of the
 * photo across and down. Such a shift, a little over the threshold, may be
 * the detector's box wobbling rather than the object moving; the Moves tab
 * counts them.
 */
export function isShiftWithinPlace(move: Move): boolean {
  return (
    move.distance_long_sides < SHIFT_BELOW_LONG_SIDES &&
    regionOf(move.before.position) === regionOf(move.after.position)
  );
}

/**
 * The distance as a share of the photo's long side ("32%"), the unit the
 * history records it in. Never below 1%, which would read as "did not move".
 */
export function moveShare(distanceLongSides: number): string {
  return `${Math.max(1, Math.round(distanceLongSides * 100))}%`;
}

/** The point an object stands on: the middle of its box's bottom edge. */
export function standingPoint(box: {
  left: number;
  right: number;
  bottom: number;
}): { x: number; y: number } {
  return { x: (box.left + box.right) / 2, y: box.bottom };
}

/**
 * The old spot of a trail, when it can be drawn on a counter built from this
 * photo's boxes: lined up, its standing point inside the photo's view (it
 * would otherwise be pinned to the counter's edge), and the box it arrived
 * as is in `objects` with its class. Null otherwise.
 */
export function trailOnCounter(
  trail: MoveTrail,
  objects: readonly { class_name: string }[],
): Box | null {
  const box = trail.from_box;
  if (box === null) return null;
  if (objects[trail.move.after.box]?.class_name !== trail.move.class_name)
    return null;
  const { x, y } = standingPoint(box);
  return x < 0 || x > 1 || y < 0 || y > 1 ? null : box;
}

/** Identifies a move among a photo's moves and trails. */
export function moveKey(move: Move): string {
  return `${move.class_name}|${move.before.photo.photo_id}|${move.before.box}|${move.after.box}`;
}

/** A gentle arc from `from` to `to`, bowed to the left of travel, in the units given. */
export function arcPath(
  from: { x: number; y: number },
  to: { x: number; y: number },
): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const bow = 0.18;
  const cx = (from.x + to.x) / 2 - dy * bow;
  const cy = (from.y + to.y) / 2 + dx * bow;
  return `M ${from.x} ${from.y} Q ${cx} ${cy} ${to.x} ${to.y}`;
}

/**
 * The moves into this photo in words, for the caption under the photo, each
 * naming its box by the number its badge shows. The photo they came from and
 * the unit of distance are said once, not per object. On the 3D counter, pass the photo's boxes as `counter`: a trail it
 * cannot draw there (`trailOnCounter`) is then said to be not drawn.
 */
export function moveCaption(
  arrived: Move[],
  trails: MoveTrail[] | null,
  ready: boolean,
  counter: readonly { class_name: string }[] | null = null,
): string | null {
  if (arrived.length === 0) return null;
  const byMove = new Map(
    (trails ?? []).map((t) => [moveKey(t.move), t] as const),
  );
  const fromIndexes = new Set(arrived.map((m) => m.before.photo_index));
  const oneSource = fromIndexes.size === 1;
  const parts = arrived.map((move, i) => {
    const trail = byMove.get(moveKey(move));
    const from = regionLabel(regionOf(move.before.position));
    const share = moveShare(move.distance_long_sides);
    const distance = i === 0 ? `${share} of the photo’s long side away` : share;
    const source = oneSource ? "" : ` of photo ${move.before.photo_index + 1}`;
    // The box's number, as its badge and the In photo list show it, says
    // which box each part is about when a class moved more than once.
    const base = `the ${move.class_name} in box ${move.after.box + 1}, from the ${from}${source} (${distance})`;
    if (!ready) return base;
    if (trail?.from_box) {
      if (counter === null || trailOnCounter(trail, counter) !== null)
        return base;
      return `${base}, where it stood is outside this photo's view, so it is not drawn`;
    }
    if (trails === null)
      return `${base}, where it stood could not be loaded, so it is not drawn`;
    return `${base}, its earlier photo is a different size, so where it stood is not drawn`;
  });
  const first = arrived[0];
  const when = formatInterval(
    first.before.photo.captured_at,
    first.after.photo.captured_at,
  );
  const lead = oneSource
    ? `Moved here from photo ${first.before.photo_index + 1}, ${when}`
    : `Moved here ${when}`;
  return `${lead}: ${parts.join("; ")}.`;
}
