"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { classColor } from "@/components/class-glyph";
import { formatInterval, regionLabel } from "@/lib/format";
import {
  arcPath,
  moveKey,
  moveShare,
  movesInto,
  moveTrailsSchema,
  moveTrailsUrl,
  regionOf,
  layoutTags,
  standingPoint,
  tagPlacement,
  trailOnCounter,
  type Move,
  type MoveTrail,
} from "@/lib/moves";
import { cn } from "@/lib/utils";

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

/*
 * A tag's size on screen, estimated from its text: `.console-label` is a
 * monospace 0.72rem face tracked 0.14em (about 8.6 px a character), plus the
 * tag's padding and border. Gaps match the classes below (mb-4/mt-4, top-1).
 */
const TAG_CHAR_PX = 8.6;
const TAG_EDGES_PX = 16;
const TAG_HEIGHT_PX = 22;
const TAG_GAP_PX = 16;
const TAG_INSIDE_PX = 4;
/*
 * A box's number badge (components/box-overlay.tsx): 24 px tall, centred on
 * the box's top-left corner, at least 24 px wide; 30 px covers two digits
 * and the ring around it.
 */
const BADGE_WIDTH_PX = 30;
const BADGE_HEIGHT_PX = 28;
/*
 * The zoom panel's "+" in the photo's bottom-right corner at 1x
 * (components/zoomable-photo.tsx: a 44 px button, its border, 8 px in).
 * Zoomed in, the tags move with the photo and the panel does not.
 */
const ZOOM_PANEL_PX = 54;

/** A box's place over the photo, as percentages of its size. */
function boxStyle(box: Move["after"]["position"]) {
  return {
    left: `${box.left * 100}%`,
    top: `${box.top * 100}%`,
    width: `${(box.right - box.left) * 100}%`,
    height: `${(box.bottom - box.top) * 100}%`,
  };
}

function tagText(move: Move): string {
  return `↝ ${move.class_name} moved`;
}

/** The tag where the full one does not fit: still names the object. */
function shortTagText(move: Move): string {
  return `↝ ${move.class_name}`;
}

