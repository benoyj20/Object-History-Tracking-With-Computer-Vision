import { cn } from "@/lib/utils";

/*
 * One colour and one glyph per detector class, so a class is never told apart
 * by colour alone. Unknown classes get a neutral dot.
 */

const KNOWN = ["cup", "glass", "plate", "fork", "knife", "spoon"] as const;
type KnownClass = (typeof KNOWN)[number];

function isKnown(name: string): name is KnownClass {
  return (KNOWN as readonly string[]).includes(name);
}

const TEXT_CLASS: Record<KnownClass, string> = {
  cup: "text-cup",
  glass: "text-glass",
  plate: "text-plate",
  fork: "text-fork",
  knife: "text-knife",
  spoon: "text-spoon",
};

/** CSS colour for SVG strokes. */
export function classColor(name: string): string {
  return isKnown(name) ? `var(--class-${name})` : "var(--graphite)";
}

export function classTextColor(name: string): string {
  return isKnown(name) ? TEXT_CLASS[name] : "text-graphite";
}

const BG_CLASS: Record<KnownClass, string> = {
  cup: "bg-cup",
  glass: "bg-glass",
  plate: "bg-plate",
  fork: "bg-fork",
  knife: "bg-knife",
  spoon: "bg-spoon",
};

/** Solid silhouettes (24 x 24, even-odd fill), drawn to read at 16 px. */
const PATHS: Record<KnownClass, string> = {
  // A mug with a handle, on a saucer line.
  cup: "M4 5.5h11.5V13a5 5 0 0 1-5 5h-1.5a5 5 0 0 1-5-5Zm11.5 2h1.25a3.25 3.25 0 0 1 0 6.5H15.5v-2h1.25a1.25 1.25 0 0 0 0-2.5H15.5ZM3 19.75h14.5a.875.875 0 0 1 0 1.75H3a.875.875 0 0 1 0-1.75Z",
  // A tapered tumbler, half full: the empty top is cut out.
  glass:
    "M5.25 2.5h13.5l-1.75 17.1A1.6 1.6 0 0 1 15.4 21H8.6a1.6 1.6 0 0 1-1.6-1.4Zm2 1.75.6 6h8.3l.6-6Z",
  // A plate seen from above: a rim around a well.
  plate:
    "M12 2.5a9.5 9.5 0 1 1 0 19 9.5 9.5 0 0 1 0-19Zm0 3.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12Zm0 2a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z",
  // Three wide, clearly separated tines over a neck and a handle.
  fork: "M7.25 3a1 1 0 0 1 2 0v5h1.75V3a1 1 0 0 1 2 0v5h1.75V3a1 1 0 0 1 2 0v5.5a4.25 4.25 0 0 1-3.25 4.13v8.12a1.5 1.5 0 0 1-3 0v-8.12A4.25 4.25 0 0 1 7.25 8.5Z",
  // A table knife in one piece: a straight spine, a rounded tip, and a handle
  // that continues from the blade (a gap would make it read as "!").
  knife: "M14.5 2C11.7 2.4 9.5 5.5 9.5 9.5V14h2v7a1.5 1.5 0 0 0 3 0Z",
  // A large oval bowl over a long handle.
  spoon:
    "M12 1.5c2.6 0 4.5 2.5 4.5 5.5 0 2.7-1.5 4.8-3.3 5.4v8.35a1.2 1.2 0 0 1-2.4 0V12.4C8.95 11.8 7.5 9.7 7.5 7c0-3 1.9-5.5 4.5-5.5Z",
};

/**
 * A class mark. "badge" (the default) is a dark silhouette on the class
 * colour. "pencil" is the outline version: the silhouette and a square outline
 * drawn in the class colour straight on the console's navy. The class colours
 * are tuned for contrast on the navy, so the outline mark stays legible. Solid
 * shapes rather than outlines either way, so thin cutlery stays visible at
 * small sizes.
 */
export function ClassGlyph({
  name,
  className,
  variant = "badge",
}: {
  name: string;
  className?: string;
  variant?: "badge" | "pencil";
}) {
  const pencil = variant === "pencil";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center",
        pencil
          ? cn(
              "rounded-[2px] border-[1.5px] border-current bg-transparent",
              classTextColor(name),
            )
          : cn("rounded-md", isKnown(name) ? BG_CLASS[name] : "bg-graphite"),
        className,
      )}
    >
      <svg
        viewBox="0 0 24 24"
        focusable="false"
        className={pencil ? "size-4" : "size-[18px]"}
        fill={pencil ? "currentColor" : "var(--glyph-ink)"}
        fillRule="evenodd"
      >
        {isKnown(name) ? (
          <path d={PATHS[name]} />
        ) : (
          <circle cx="12" cy="12" r="4" />
        )}
      </svg>
    </span>
  );
}
