"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ClassGlyph, classColor } from "@/components/class-glyph";
import { PanelHeading } from "@/components/panel-heading";
import {
  classDensity,
  classesIn,
  clusterLabels,
  LABEL_NUMBER_PX,
  LABEL_RING_PX,
  LABELS_PER_ROW,
  describeLeftOut,
  describePlacement,
  framePhotos,
  framedMoves,
  gridFor,
  type FramedMove,
  placementSummary,
  type DensityMode,
} from "@/lib/heatmap";
import {
  capitalise,
  classPlural,
  dayAndZone,
  formatClock,
  formatInterval,
} from "@/lib/format";
import { arcPath, movePath, type SessionMoves } from "@/lib/moves";
import { photoUrl } from "@/lib/params";
import { problemSchema, type PhotoRef } from "@/lib/schemas";
import {
  sessionBoxesSchema,
  sessionBoxesUrl,
  type SessionBoxes,
} from "@/lib/session-boxes";
import { cn } from "@/lib/utils";

/*
 * Where each class's boxes sat across the session, as a density drawn over
 * the session's first photo, one class at a time. It is the console's Where
 * tab, which mounts it the first time the tab is opened, so the boxes are
 * fetched only then. "Correct for camera movement" asks the service
 * to map every photo's boxes into the first photo's frame; photos it could
 * not align are left out and said so. The class's recorded moves can be
 * drawn over it, each from where the object stood to where it went, in the
 * same frame. The drawing is aria-hidden; the sentences under it say the
 * same in words.
 */

type Loaded =
  { kind: "ok"; data: SessionBoxes } | { kind: "error"; message: string };

/** Cells fainter than this are not drawn, so the photo shows through. */
const MIN_DRAWN_DENSITY = 0.03;
/** Arrows after this many draw together, so a busy class does not take long. */
const MAX_STAGGERED_MOVES = 6;
/** The densest cell's opacity; below 1 so the photo stays readable under it. */
const MAX_FILL_OPACITY = 0.8;
/** Arrows other than the picked-out ones stay visible, but faint. */
const DIMMED_MOVE_OPACITY = 0.25;
/** Number badges without a picked-out move: still readable, see-through. */
const DIMMED_LABEL_OPACITY = 0.45;

const toggleClass =
  "inline-flex min-h-11 items-center gap-2 rounded-[3px] border border-rule bg-surface px-3 text-sm font-medium text-ink hover:border-rule-strong";

export interface PlacementHeatmapProps {
  sessionId: string;
  /** The session's first photo, drawn under the density. */
  firstPhoto: PhotoRef;
  /**
   * Draw the first photo under the density; false (or a photo that fails to
   * load) shows a plain counter-coloured background instead.
   */
  showImage?: boolean;
  /** `areas` accumulates box footprints, `centres` box centres. */
  mode?: DensityMode;
  /** The session's recorded moves; null when they could not be loaded. */
  moves?: SessionMoves | null;
  /** The photo on screen, so its move is marked in the list. */
  index?: number;
  /** Opens a session photo by index; without it the move list is text. */
  onSelect?: (index: number) => void;
  /**
   * The class to map, when the parent shares the choice with other views;
   * null maps the commonest. Without `onPick` the map keeps its own choice.
   */
  picked?: string | null;
  onPick?: (className: string) => void;
  /** Told the class the map shows, or null while it shows none. */
  onShownChange?: (className: string | null) => void;
  className?: string;
}

