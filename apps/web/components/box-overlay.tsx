import { classColor } from "@/components/class-glyph";
import type { Snapshot } from "@/lib/schemas";
import { cn } from "@/lib/utils";

/*
 * The detector's boxes drawn over a photo: an outline per box and a numbered
 * badge at its corner. Decorative (aria-hidden): every page that draws boxes
 * also lists them as text. It fills its container, which must have the
 * photo's aspect ratio.
 */

export function BoxOverlay({
  objects,
  highlight = null,
  focusClass = null,
  badgeScale = 1,
  numbered = true,
}: {
  objects: Snapshot["objects"];
  /** One box to emphasise, by index. */
  highlight?: number | null;
  /** Show only this class's boxes at full strength; others are faded. */
  focusClass?: string | null;
  /** Counter-scales badges and outlines when the photo is zoomed, so they stay the same size on screen. */
  badgeScale?: number;
  numbered?: boolean;
}) {
  const faded = (name: string) => focusClass !== null && name !== focusClass;
  return (
    <>
      <svg
        aria-hidden="true"
        className="absolute inset-0 size-full"
        viewBox="0 0 1 1"
        preserveAspectRatio="none"
      >
        {objects.map((item, index) => {
          const { left, top, right, bottom } = item.box;
          const active = highlight === index;
          return (
            <g
              key={`${item.label}-${index}`}
              className="enter-box"
              opacity={faded(item.class_name) ? 0.3 : 1}
              style={{
                "--order": index,
                transformBox: "fill-box",
                transformOrigin: "center",
              }}
            >
              <rect
                x={left}
                y={top}
                width={right - left}
                height={bottom - top}
                fill={active ? "oklch(1 0 0 / 0.12)" : "none"}
                className="box-halo"
                strokeWidth={(active ? 7 : 5) * badgeScale}
                vectorEffect="non-scaling-stroke"
                rx={0.004}
              />
              <rect
                x={left}
                y={top}
                width={right - left}
                height={bottom - top}
                fill="none"
                stroke={classColor(item.class_name)}
                strokeWidth={(active ? 4 : 2.5) * badgeScale}
                vectorEffect="non-scaling-stroke"
                rx={0.004}
              />
            </g>
          );
        })}
      </svg>
      {numbered
        ? objects.map((item, index) =>
            faded(item.class_name) ? null : (
              <span
                key={`badge-${item.label}-${index}`}
                aria-hidden="true"
                className={cn(
                  "enter-box pointer-events-none absolute flex h-6 min-w-6 -translate-y-1/2 items-center justify-center gap-1 rounded-full px-1.5 text-xs font-semibold text-white ring-2 ring-black/40 tabular",
                  // Above the move layer's ghosts and glows, which the
                  // "moved" tags keep clear of: the number matches the list.
                  highlight === index ? "z-10 px-2.5" : "z-[1]",
                )}
                style={{
                  left: `${item.box.left * 100}%`,
                  top: `${item.box.top * 100}%`,
                  backgroundColor: classColor(item.class_name),
                  scale: String(badgeScale),
                  transformOrigin: "left center",
                  "--order": index,
                }}
              >
                {index + 1}
                {highlight === index ? (
                  <span className="whitespace-nowrap">{item.label}</span>
                ) : null}
              </span>
            ),
          )
        : null}
    </>
  );
}
