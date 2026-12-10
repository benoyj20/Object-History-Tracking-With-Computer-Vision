"use client";

import { useCallback, useEffect, useState } from "react";
import {
  announceBootDone,
  BOOT_DURATION_MS,
  BOOT_SESSION_KEY,
  shouldPlayBoot,
} from "@/lib/boot";

type Phase = "deciding" | "playing" | "leaving" | "done";

/*
 * The landing page's boot sequence: status lines over the page for about
 * 1.5 seconds, then the overlay lifts. It is decoration (aria-hidden), the page
 * beneath is fully rendered and reachable the whole time, and it plays at most
 * once per browser session and never with reduced motion. The skip button and
 * Esc end it at once.
 */
export function BootSequence({ lines }: { lines: string[] }) {
  const [phase, setPhase] = useState<Phase>("deciding");

  const finish = useCallback(() => {
    try {
      window.sessionStorage.setItem(BOOT_SESSION_KEY, "1");
    } catch {
      // Blocked storage was already handled when deciding: it never plays.
    }
    setPhase((current) => (current === "done" ? current : "leaving"));
    announceBootDone();
  }, []);

  // Only reads, so running it twice (React's development check) decides the
  // same way; the session is marked as seen when the sequence ends.
  useEffect(() => {
    let seen: string | null = null;
    try {
      seen = window.sessionStorage.getItem(BOOT_SESSION_KEY);
    } catch {
      // Storage can be blocked (private modes, policies): then never play,
      // since we could not keep the once-per-session promise.
      seen = "unavailable";
    }
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const plays = shouldPlayBoot(seen, reduced);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the decision needs sessionStorage and matchMedia, which exist only after mount; the server renders nothing, so nothing flashes
    setPhase(plays ? "playing" : "done");
    if (!plays) announceBootDone();
  }, []);

  useEffect(() => {
    if (phase !== "playing") return;
    const timer = window.setTimeout(finish, BOOT_DURATION_MS);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") finish();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [phase, finish]);

  if (phase === "deciding" || phase === "done") return null;

  return (
    <div
      className="boot-overlay console-grid"
      data-leaving={phase === "leaving"}
      aria-hidden="true"
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && phase === "leaving") {
          setPhase("done");
        }
      }}
    >
      <div className="flex w-full max-w-xl flex-col gap-2 px-6">
        {lines.map((line, index) => (
          <p
            key={line}
            className={
              index === lines.length - 1
                ? "boot-line font-readout text-sm text-signal glow-text"
                : "boot-line font-readout text-sm text-graphite"
            }
            style={{ "--line": index }}
          >
            <span className="text-signal">› </span>
            {line}
          </p>
        ))}
      </div>
      <button
        type="button"
        tabIndex={-1}
        onClick={finish}
        className="console-label console-button absolute right-5 bottom-5 inline-flex min-h-11 min-w-11 items-center rounded-[2px] border border-rule-strong px-4 text-ink hover:border-signal"
      >
        Skip ›
      </button>
    </div>
  );
}