export function PlacementHeatmap({
  sessionId,
  firstPhoto,
  showImage = true,
  mode = "areas",
  moves = null,
  index,
  onSelect,
  picked: sharedPick = null,
  onPick,
  onShownChange,
  className,
}: PlacementHeatmapProps) {
  // On by default: without it, a camera that moved between photos smears
  // each spot across the frame and no move can be drawn.
  const [aligned, setAligned] = useState(true);
  const [results, setResults] = useState<ReadonlyMap<string, Loaded>>(
    () => new Map(),
  );
  const [ownPick, setOwnPick] = useState<string | null>(null);
  const picked = onPick ? sharedPick : ownPick;
  const pick = onPick ?? setOwnPick;
  const [imageFailed, setImageFailed] = useState(false);
  const ids = useId();
  const alignBox = useRef<HTMLInputElement>(null);

  const key = `${sessionId}|${aligned}`;
  const result = results.get(key);
  const needed = result === undefined;

  useEffect(() => {
    if (!needed) return;
    const controller = new AbortController();
    const remember = (loaded: Loaded) =>
      setResults((current) => new Map(current).set(key, loaded));
    fetch(sessionBoxesUrl(sessionId, aligned), { signal: controller.signal })
      .then(async (response) => {
        const body: unknown = await response.json();
        if (controller.signal.aborted) return;
        const parsed = sessionBoxesSchema.safeParse(body);
        if (response.ok && parsed.success) {
          remember({ kind: "ok", data: parsed.data });
          return;
        }
        const problem = problemSchema.safeParse(body);
        remember({
          kind: "error",
          message: problem.success
            ? problem.data.detail
            : "The boxes could not be loaded.",
        });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          remember({
            kind: "error",
            message: "The history service could not be reached.",
          });
      });
    return () => controller.abort();
  }, [needed, key, sessionId, aligned]);

  function retry() {
    setResults((current) => {
      const next = new Map(current);
      next.delete(key);
      return next;
    });
  }

  return (
    <section
      aria-labelledby={`${ids}-heading`}
      className={cn("flex flex-col gap-4", className)}
    >
      <PanelHeading
        id={`${ids}-heading`}
        context={`Across the session · over photo 1`}
        title="Where things sit"
        hint="Where the detector's boxes of one class fell across every photo, drawn over the first photo. Darker means more boxes covered that spot."
      />
      <div className="flex flex-col gap-3">
        <label className="flex min-h-11 items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            className="size-5 accent-[var(--ink)]"
            ref={alignBox}
            checked={aligned}
            onChange={(event) => setAligned(event.target.checked)}
          />
          Correct for camera movement
        </label>
        {result === undefined ? (
          <p className="text-sm text-graphite" aria-live="polite">
            Loading boxes…
          </p>
        ) : result.kind === "error" ? (
          <p
            role="alert"
            className="rounded-[3px] border border-danger/50 bg-surface px-4 py-3 text-sm text-ink"
          >
            {result.message}{" "}
            <button
              type="button"
              className="min-h-11 font-medium underline underline-offset-4"
              onClick={retry}
            >
              Try again
            </button>
          </p>
        ) : (
          <HeatmapView
            data={result.data}
            imageSrc={
              showImage && !imageFailed
                ? photoUrl(firstPhoto.photo_id, 640)
                : null
            }
            onImageError={() => setImageFailed(true)}
            mode={mode}
            moves={moves}
            picked={picked}
            onPick={pick}
            onShownChange={onShownChange}
            index={index}
            onSelect={onSelect}
            onAlign={() => {
              setAligned(true);
              // The button that called this goes away; keep focus nearby.
              alignBox.current?.focus();
            }}
            idPrefix={ids}
          />
        )}
      </div>
    </section>
  );
}

