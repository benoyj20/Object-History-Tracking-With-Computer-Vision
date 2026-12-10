import { cn } from "@/lib/utils";

/** The product's name, used in titles and copy. */
export const PRODUCT_NAME = "Counterlog";

/*
 * The mark: two detection boxes on an ink tile, the same drawing as
 * app/icon.svg, but in theme colours so it also reads in dark mode.
 */
export function LogoMark({
  className,
  inverted = false,
}: {
  className?: string;
  /** For the cloth covers: a light tile with cover-coloured strokes. */
  inverted?: boolean;
}) {
  const tile = inverted ? "var(--cover-ink)" : "var(--ink)";
  const box = inverted ? "var(--cover)" : "var(--stone)";
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <rect width="32" height="32" rx="8" fill={tile} />
      <rect
        x="6"
        y="9"
        width="9"
        height="9"
        rx="1.8"
        fill="none"
        stroke={box}
        strokeWidth="2.2"
      />
      <rect
        x="18"
        y="14"
        width="8"
        height="10"
        rx="1.8"
        fill="none"
        stroke={inverted ? "var(--class-cup)" : "var(--class-cup-on-ink)"}
        strokeWidth="2.2"
      />
    </svg>
  );
}

export function Logo({
  className,
  markClassName,
  inverted = false,
}: {
  className?: string;
  markClassName?: string;
  inverted?: boolean;
}) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <LogoMark className={cn("size-8", markClassName)} inverted={inverted} />
      <span
        className={cn(
          "font-display text-[1.3rem] leading-none font-extrabold",
          inverted ? "text-cover-ink" : "text-ink",
        )}
      >
        {PRODUCT_NAME}
      </span>
    </span>
  );
}
