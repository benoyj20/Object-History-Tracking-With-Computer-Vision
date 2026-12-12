"use client";

import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  FULL_SIZE_FROM_SCALE,
  NO_ZOOM,
  ZOOM_STEP,
  isZoomed,
  panBy,
  zoomAt,
  type ZoomView,
} from "@/lib/zoom";
import { cn } from "@/lib/utils";

/*
 * A photo in a fixed-aspect frame that can be zoomed and panned: buttons,
 * Ctrl/⌘ + wheel or a trackpad pinch, a two-finger pinch on touch screens,
 * double-click, and dragging once zoomed. Plain wheel scrolling still scrolls
 * the page. The overlay (the boxes) sits in the same transformed layer, so it
 * stays on the objects. Past FULL_SIZE_FROM_SCALE the full-size photo is
 * loaded over the 1280 px one, so zooming in shows real detail. `plain` shows
 * the photo as it is, for when the boxes are removed: no fade in and no scan line.
 * On a touch screen, a sideways swipe across the photo at 1× calls `onSwipe`
 * (the page steps to the next or previous photo); vertical swipes still
 * scroll the page, which the browser handles (`touch-pan-y`).
 */

/** A swipe must cross this many CSS px sideways... */
const SWIPE_MIN_PX = 48;
/** ...mostly sideways (|dx| at least this many times |dy|)... */
const SWIPE_SIDEWAYS_RATIO = 1.5;
/** ...and within this time, so a slow drag is not taken for one. */
const SWIPE_MAX_MS = 800;

type ViewUpdate = (update: (view: ZoomView) => ZoomView) => void;