function HeatmapView({
  data,
  imageSrc,
  onImageError,
  mode,
  moves,
  picked,
  onPick,
  onShownChange,
  index,
  onSelect,
  onAlign,
  idPrefix,
}: {
  data: SessionBoxes;
  imageSrc: string | null;
  onImageError: () => void;
  mode: DensityMode;
  moves: SessionMoves | null;
  picked: string | null;
  onPick: (className: string) => void;
  onShownChange: ((className: string | null) => void) | undefined;
  index: number | undefined;
  onSelect: ((index: number) => void) | undefined;
  /** Turns camera correction on. */
  onAlign: () => void;
  idPrefix: string;
}) {
  const framing = useMemo(() => framePhotos(data), [data]);
  // Commonest first: the class shown until one is picked.
  const classes = useMemo(() => classesIn(framing, data), [framing, data]);
  // The buttons go by name, like the Moves tab's, so a class keeps its place.
  const byName = useMemo(
    () => [...classes].sort((a, b) => a.localeCompare(b)),
    [classes],
  );
  const first = data.photos[0];
  const aspect =
    first.width_px > 0 && first.height_px > 0
      ? first.width_px / first.height_px
      : 4 / 3;
  const grid = useMemo(() => gridFor(aspect), [aspect]);
  const shown =
    picked !== null && classes.includes(picked) ? picked : classes[0];
  const density = useMemo(
    () =>
      shown === undefined ? null : classDensity(framing, shown, grid, mode),
    [framing, shown, grid, mode],
  );
  useEffect(() => {
    onShownChange?.(shown ?? null);
    return () => onShownChange?.(null);
  }, [shown, onShownChange]);
  const [showMoves, setShowMoves] = useState(true);
  // The move a pointer or focus is on in the list or on the map.
  const [hovered, setHovered] = useState<string | null>(null);
  // A new photo drops it: a focused row that the step unmounts fires no blur.
  const [hoveredAt, setHoveredAt] = useState(index);
  if (hoveredAt !== index) {
    setHoveredAt(index);
    setHovered(null);
  }
  const recorded = moves?.status === "recorded" ? moves.moves : null;
  // Arrows only in the first photo's frame: without camera correction each
  // end would be where its own photo saw it, and a camera that moved between
  // the two would turn the arrow.
  const traced = useMemo(
    () =>
      recorded === null || shown === undefined || !framing.aligned
        ? null
        : framedMoves(framing, recorded, shown),
    [framing, recorded, shown],
  );
  const classMoves =
    recorded === null || shown === undefined
      ? null
      : recorded.filter((move) => move.class_name === shown).length;
  const drawable = showMoves && traced !== null && traced.paths.length > 0;
  // The moves to pick out: the one under the pointer or focus, otherwise
  // those that arrived in the photo on screen. The rest are dimmed.
  const active = useMemo(() => {
    const paths = traced?.paths ?? [];
    const pointed = paths.filter((path) => path.key === hovered);
    if (pointed.length > 0) return new Set(pointed.map((path) => path.key));
    return new Set(
      paths
        .filter((path) => path.move.after.photo_index === index)
        .map((path) => path.key),
    );
  }, [traced, hovered, index]);
  // The map's size on screen, so numbers are merged only where their
  // badges would really cover each other.
  const mapRef = useRef<HTMLDivElement>(null);
  const [mapSize, setMapSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const observer = new ResizeObserver(([entry]) =>
      setMapSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      }),
    );
    observer.observe(map);
    return () => observer.disconnect();
  }, []);
  const labels = useMemo(
    () =>
      traced === null || mapSize === null
        ? []
        : clusterLabels(
            traced.paths.map((path) => path.from),
            mapSize,
          ),
    [traced, mapSize],
  );
  const leftOut = describeLeftOut(framing);
  const filterId = `${idPrefix}-blur`;
  const pickerLabel = `${idPrefix}-classes`;
  const markerId = `${idPrefix}-move-head`;
  // Arrows are drawn in a frame of the photo's shape, so they keep their angles.
  const frameWidth = 100 * aspect;

  return (
    <div className="flex flex-col gap-3">
      {classes.length > 0 ? (
        <div
          role="group"
          aria-labelledby={pickerLabel}
          className="flex flex-wrap items-center gap-2"
        >
          <span id={pickerLabel} className="text-sm text-graphite">
            Class:
          </span>
          {byName.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === shown}
              className={cn(
                toggleClass,
                name === shown && "border-ink bg-sunken font-semibold",
              )}
              onClick={() => onPick(name)}
            >
              <ClassGlyph variant="pencil" name={name} />
              {name}
            </button>
          ))}
        </div>
      ) : null}

      {traced !== null && traced.paths.length > 0 ? (
        <label className="flex min-h-11 items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            className="size-5 accent-[var(--ink)]"
            checked={showMoves}
            onChange={(event) => setShowMoves(event.target.checked)}
          />
          Draw where {shown === undefined ? "it" : classPlural(shown)} moved
        </label>
      ) : null}

      <div
        ref={mapRef}
        aria-hidden="true"
        className="relative w-full overflow-hidden rounded-[3px] border border-rule bg-sunken"
        style={{ aspectRatio: `${aspect}` }}
      >
        {imageSrc !== null ? (
          // eslint-disable-next-line @next/next/no-img-element -- served by our own relay, already resized
          <img
            src={imageSrc}
            alt=""
            className="absolute inset-0 size-full object-cover opacity-55 grayscale"
            onError={onImageError}
          />
        ) : null}
        {density !== null && shown !== undefined ? (
          <svg
            className="absolute inset-0 size-full"
            viewBox={`0 0 ${grid.columns} ${grid.rows}`}
            preserveAspectRatio="none"
          >
            <defs>
              <filter id={filterId} x="-5%" y="-5%" width="110%" height="110%">
                <feGaussianBlur stdDeviation="0.5" />
              </filter>
            </defs>
            <g filter={`url(#${filterId})`} fill={classColor(shown)}>
              {density.values.map((value, cell) =>
                value < MIN_DRAWN_DENSITY ? null : (
                  <rect
                    key={cell}
                    x={cell % grid.columns}
                    y={Math.floor(cell / grid.columns)}
                    width={1.02}
                    height={1.02}
                    fillOpacity={value * MAX_FILL_OPACITY}
                  />
                ),
              )}
            </g>
          </svg>
        ) : null}
        {drawable && shown ? (
          <svg
            className="absolute inset-0 size-full"
            viewBox={`0 0 ${frameWidth} 100`}
            preserveAspectRatio="none"
          >
            <defs>
              <marker
                id={markerId}
                viewBox="0 0 10 10"
                refX="7"
                refY="5"
                markerWidth="5"
                markerHeight="5"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill={classColor(shown)} />
              </marker>
            </defs>
            {traced.paths.map((path, order) => {
              const d = arcPath(
                { x: path.from.x * frameWidth, y: path.from.y * 100 },
                { x: path.to.x * frameWidth, y: path.to.y * 100 },
              );
              return (
                <g
                  key={path.key}
                  className="move-trail"
                  // Staggered like the photo's trails, but never for long.
                  style={{
                    "--order": Math.min(order, MAX_STAGGERED_MOVES),
                    opacity:
                      active.size > 0 && !active.has(path.key)
                        ? DIMMED_MOVE_OPACITY
                        : undefined,
                  }}
                >
                  <path
                    d={d}
                    className="move-arrow-halo"
                    fill="none"
                    strokeWidth={5}
                    vectorEffect="non-scaling-stroke"
                    strokeLinecap="round"
                  />
                  <path
                    d={d}
                    className="move-arrow"
                    pathLength={1}
                    fill="none"
                    stroke={classColor(shown)}
                    strokeWidth={2.5}
                    vectorEffect="non-scaling-stroke"
                    strokeLinecap="round"
                    markerEnd={`url(#${markerId})`}
                  />
                  <circle
                    className="move-origin"
                    cx={path.from.x * frameWidth}
                    cy={path.from.y * 100}
                    r={1}
                    fill={classColor(shown)}
                  />
                </g>
              );
            })}
          </svg>
        ) : null}
        {/* Each arrow's number on the spot it left, matching the list below;
            numbers that would cover each other share one badge. A click
            opens the photo the move arrived in; keyboards and screen
            readers use the list, which says the same. */}
        {drawable && shown
          ? labels.map((label) => (
              <span
                key={`number-${traced.paths[label.members[0]].key}`}
                className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-wrap items-center justify-center rounded-[10px] border-2 bg-stone text-[11px] font-semibold text-ink tabular"
                style={{
                  maxWidth: LABELS_PER_ROW * LABEL_NUMBER_PX + LABEL_RING_PX,
                  left: `${label.x * 100}%`,
                  top: `${label.y * 100}%`,
                  // Theme colours keep the number readable; the ring is the class.
                  borderColor: classColor(shown),
                  // Faded like the arrows, so the picked one shows through.
                  opacity:
                    active.size > 0 &&
                    !label.members.some((member) =>
                      active.has(traced.paths[member].key),
                    )
                      ? DIMMED_LABEL_OPACITY
                      : undefined,
                }}
              >
                {label.members.map((member) => {
                  const path = traced.paths[member];
                  const numberClass = cn(
                    "flex h-4 items-center justify-center rounded-full",
                    active.has(path.key) && "bg-ink text-surface",
                  );
                  const width = { width: LABEL_NUMBER_PX };
                  return onSelect ? (
                    <button
                      key={path.key}
                      style={width}
                      type="button"
                      tabIndex={-1}
                      className={cn(numberClass, "cursor-pointer")}
                      // A click opens the photo without moving focus into
                      // this aria-hidden drawing.
                      onMouseDown={(event) => event.preventDefault()}
                      onPointerEnter={() => setHovered(path.key)}
                      onPointerLeave={() => setHovered(null)}
                      onClick={() => onSelect(path.move.after.photo_index)}
                    >
                      {member + 1}
                    </button>
                  ) : (
                    <span key={path.key} className={numberClass} style={width}>
                      {member + 1}
                    </span>
                  );
                })}
              </span>
            ))
          : null}
      </div>

      <div className="flex flex-col gap-1 text-sm text-ink">
        {/* Only the sentences are live, so switching class reads them, not
            the list of moves and its buttons. */}
        <div className="flex flex-col gap-1" aria-live="polite">
          {shown !== undefined ? (
            <p>{describePlacement(placementSummary(framing, shown))}</p>
          ) : (
            <p>
              {framing.photos.length === 0
                ? "No photo could be placed in the first photo's frame."
                : "The detector found no objects in these photos."}
            </p>
          )}
          {shown !== undefined ? (
            <MovesNote
              moves={moves}
              count={classMoves}
              traced={traced}
              shown={showMoves}
              className={shown}
              onAlign={onAlign}
            />
          ) : null}
        </div>
        {/* Kept when the arrows are switched off: it is the moves in words.
            Keyed by class, so "Show all" starts closed for each. */}
        {traced !== null && traced.paths.length > 0 ? (
          <MoveKey
            key={shown}
            paths={traced.paths}
            index={index}
            onSelect={onSelect}
            onHover={setHovered}
          />
        ) : null}
        {leftOut.map((note) => (
          <p key={note} className="text-graphite">
            {note}
          </p>
        ))}
        <p className="text-xs text-graphite">
          {data.aligned
            ? `Positions are in the frame of photo 1, after correcting each photo for camera movement estimated from its boxes.`
            : "Positions are where each photo saw them; if the camera moved between photos, the same spot on the counter can appear in different places."}{" "}
          Regions are thirds of the image across and down, in image directions.
        </p>
      </div>
    </div>
  );
}

