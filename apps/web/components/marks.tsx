import { cn } from "@/lib/utils";

/*
 * The console's two verdict marks, drawn in one stroke weight so they never
 * depend on a font's glyphs: a check for "matches the record" and a struck
 * ring for "needs a look". Each sits beside text that says the same thing.
 */

export function CheckMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={cn("size-4 shrink-0", className)}
    >
      <path
        d="m3 8.5 3.2 3.2L13 4.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function AttentionMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={cn("size-4 shrink-0", className)}
    >
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M8 4.6v4.2"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <circle cx="8" cy="11.2" r="1" fill="currentColor" />
    </svg>
  );
}

/**
 * A disclosure's drawn plus, turned into a cross while its <details> is open.
 * The <details> needs the `group` class; the summary hides the native marker.
 */
export function DisclosureMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      className={cn(
        "size-4 shrink-0 text-graphite transition-transform duration-200 group-open:rotate-45 motion-reduce:transition-none",
        className,
      )}
    >
      <path
        d="M10 3v14M3 10h14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}