export function ZoomablePhoto({
  aspect,
  src,
  fullSrc,
  width,
  height,
  view,
  onView,
  overlay,
  fallback,
  dimmed,
  plain = false,
  onSwipe,
}: {
  aspect: string;
  /** The 1280 px photo, or null when there is none to show. */
  src: string | null;
  fullSrc: string | null;
  width: number;
  height: number;
  view: ZoomView;
  onView: ViewUpdate;
  /** Drawn over the photo, inside the zoomed layer; given the badge scale. */
  overlay: (badgeScale: number) => ReactNode;
  /** Shown instead of the photo when it cannot be loaded. */
  fallback: ReactNode;
  dimmed: boolean;
  plain?: boolean;
  /** A sideways touch swipe at 1×: 1 for the next photo, -1 for the previous. */
  onSwipe?: (step: 1 | -1) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const swipe = useRef<{ id: number; x: number; y: number; at: number } | null>(
    null,
  );
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [fullLoaded, setFullLoaded] = useState<string | null>(null);
  const zoomed = isZoomed(view);
  // Back at 1×, "Zoom out" and "Reset" go away; if one of them had focus,
  // it moves to "Zoom in" rather than falling to the page. (A removed button
  // fires no blur, so `focusInPanel` still says where focus was.)
  const zoomIn = useRef<HTMLButtonElement>(null);
  const focusInPanel = useRef(false);
  useEffect(() => {
    if (zoomed || !focusInPanel.current) return;
    const active = document.activeElement;
    if (active === null || active === document.body) zoomIn.current?.focus();
  }, [zoomed]);
  const wantFull = fullSrc !== null && view.scale >= FULL_SIZE_FROM_SCALE;
  const shown = src !== null && failedSrc !== src;

  // React's wheel listener is passive, so it cannot stop the page scrolling.
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    function onWheel(event: WheelEvent) {
      if (!(event.ctrlKey || event.metaKey) || !element) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const focus = {
        x: (event.clientX - rect.left) / rect.width,
        y: (event.clientY - rect.top) / rect.height,
      };
      onView((current) =>
        zoomAt(current, Math.exp(-event.deltaY * 0.01), focus),
      );
    }
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [onView]);

  function fraction(event: { clientX: number; clientY: number }) {
    const rect = frame.current?.getBoundingClientRect();
    if (!rect) return { x: 0.5, y: 0.5 };
    return {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    };
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    pointers.current.set(event.pointerId, fraction(event));
    swipe.current =
      event.pointerType === "touch" && !zoomed && pointers.current.size === 1
        ? {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            at: event.timeStamp,
          }
        : null;
    if (zoomed || pointers.current.size > 1) {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    const now = fraction(event);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const other = a === previous ? b : a;
      const before = Math.hypot(previous.x - other.x, previous.y - other.y);
      const after = Math.hypot(now.x - other.x, now.y - other.y);
      if (before > 0.01) {
        const focus = { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 };
        onView((current) => zoomAt(current, after / before, focus));
      }
    } else if (zoomed) {
      onView((current) =>
        panBy(current, now.x - previous.x, now.y - previous.y),
      );
    }
    pointers.current.set(event.pointerId, now);
  }

  function onPointerEnd(event: PointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    const start = swipe.current;
    if (start === null || start.id !== event.pointerId) return;
    swipe.current = null;
    // A cancelled pointer is the browser taking over (a vertical scroll).
    if (event.type !== "pointerup" || !onSwipe) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (
      Math.abs(dx) >= SWIPE_MIN_PX &&
      Math.abs(dx) >= SWIPE_SIDEWAYS_RATIO * Math.abs(dy) &&
      event.timeStamp - start.at <= SWIPE_MAX_MS
    )
      // Swiping left brings the next photo in, as in a photo viewer.
      onSwipe(dx < 0 ? 1 : -1);
  }

  return (
    <div
      ref={frame}
      className={cn(
        "stage-frame relative w-full overflow-hidden rounded-[2px] border border-rule-strong bg-sunken shadow-[0_24px_48px_-28px_var(--glow)] transition-opacity duration-200 select-none",
        dimmed && "opacity-70",
        zoomed
          ? "cursor-grab touch-none active:cursor-grabbing"
          : "touch-pan-y",
      )}
      style={{ aspectRatio: aspect }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onDoubleClick={(event) => {
        const focus = fraction(event);
        onView((current) =>
          isZoomed(current) ? NO_ZOOM : zoomAt(current, 2.5, focus),
        );
      }}
    >
      <div
        className="absolute inset-0 origin-top-left"
        style={{
          transform: `translate(${view.x * 100}%, ${view.y * 100}%) scale(${view.scale})`,
        }}
      >
        {shown ? (
          <>
            {/* Plain <img>: the service already resizes, and next/image refuses
                local addresses by default in Next 16. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              key={src}
              src={src}
              width={width}
              height={height}
              alt=""
              draggable={false}
              className={cn(
                "absolute inset-0 size-full object-cover",
                !plain && "enter-photo",
              )}
              onError={() => setFailedSrc(src)}
            />
            {wantFull ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={fullSrc}
                src={fullSrc}
                width={width}
                height={height}
                alt=""
                draggable={false}
                decoding="async"
                className={cn(
                  "absolute inset-0 size-full object-cover transition-opacity duration-300",
                  fullLoaded === fullSrc ? "opacity-100" : "opacity-0",
                )}
                onLoad={() => setFullLoaded(fullSrc)}
              />
            ) : null}
          </>
        ) : (
          <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-graphite">
            {fallback}
          </div>
        )}
        {overlay(1 / view.scale)}
      </div>
      {/* One scan line over each newly shown photo (motion allowed only):
          keyed by the photo, so it plays once per photo and never loops.
          The photo itself is never tinted. */}
      {shown && !plain ? (
        <span key={`scan-${src}`} aria-hidden="true" className="scan-once" />
      ) : null}

      <div
        className={cn(
          "absolute right-2 bottom-2 flex items-center gap-1 rounded-[2px] border border-rule-strong bg-surface/90 backdrop-blur-sm",
          zoomed && "p-1",
        )}
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onFocus={() => {
          focusInPanel.current = true;
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            focusInPanel.current = false;
        }}
      >
        {/* At 1× only "+" shows, so the panel hides as little of the photo
            as it can; each control keeps its slot, so zooming in keeps focus
            on "+". */}
        {zoomed ? (
          <ZoomButton
            label="Zoom out"
            shortcut="−"
            disabled={false}
            onClick={() => onView((current) => zoomAt(current, 1 / ZOOM_STEP))}
          >
            −
          </ZoomButton>
        ) : null}
        <span
          className={cn(
            "text-center text-xs font-medium text-ink tabular",
            zoomed ? "min-w-12" : "sr-only",
          )}
          aria-live="polite"
        >
          {`${view.scale.toFixed(1)}×`}
        </span>
        <ZoomButton
          ref={zoomIn}
          label="Zoom in"
          shortcut="+"
          disabled={view.scale >= 5.999}
          onClick={() => onView((current) => zoomAt(current, ZOOM_STEP))}
        >
          +
        </ZoomButton>
        {zoomed ? (
          <button
            type="button"
            onClick={() => onView(() => NO_ZOOM)}
            title="Reset zoom (0)"
            className="min-h-11 rounded-[3px] px-3 text-xs font-medium text-ink hover:bg-sunken"
          >
            Reset
          </button>
        ) : null}
      </div>
      {wantFull && fullLoaded !== fullSrc && shown ? (
        <p className="absolute top-2 left-2 rounded-full bg-surface/90 px-3 py-1 text-xs text-graphite">
          Loading full size…
        </p>
      ) : null}
    </div>
  );
}

function ZoomButton({
  ref,
  label,
  shortcut,
  disabled,
  onClick,
  children,
}: {
  ref?: Ref<HTMLButtonElement>;
  label: string;
  /** The key that does the same, said in the tooltip. */
  shortcut: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={`${label} (${shortcut})`}
      disabled={disabled}
      onClick={onClick}
      className="flex size-11 items-center justify-center rounded-full text-lg font-medium text-ink hover:bg-sunken disabled:opacity-35"
    >
      <span aria-hidden="true">{children}</span>
    </button>
  );
}
