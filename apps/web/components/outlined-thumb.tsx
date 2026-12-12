"use client";

import { useState } from "react";
import { classColor } from "@/components/class-glyph";
import { formatClock } from "@/lib/format";
import { photoUrl } from "@/lib/params";

/*
 * A small photo with some of its boxes outlined in their class colours:
 * dashed for where something stood, solid for where it stands. The image
 * keeps its own aspect ratio, so the outlines (fractions of the photo) land
 * on the objects. Decorative: the entry beside it says the same in words.
 */

export interface Outline {
  className: string;
  box: { left: number; top: number; right: number; bottom: number };
  dashed?: boolean;
}

export function OutlinedThumb({
  photoId,
  capturedAt,
  label,
  outlines,
}: {
  photoId: string;
  capturedAt: string;
  /** "Before", "After"… shown with the time under the photo. */
  label: string;
  outlines: Outline[];
}) {
  const [failed, setFailed] = useState(false);
  const src = photoUrl(photoId, 640);
  return (
    <span className="flex w-24 flex-col gap-1 @sm:w-28 @xl:w-32">
      <span className="relative block overflow-hidden rounded-[2px] border border-rule bg-rule/40">
        {src && !failed ? (
          // eslint-disable-next-line @next/next/no-img-element -- served by our own relay, already resized
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            className="block h-auto w-full"
            onError={() => setFailed(true)}
          />
        ) : (
          <span className="block aspect-[4/3]" />
        )}
        <svg
          className="absolute inset-0 size-full"
          viewBox="0 0 1 1"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {outlines.map((outline, index) => (
            <rect
              key={`${outline.className}-${index}`}
              x={outline.box.left}
              y={outline.box.top}
              width={outline.box.right - outline.box.left}
              height={outline.box.bottom - outline.box.top}
              fill="none"
              stroke={classColor(outline.className)}
              strokeWidth={2.5}
              strokeDasharray={outline.dashed ? "3 2" : undefined}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
      </span>
      {/* The label over the time, always two lines, so thumbnails side by
          side stay level and a narrow one never runs past its edge. */}
      <span className="font-readout flex flex-col text-[0.68rem] text-graphite tabular">
        <span>{label}</span>
        <span className="whitespace-nowrap">
          {formatClock(capturedAt, true)}
        </span>
      </span>
    </span>
  );
}
