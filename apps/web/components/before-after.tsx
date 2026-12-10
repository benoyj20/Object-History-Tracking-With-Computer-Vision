"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMediaQuery } from "@/components/console/use-media-query";
import { clampShare, wipeIntroAt, wipeKey, WIPE_INTRO } from "@/lib/wipe";

/*
 * A change's two photos in one frame, wiped between with a divider: the photo
 * before on the left of it, this photo on the right. Drag anywhere in the
 * frame, or focus the divider and use the arrow keys (Shift for bigger steps,
 * Home and End for either photo). On opening, the divider sweeps once from
 * the right to the middle so the photo before is seen to give way; never
 * under reduced motion, and never again until it is opened again.
 *
 * `beforeLayer` and `afterLayer` are drawn over each photo and cut with it, so
 * a mark for what was taken away stays on the photo before and a mark for what
 * was put down on this one. Decorative layers; the caption says it in words.
 */

const MOTION_QUERY = "(prefers-reduced-motion: no-preference)";

export function BeforeAfter({
  aspect,
  beforeSrc,
  afterSrc,
  beforeLabel,
  afterLabel,
  beforeLayer = null,
  afterLayer = null,
}: {
  aspect: string;
  beforeSrc: string;
  afterSrc: string;
  /** "Before · 2:10 pm". */
  beforeLabel: string;
  afterLabel: string;
  beforeLayer?: ReactNode;
  afterLayer?: ReactNode;
}) {
  const motion = useMediaQuery(MOTION_QUERY);
  const frame = useRef<HTMLDivElement>(null);
  const [share, setShare] = useState<number>(
    motion ? WIPE_INTRO.fromShare : WIPE_INTRO.toShare,
  );
  const [failed, setFailed] = useState<"before" | "after" | null>(null);
  const dragging = useRef(false);
  const touched = useRef(false);

  // The one opening sweep, stopped as soon as the reader takes the divider.
  useEffect(() => {
    // It mounts on a click, on the client, so `motion` is already right and
    // the divider started where it should: mid-frame without motion.
    if (!motion) return;
    let raf = 0;
    const start = performance.now();
    const step = (now: number) => {
      if (touched.current) return;
      const elapsed = now - start;
      setShare(wipeIntroAt(elapsed));
      if (elapsed < WIPE_INTRO.ms) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [motion]);

  function shareAt(clientX: number): number {
    const rect = frame.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return share;
    return clampShare((clientX - rect.left) / rect.width);
  }

  function take(next: number) {
    touched.current = true;
    setShare(next);
  }

  const percent = Math.round(share * 100);
  return (
    <div className="flex flex-col gap-2">
      <div
        ref={frame}
        className="before-after stage-frame relative w-full touch-pan-y overflow-hidden rounded-[2px] border border-rule-strong bg-sunken select-none"
        style={{ aspectRatio: aspect }}
        onPointerDown={(event) => {
          if (event.pointerType === "mouse" && event.button !== 0) return;
          dragging.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          take(shareAt(event.clientX));
        }}
        onPointerMove={(event) => {
          if (dragging.current) take(shareAt(event.clientX));
        }}
        onPointerUp={() => (dragging.current = false)}
        onPointerCancel={() => (dragging.current = false)}
      >
        {/* Plain <img>: the service already resizes, and next/image refuses
            local addresses by default in Next 16. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={afterSrc}
          alt=""
          draggable={false}
          className="absolute inset-0 size-full object-cover"
          onError={() => setFailed("after")}
        />
        <div
          className="absolute inset-0"
          style={{ clipPath: `inset(0 0 0 ${share * 100}%)` }}
        >
          {afterLayer}
        </div>
        <div
          className="absolute inset-0"
          style={{ clipPath: `inset(0 ${(1 - share) * 100}% 0 0)` }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={beforeSrc}
            alt=""
            draggable={false}
            className="absolute inset-0 size-full object-cover"
            onError={() => setFailed("before")}
          />
          {beforeLayer}
        </div>
        <span
          aria-hidden="true"
          className="before-after-tag console-label absolute top-2 left-2"
          style={{ opacity: share > 0.12 ? 1 : 0 }}
        >
          {beforeLabel}
        </span>
        <span
          aria-hidden="true"
          className="before-after-tag console-label absolute top-2 right-2"
          style={{ opacity: share < 0.88 ? 1 : 0 }}
        >
          {afterLabel}
        </span>
        <div
          role="slider"
          tabIndex={0}
          aria-label="Divider between the photo before and this photo"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={`${percent}% of the frame shows the photo before`}
          className="before-after-divider absolute inset-y-0"
          style={{ left: `${share * 100}%` }}
          onKeyDown={(event) => {
            const next = wipeKey(share, event.key, event.shiftKey);
            if (next === null) return;
            event.preventDefault();
            // Keep the workbench's own arrow keys (photo stepping) out of it.
            event.stopPropagation();
            take(next);
          }}
        >
          <span aria-hidden="true" className="before-after-grip">
            ‹ ›
          </span>
        </div>
        {failed ? (
          <p className="absolute inset-x-0 bottom-3 mx-auto w-fit rounded-[3px] bg-surface/90 px-3 py-1.5 text-sm text-ink">
            {failed === "before"
              ? "The photo before could not be loaded."
              : "This photo could not be loaded."}
          </p>
        ) : null}
      </div>
    </div>
  );
}