/** What the drawn moves are, or why none are drawn, in words. */
function MovesNote({
  moves,
  count,
  traced,
  shown,
  className,
  onAlign,
}: {
  moves: SessionMoves | null;
  /** The class's recorded moves; null when not recorded or not loaded. */
  count: number | null;
  /** The moves in the first photo's frame; null without camera correction. */
  traced: ReturnType<typeof framedMoves> | null;
  /** Whether the arrows are switched on. */
  shown: boolean;
  className: string;
  onAlign: () => void;
}) {
  if (moves === null || count === null) {
    return moves?.status === "not_recorded" ? (
      <p className="text-graphite">Moves were not recorded for this session.</p>
    ) : null;
  }
  if (count === 0)
    return (
      <p className="text-graphite">
        No {className} move was recorded between photos that could be lined up.
      </p>
    );
  const moved = `${capitalise(classPlural(className))} moved ${count === 1 ? "once" : `${count} times`}.`;
  if (traced === null)
    return (
      <p>
        {moved}{" "}
        <button
          type="button"
          className="min-h-11 font-medium underline underline-offset-4"
          onClick={onAlign}
        >
          Correct for camera movement to draw where
        </button>
        <span className="text-graphite">
          {" "}
          (an arrow needs both of its photos in one frame).
        </span>
      </p>
    );
  let drawn: string;
  if (traced.paths.length === 0)
    drawn =
      "None can be drawn: a photo at one end of each could not be placed in this frame.";
  else if (!shown) drawn = "Their arrows are switched off.";
  else if (traced.leftOut > 0)
    drawn = `${traced.paths.length} of them are drawn; ${traced.leftOut} ${traced.leftOut === 1 ? "is" : "are"} not, because a photo at one end could not be placed in this frame.`;
  else
    drawn =
      count === 1
        ? "The arrow runs from where it stood to where it went."
        : "Each arrow runs from where one stood to where it went.";
  return <p>{`${moved} ${drawn}`}</p>;
}