/** The element's laid-out size (before any zoom transform), kept current. */
function useLayoutSize(ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

export function MoveTrailsOverlay({
  arrived,
  trails,
  width,
  height,
  badgeScale = 1,
  badgeCorners = [],
}: {
  arrived: Move[];
  trails: MoveTrail[] | null;
  /** The photo's size in px, so arrows keep their shape. */
  width: number;
  height: number;
  badgeScale?: number;
  /** The top-left corners of the boxes whose number badges are drawn; tags keep clear of them (and of the zoom panel). */
  badgeCorners?: readonly { left: number; top: number }[];
}) {
  const w = width > 0 ? width : 4;
  const h = height > 0 ? height : 3;
  const root = useRef<HTMLDivElement>(null);
  const stage = useLayoutSize(root);
  // Until the overlay is measured, each tag takes its usual spot.
  const spots = useMemo(
    () =>
      stage === null || stage.width <= 0 || stage.height <= 0
        ? null
        : layoutTags(
            arrived.map((move) => move.after.position),
            arrived.map((move) => ({
              width:
                ((tagText(move).length * TAG_CHAR_PX + TAG_EDGES_PX) *
                  badgeScale) /
                stage.width,
              height: (TAG_HEIGHT_PX * badgeScale) / stage.height,
            })),
            {
              gapY: TAG_GAP_PX / stage.height,
              insideY: TAG_INSIDE_PX / stage.height,
            },
            arrived.map((move) => ({
              width:
                ((shortTagText(move).length * TAG_CHAR_PX + TAG_EDGES_PX) *
                  badgeScale) /
                stage.width,
              height: (TAG_HEIGHT_PX * badgeScale) / stage.height,
            })),
            [
              ...badgeCorners.map(({ left, top }) => {
                const halfHeight = (BADGE_HEIGHT_PX * badgeScale) / 2;
                return {
                  left,
                  top: top - halfHeight / stage.height,
                  right: left + (BADGE_WIDTH_PX * badgeScale) / stage.width,
                  bottom: top + halfHeight / stage.height,
                };
              }),
              ...(badgeScale === 1
                ? [
                    {
                      left: 1 - ZOOM_PANEL_PX / stage.width,
                      top: 1 - ZOOM_PANEL_PX / stage.height,
                      right: 1,
                      bottom: 1,
                    },
                  ]
                : []),
            ],
            {
              width: ((TAG_CHAR_PX + TAG_EDGES_PX) * badgeScale) / stage.width,
              height: (TAG_HEIGHT_PX * badgeScale) / stage.height,
            },
          ),
    [arrived, stage, badgeScale, badgeCorners],
  );
  const drawn = (trails ?? []).filter(
    (t): t is MoveTrail & { from_box: NonNullable<MoveTrail["from_box"]> } =>
      t.from_box !== null,
  );
  return (
    <div
      ref={root}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0"
    >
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
      {/* The glows first, then every tag above all of them: each glow
          animates, which makes it its own layer, so a tag drawn inside its
          box's glow would sit under the next box's ring and glow. */}
      {arrived.map((move, index) => (
        <div
          key={`moved-${move.class_name}-${move.after.box}-${index}`}
          className="move-mark absolute"
          style={{
            ...boxStyle(move.after.position),
            "--move-ink": classColor(move.class_name),
            "--order": index,
          }}
        />
      ))}
      {arrived.map((move, index) => {
        const place = spots?.[index] ?? {
          ...tagPlacement(move.after.position),
          compact: false,
          markOnly: false,
          hidden: false,
        };
        return place.hidden ? null : (
          <div
            key={`tag-${move.class_name}-${move.after.box}-${index}`}
            className="absolute"
            style={{
              ...boxStyle(move.after.position),
              "--move-ink": classColor(move.class_name),
              "--order": index,
            }}
          >
            <span
              className={cn(
                "move-mark-tag console-label absolute whitespace-nowrap",
                {
                  above: "bottom-full mb-4",
                  below: "top-full mt-4",
                  inside: "top-1",
                }[place.vertical],
                // Whole class names, so Tailwind finds them in the source.
                place.vertical === "above"
                  ? place.alignRight
                    ? "right-0 origin-bottom-right"
                    : "left-0 origin-bottom-left"
                  : place.alignRight
                    ? "right-0 origin-top-right"
                    : "left-0 origin-top-left",
              )}
              style={{ scale: badgeScale }}
            >
              {place.markOnly
                ? "↝"
                : place.compact
                  ? shortTagText(move)
                  : tagText(move)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The moves into this photo in words, for the caption under it. On the 3D
 * counter, pass the photo's boxes as `counter`: a trail it cannot draw there
 * (lib/moves.ts `trailOnCounter`) is then said to be not drawn.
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
  const parts = arrived.map((move) => {
    const trail = byMove.get(moveKey(move));
    const from = regionLabel(regionOf(move.before.position));
    const base = `the ${move.class_name} from the ${from} of photo ${move.before.photo_index + 1} (${moveShare(move.distance_long_sides)} of the photo’s long side away)`;
    if (!ready) return base;
    if (trail?.from_box) {
      if (counter === null || trailOnCounter(trail, counter) !== null)
        return base;
      return `${base}; where it stood is outside this photo's view, so it is not drawn`;
    }
    if (trails === null)
      return `${base}; where it stood could not be loaded, so it is not drawn`;
    if (trail?.lined_up === "photo_unavailable")
      return `${base}; its earlier photo is not on this machine, so where it stood is not drawn`;
    return `${base}; the two photos could not be lined up, so where it stood is not drawn`;
  });
  const first = arrived[0];
  return `Moved here ${formatInterval(first.before.photo.captured_at, first.after.photo.captured_at)}: ${parts.join("; ")}.`;
}
