"use client";

import { useEffect, useMemo, useState } from "react";
import { classColor } from "@/components/class-glyph";
import { formatInterval } from "@/lib/format";
import {
  moveShare,
  movesInto,
  moveTrailsSchema,
  moveTrailsUrl,
  regionOf,
  standingPoint,
  type Move,
  type MoveTrail,
} from "@/lib/moves";

/*
 * Where the objects that moved into this photo came from, drawn over it: a
 * dashed ghost of the box at its old spot, an arrow along the counter from
 * where it stood to where it stands now, and a tag on its new box.
 *
 * The old spot is in the photo before, and the camera may have moved between
 * the two, so the service lines the photos up from the counter's own texture
 * (`GET /move-trails`) and only then is the ghost drawn. When they could not
 * be lined up, or the trails could not be loaded, the new box is still
 * tagged and the caption says which. Decorative (aria-hidden): `moveCaption` says it in words.
 */

type Loaded =
  | { photoId: string; trails: MoveTrail[] | null; ready: true }
  | { photoId: string; ready: false };

/** The trails of the moves that arrived in this photo; fetched only when some did. */
export function useMoveTrails(
  moves: readonly Move[] | null,
  photoId: string | null,
): { arrived: Move[]; trails: MoveTrail[] | null; ready: boolean } {
  const arrived = useMemo(
    () => (moves && photoId ? movesInto(moves, photoId) : []),
    [moves, photoId],
  );
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const wanted = arrived.length > 0 ? photoId : null;

  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    fetch(moveTrailsUrl(wanted), { signal: controller.signal })
      .then(async (response) => {
        const parsed = moveTrailsSchema.safeParse(await response.json());
        if (controller.signal.aborted) return;
        setLoaded({
          photoId: wanted,
          trails: response.ok && parsed.success ? parsed.data.trails : null,
          ready: true,
        });
      })
      .catch(() => {
        // Without trails the new boxes are still tagged; the caption says why.
        if (!controller.signal.aborted)
          setLoaded({ photoId: wanted, trails: null, ready: true });
      });
    return () => controller.abort();
  }, [wanted]);

  const current = loaded?.photoId === wanted ? loaded : null;
  return {
    arrived,
    trails: current?.ready ? current.trails : null,
    ready: wanted === null || current?.ready === true,
  };
}

/** A gentle arc from `from` to `to`, bowed to the left of travel, in px. */
function arcPath(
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

export function MoveTrailsOverlay({
  arrived,
  trails,
  width,
  height,
  badgeScale = 1,
}: {
  arrived: Move[];
  trails: MoveTrail[] | null;
  /** The photo's size in px, so arrows keep their shape. */
  width: number;
  height: number;
  badgeScale?: number;
}) {
  const w = width > 0 ? width : 4;
  const h = height > 0 ? height : 3;
  const drawn = (trails ?? []).filter(
    (t): t is MoveTrail & { from_box: NonNullable<MoveTrail["from_box"]> } =>
      t.from_box !== null,
  );
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      <svg
        className="absolute inset-0 size-full overflow-visible"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
      >
        <defs>
          {drawn.map((trail, index) => (
            <marker
              key={`head-${index}`}
              id={`move-head-${index}`}
              viewBox="0 0 10 10"
              refX="7"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path
                d="M 0 0 L 10 5 L 0 10 z"
                fill={classColor(trail.move.class_name)}
              />
            </marker>
          ))}
        </defs>
        {drawn.map((trail, index) => {
          const ghost = trail.from_box;
          const from = standingPoint(ghost);
          const to = standingPoint(trail.move.after.position);
          const colour = classColor(trail.move.class_name);
          const path = arcPath(
            { x: from.x * w, y: from.y * h },
            { x: to.x * w, y: to.y * h },
          );
          return (
            <g
              key={`trail-${index}`}
              className="move-trail"
              style={{ "--order": index }}
            >
              <rect
                className="move-ghost"
                x={ghost.left * w}
                y={ghost.top * h}
                width={(ghost.right - ghost.left) * w}
                height={(ghost.bottom - ghost.top) * h}
                rx={6}
                fill={colour}
                fillOpacity={0.12}
                stroke={colour}
                strokeWidth={2.5 * badgeScale}
                strokeDasharray={`${8 * badgeScale} ${6 * badgeScale}`}
                vectorEffect="non-scaling-stroke"
              />
              <path
                d={path}
                className="move-arrow-halo"
                fill="none"
                strokeWidth={7 * badgeScale}
                vectorEffect="non-scaling-stroke"
                strokeLinecap="round"
              />
              <path
                d={path}
                className="move-arrow"
                pathLength={1}
                fill="none"
                stroke={colour}
                strokeWidth={3.5 * badgeScale}
                vectorEffect="non-scaling-stroke"
                strokeLinecap="round"
                markerEnd={`url(#move-head-${index})`}
              />
              <circle
                className="move-origin"
                cx={from.x * w}
                cy={from.y * h}
                r={5}
                fill={colour}
              />
            </g>
          );
        })}
      </svg>
      {arrived.map((move, index) => {
        const { left, top, right, bottom } = move.after.position;
        return (
          <div
            key={`moved-${move.class_name}-${move.after.box}-${index}`}
            className="move-mark absolute"
            style={{
              left: `${left * 100}%`,
              top: `${top * 100}%`,
              width: `${(right - left) * 100}%`,
              height: `${(bottom - top) * 100}%`,
              "--move-ink": classColor(move.class_name),
              "--order": index,
            }}
          >
            <span
              className="move-mark-tag console-label absolute bottom-full left-0 mb-4 origin-bottom-left whitespace-nowrap"
              style={{ scale: badgeScale }}
            >
              ↝ {move.class_name} moved
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** The moves into this photo in words, for the caption under it. */
export function moveCaption(
  arrived: Move[],
  trails: MoveTrail[] | null,
  ready: boolean,
): string | null {
  if (arrived.length === 0) return null;
  const byMove = new Map(
    (trails ?? []).map((t) => [moveKey(t.move), t] as const),
  );
  const parts = arrived.map((move) => {
    const trail = byMove.get(moveKey(move));
    const from = regionOf(move.before.position);
    const base = `the ${move.class_name} from the ${from} of photo ${move.before.photo_index + 1} (${moveShare(move.distance_long_sides)} of the photo away)`;
    if (!ready || trail?.from_box) return base;
    if (trails === null)
      return `${base}; where it stood could not be loaded, so it is not drawn`;
    if (trail?.lined_up === "photo_unavailable")
      return `${base}; its earlier photo is not on this machine, so where it stood is not drawn`;
    return `${base}; the two photos could not be lined up, so where it stood is not drawn`;
  });
  const first = arrived[0];
  return `Moved here ${formatInterval(first.before.photo.captured_at, first.after.photo.captured_at)}: ${parts.join("; ")}.`;
}

function moveKey(move: Move): string {
  return `${move.class_name}|${move.before.photo.photo_id}|${move.before.box}|${move.after.box}`;
}