/** At most this many numbered moves show before "Show all". */
const MOVE_KEY_SHOWN = 8;

/** The numbered arrows in words: when each move happened and where it went. */
function MoveKey({
  paths,
  index,
  onSelect,
  onHover,
}: {
  paths: FramedMove[];
  index: number | undefined;
  onSelect: ((index: number) => void) | undefined;
  /** The move under the pointer or focus, to pick out on the map. */
  onHover: (key: string | null) => void;
}) {
  const [all, setAll] = useState(false);
  // The first few, and always a move into the photo on screen, so a number
  // clicked on the map has its line here.
  const shown = paths
    .map((path, order) => ({ path, order }))
    .filter(
      ({ path, order }) =>
        all || order < MOVE_KEY_SHOWN || path.move.after.photo_index === index,
    );
  const ends = (path: FramedMove) =>
    [
      path.move.before.photo.captured_at,
      path.move.after.photo.captured_at,
    ] as const;
  // Said once when both ends of every move share one day and UTC offset;
  // otherwise (a clock change, a session past midnight) each line says its
  // own, so no time is shown in another time's zone.
  const days = new Set(
    paths.flatMap((path) => ends(path).map((end) => dayAndZone(end, end))),
  );
  const sharedDay = days.size === 1 ? [...days][0] : null;
  return (
    <div className="flex flex-col gap-1">
      {sharedDay ? (
        <p className="text-graphite">
          Each happened between the two times shown, {sharedDay}:
        </p>
      ) : null}
      <ol className="flex flex-col gap-1 text-graphite">
        {shown.map(({ path, order }) => {
          const arrived = path.move.after.photo_index;
          const words = (
            <>
              <span className="w-5 shrink-0 text-right font-semibold text-ink tabular">
                {order + 1}.
              </span>
              <span className="min-w-0 break-words">
                {sharedDay
                  ? `${formatClock(ends(path)[0], true)} – ${formatClock(ends(path)[1], true)}`
                  : capitalise(formatInterval(...ends(path)))}{" "}
                (photo {path.move.before.photo_index + 1} →{" "}
                {path.move.after.photo_index + 1}): {movePath(path.move)}
              </span>
            </>
          );
          return (
            <li key={path.key}>
              {onSelect ? (
                // Opens the photo the move arrived in, like the Moves tab.
                <button
                  type="button"
                  className="flex min-h-11 w-full items-baseline gap-2 rounded-[3px] px-1 py-1.5 text-left hover:bg-sunken aria-[current=true]:bg-sunken"
                  aria-current={arrived === index ? "true" : undefined}
                  onClick={() => onSelect(arrived)}
                  onPointerEnter={() => onHover(path.key)}
                  onPointerLeave={() => onHover(null)}
                  onFocus={() => onHover(path.key)}
                  onBlur={() => onHover(null)}
                >
                  {words}
                </button>
              ) : (
                <span className="flex items-baseline gap-2">{words}</span>
              )}
            </li>
          );
        })}
      </ol>
      {paths.length > MOVE_KEY_SHOWN ? (
        <button
          type="button"
          className="min-h-11 self-start font-medium text-ink underline underline-offset-4"
          aria-expanded={all}
          onClick={() => setAll((open) => !open)}
        >
          {all ? "Show fewer moves" : `Show all ${paths.length} moves`}
        </button>
      ) : null}
    </div>
  );
}
