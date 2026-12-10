"use client";

import type { ReactNode } from "react";
import { useReveal } from "@/components/console/use-reveal";
import { cn } from "@/lib/utils";

/*
 * A landing section that assembles itself (frames, readouts, rising blocks)
 * the first time it scrolls into view. See useReveal: it renders complete, and
 * only a section that starts below the fold is ever armed.
 */
export function ReadoutPage({
  id,
  labelledBy,
  className,
  children,
}: {
  id?: string;
  labelledBy?: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useReveal<HTMLElement>();
  return (
    <section
      ref={ref}
      id={id}
      aria-labelledby={labelledBy}
      className={cn("scroll-mt-20", className)}
    >
      {children}
    </section>
  );
}
