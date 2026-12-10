import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A full-width explanation of why something cannot be shown, and what to do. */
export function NoticePanel({
  title,
  children,
  tone = "neutral",
  headingLevel = 2,
  className,
}: {
  title: string;
  children: ReactNode;
  tone?: "neutral" | "problem";
  headingLevel?: 2 | 3;
  className?: string;
}) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <section
      className={cn(
        "rounded-[3px] border bg-surface p-5 sm:p-6",
        tone === "problem" ? "border-danger/50" : "border-rule",
        className,
      )}
    >
      <Heading className="flex items-start gap-2 text-lg font-semibold text-ink">
        {tone === "problem" ? (
          <span
            aria-hidden="true"
            className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-danger text-xs font-bold text-surface"
          >
            !
          </span>
        ) : null}
        <span>{title}</span>
      </Heading>
      <div className="mt-2 space-y-3 text-graphite [&_code]:rounded [&_code]:bg-sunken [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:text-[0.9em] [&_code]:text-ink [&_code]:break-all">
        {children}
      </div>
    </section>
  );
}
