import type { CSSProperties, ElementType } from "react";
import { cn } from "@/lib/utils";

/*
 * Monospaced readout text that types itself in when its block is revealed
 * (data-revealed) or its stage scans (data-scan). The whole text is in the
 * server HTML; the animation only uncovers it, one character per step, so
 * screen readers, reduced motion and no-JavaScript all get the full text.
 */
export function Readout({
  text,
  as: Tag = "span",
  className,
  delayMs = 0,
}: {
  text: string;
  as?: ElementType;
  className?: string;
  /** Extra delay before typing starts, after the block's own cue. */
  delayMs?: number;
}) {
  const style: CSSProperties = {
    "--chars": Math.max(1, [...text].length),
    "--type-delay": `${delayMs}ms`,
  };
  return (
    <Tag
      className={cn("readout-type inline-block font-readout", className)}
      style={style}
    >
      {text}
    </Tag>
  );
}
