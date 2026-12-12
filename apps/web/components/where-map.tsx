"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { classColor } from "@/components/class-glyph";
import {
  clusterLabels,
  LABEL_NUMBER_PX,
  LABEL_RING_PX,
  LABELS_PER_ROW,
  type Density,
  type FramedMove,
  type Grid,
} from "@/lib/heatmap";
import { arcPath } from "@/lib/moves";
import { cn } from "@/lib/utils";

/*
 * The Where tab's drawing: one class's density over the session's first
 * photo, with its moves as numbered arrows, and the same drawing enlarged in
 * a dialog. Both are decorative for screen readers; the tab's sentences and
 * list of moves say the same in words.
 */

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
/** Within this share of the map's edge a number badge is anchored to the edge, not centred. */
const LABEL_EDGE = 0.06;

const closeClass =
  "inline-flex min-h-11 shrink-0 items-center gap-2 rounded-[3px] border border-rule bg-surface px-3 text-sm font-medium text-ink hover:border-rule-strong";

/**
 * The density drawing with the class's moves over it: arrows (the picked-out
 * ones at full strength), numbered badges merged where they would overlap at
 * the size it is shown, and numbers that open their photos. Decorative for
 * screen readers: the sentences and the list of moves say the same.
 */
export function WhereMap({
  idPrefix,
  aspect,
  imageSrc,
  onImageError,
  density,
  grid,
  shown,
  traced,
  active,
  onHover,
  onSelect,
}: {
  idPrefix: string;
  aspect: number;
  imageSrc: string | null;
  onImageError: () => void;
  density: Density;
  grid: Grid;
  shown: string;
  /** The moves to draw; null draws none (switched off or not framed). */
  traced: { paths: FramedMove[] } | null;
  active: ReadonlySet<string>;
  onHover: (key: string | null) => void;
  onSelect: ((index: number) => void) | undefined;
}) {
  const drawable = traced !== null && traced.paths.length > 0;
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
  const filterId = `${idPrefix}-blur`;
  const markerId = `${idPrefix}-move-head`;
  // Arrows are drawn in a frame of the photo's shape, so they keep their angles.
  const frameWidth = 100 * aspect;
  return (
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
      {drawable ? (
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
      {drawable
        ? labels.map((label) => (
            <span
              key={`number-${traced.paths[label.members[0]].key}`}
              className={cn(
                "absolute flex flex-wrap items-center justify-center rounded-[10px] border-2 bg-stone text-[11px] font-semibold text-ink tabular",
                // Centred on the spot, but kept inside the map near an edge,
                // where centring would cut the number in half.
                label.x < LABEL_EDGE
                  ? "translate-x-0"
                  : label.x > 1 - LABEL_EDGE
                    ? "-translate-x-full"
                    : "-translate-x-1/2",
                label.y < LABEL_EDGE
                  ? "translate-y-0"
                  : label.y > 1 - LABEL_EDGE
                    ? "-translate-y-full"
                    : "-translate-y-1/2",
              )}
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
                    onPointerEnter={() => onHover(path.key)}
                    onPointerLeave={() => onHover(null)}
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
  );
}

/**
 * "Enlarge map": the map again in a modal dialog, as large as the window
 * allows while the whole map stays in view, for sessions whose numbers
 * crowd the panel. Escape, Close or a click outside closes it; focus goes
 * back to the button.
 */
export function EnlargedMap({
  title,
  aspect,
  open,
  onOpenChange,
  children,
}: {
  title: string;
  aspect: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        onClick={() => onOpenChange(true)}
        // Only where the map sits in the narrow side panel; below lg it is
        // already as wide as the page.
        className="hidden min-h-11 self-start text-sm font-medium text-ink underline underline-offset-4 lg:inline-block"
      >
        Enlarge map
      </button>
      <dialog
        ref={dialogRef}
        onClose={() => {
          onOpenChange(false);
          triggerRef.current?.focus();
        }}
        // A click on the dialog element itself is a click on the backdrop.
        onClick={(event) => {
          if (event.target === event.currentTarget) onOpenChange(false);
        }}
        aria-labelledby={titleId}
        className="m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-6xl overflow-y-auto overscroll-contain rounded-[3px] border border-rule bg-surface p-0 text-ink shadow-float backdrop:bg-black/60"
      >
        {open ? (
          <div className="flex flex-col gap-4 p-4 sm:p-6">
            <header className="flex items-start justify-between gap-4">
              <h2
                id={titleId}
                className="font-display text-2xl font-bold text-ink"
              >
                {title}
              </h2>
              <button
                type="button"
                className={closeClass}
                onClick={() => onOpenChange(false)}
              >
                Close
              </button>
            </header>
            {/* As wide as fits, but never taller than the window. */}
            <div
              className="mx-auto w-full"
              style={{ maxWidth: `calc((100dvh - 12rem) * ${aspect})` }}
            >
              {children}
            </div>
            <p className="text-sm text-graphite">
              Point at a number to pick out its move; click it to open the photo
              the move arrived in.
            </p>
          </div>
        ) : null}
      </dialog>
    </>
  );
}
