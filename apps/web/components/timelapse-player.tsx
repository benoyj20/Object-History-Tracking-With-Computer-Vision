"use client";

import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "@/components/console/use-media-query";
import { photoUrl } from "@/lib/params";
import {
  DEFAULT_SPEED,
  TIMELAPSE_SPEEDS,
  planStep,
  playStartIndex,
  preloadIndexes,
  speedLabel,
  type TimelapseSpeed,
} from "@/lib/timelapse";
import { cn } from "@/lib/utils";

/*
 * Plays a session's photos as a slideshow by driving the page's own photo
 * view: it only ever calls `onSelect`, and waits while the parent says the
 * photo is `loading`, so each photo stays on screen for the full dwell time
 * after it arrives. While playing, the next photos' 1280 px images are fetched
 * ahead so steps do not stutter.
 *
 * It never starts by itself. With reduced motion preferred, playing still
 * works when asked for, and the player's own progress bar does not animate;
 * the parent can read `onPlayingChange` to drop photo entrance animations.
 * Play is an ordinary button (Space and Enter work when it has focus); no key
 * is bound page-wide.
 */

/**
 * Keeps the given photos' images requested and decoded, so the browser has
 * them when the view asks. Holding the elements stops them being collected
 * before they finish.
 */
function usePreload(urls: string[]) {
  const held = useRef(new Map<string, HTMLImageElement>());
  const key = urls.join("\n");
  useEffect(() => {
    const wanted = new Set(key === "" ? [] : key.split("\n"));
    for (const url of held.current.keys()) {
      if (!wanted.has(url)) held.current.delete(url);
    }
    for (const url of wanted) {
      if (held.current.has(url)) continue;
      const image = new Image();
      image.decoding = "async";
      image.src = url;
      // A failed preload is not an error: the view loads the photo itself
      // and reports any failure.
      image.decode().catch(() => undefined);
      held.current.set(url, image);
    }
  }, [key]);
}

const buttonClass =
  "inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-[3px] border border-rule bg-surface px-3 text-sm font-medium text-ink hover:border-rule-strong disabled:cursor-not-allowed disabled:opacity-45";

export interface TimelapsePlayerProps {
  /** The session's photo IDs in order; the count is their length. */
  photoIds: string[];
  /** The photo the view is showing or moving to (the workbench's `index`). */
  index: number;
  /** True while the view is still fetching the photo at `index`. */
  loading: boolean;
  /** Show photo `index`; the workbench's `showPhoto`. */
  onSelect: (index: number) => void;
  /**
   * The photo whose load failed, if any (the workbench's `loadError?.index`).
   * When a photo the player asked for fails, playing pauses instead of
   * retrying it forever; a failure from before Play was pressed is ignored.
   */
  failedIndex?: number | null;
  /** Told whenever playback starts or stops. */
  onPlayingChange?: (playing: boolean) => void;
  /**
   * "card" is the framed panel with its own progress bar; "bar" is only the
   * controls, in one row, for the console's transport under the photo (where
   * the photo slider already shows the progress).
   */
  variant?: "card" | "bar";
  className?: string;
}

export function TimelapsePlayer({
  photoIds,
  index,
  loading,
  onSelect,
  failedIndex = null,
  onPlayingChange,
  variant = "card",
  className,
}: TimelapsePlayerProps) {
  const photoCount = photoIds.length;
  const [playing, setPlayingState] = useState(false);
  const [speed, setSpeed] = useState<TimelapseSpeed>(DEFAULT_SPEED);
  const [loop, setLoop] = useState(false);
  const [status, setStatus] = useState("");
  const reducedMotion = usePrefersReducedMotion();

  // The latest callbacks, so a parent re-render does not restart the dwell timer.
  const callbacks = useRef({ onSelect, onPlayingChange });
  useEffect(() => {
    callbacks.current = { onSelect, onPlayingChange };
  });

  // The photo the player last asked for, to tell its own failures from older ones.
  const requested = useRef<number | null>(null);

  function setPlaying(next: boolean, message: string) {
    setPlayingState(next);
    setStatus(message);
    callbacks.current.onPlayingChange?.(next);
  }

  // Each tick waits the dwell time after the current photo has loaded, then
  // moves on, stops at the end, or pauses when the last step failed (rather
  // than retrying the same photo forever).
  useEffect(() => {
    const step = planStep({ playing, loading, index, photoCount, loop, speed });
    if (step.kind === "wait") return;
    const failed = failedIndex !== null && failedIndex === requested.current;
    const timer = window.setTimeout(
      () => {
        if (step.kind === "advance" && !failed) {
          requested.current = step.to;
          callbacks.current.onSelect(step.to);
          return;
        }
        setPlayingState(false);
        setStatus(
          failed
            ? "Paused: a photo could not be loaded."
            : "Reached the last photo.",
        );
        callbacks.current.onPlayingChange?.(false);
      },
      failed ? 0 : step.afterMs,
    );
    return () => window.clearTimeout(timer);
  }, [playing, loading, index, photoCount, loop, speed, failedIndex]);

  const ahead = playing ? preloadIndexes(index, photoCount, loop) : [];
  usePreload(
    ahead
      .map((i) => photoUrl(photoIds[i], 1280))
      .filter((url): url is string => url !== null),
  );

  function togglePlay() {
    if (playing) {
      setPlaying(false, "Paused.");
      return;
    }
    const start = playStartIndex(index, photoCount, loop);
    requested.current = start === index ? null : start;
    if (start !== index) onSelect(start);
    setPlaying(true, `Playing at ${speedLabel(speed)}.`);
  }

  const canPlay = photoCount > 1;
  const progress = photoCount > 1 ? index / (photoCount - 1) : 1;

  const speedButtons = (
    <div
      role="group"
      aria-label="Speed"
      className="flex flex-wrap items-center gap-1"
    >
      {TIMELAPSE_SPEEDS.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={speed === option}
          className={cn(
            buttonClass,
            "tabular",
            speed === option &&
              "border-ink bg-sunken font-semibold hover:border-ink",
          )}
          onClick={() => chooseSpeed(option)}
        >
          {speedLabel(option)}
        </button>
      ))}
    </div>
  );
  function chooseSpeed(option: TimelapseSpeed) {
    setSpeed(option);
    if (playing) setStatus(`Playing at ${speedLabel(option)}.`);
  }
  // Under the photo one menu instead of four buttons, so the transport stays
  // one row and the photo keeps that height; "1×" as video players show it.
  // On a phone the time-lapse has a row of its own, so the words show there.
  const speedMenu = (
    <label className="flex items-center gap-1.5 text-sm text-graphite">
      <span className="sm:sr-only">Speed</span>
      <select
        title="Playback speed"
        className="min-h-11 rounded-[3px] border border-rule bg-surface px-2 text-sm font-medium text-ink tabular hover:border-rule-strong"
        value={speed}
        onChange={(event) => {
          const option = TIMELAPSE_SPEEDS.find(
            (candidate) => String(candidate) === event.target.value,
          );
          if (option !== undefined) chooseSpeed(option);
        }}
      >
        {TIMELAPSE_SPEEDS.map((option) => (
          <option key={option} value={option}>
            {speedLabel(option)}
          </option>
        ))}
      </select>
    </label>
  );
  const loopButton = (
    <button
      type="button"
      aria-pressed={loop}
      className={cn(
        buttonClass,
        loop &&
          "border-signal bg-signal/15 font-semibold text-ink hover:border-signal",
      )}
      onClick={() => setLoop((on) => !on)}
      title="Loop: start again after the last photo"
    >
      <span aria-hidden="true">↻</span>
      {variant === "bar" ? (
        // From sm the bar shows only the mark, so the transport fits one
        // row; the pressed state says whether it is on, the title what it
        // does. On a phone the word shows too.
        <span className="sm:sr-only">Loop</span>
      ) : (
        `Loop ${loop ? "on" : "off"}`
      )}
    </button>
  );
  const playButton = (
    <button
      type="button"
      className={cn(buttonClass, variant === "card" && "min-w-24")}
      onClick={togglePlay}
      disabled={!canPlay}
      title={canPlay ? undefined : "This session has only one photo."}
    >
      <span aria-hidden="true">{playing ? "❚❚" : "▶"}</span>
      {playing ? "Pause" : "Play"}
    </button>
  );
  const live = (
    <p className="sr-only" aria-live="polite">
      {status}
    </p>
  );

  if (variant === "bar") {
    return (
      <div
        role="group"
        aria-label="Time-lapse"
        className={cn("flex flex-wrap items-center gap-1", className)}
      >
        {playButton}
        {speedMenu}
        {loopButton}
        {playing && loading ? (
          <span className="text-xs text-graphite">waiting for the photo</span>
        ) : null}
        {live}
      </div>
    );
  }

  return (
    <section
      aria-labelledby="timelapse-heading"
      className={cn("console-frame bg-surface/80 p-4", className)}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id="timelapse-heading" className="text-sm font-semibold text-ink">
          Time-lapse
        </h3>
        <p className="text-xs text-graphite tabular">
          Photo {Math.min(index + 1, photoCount)} of {photoCount}
          {playing && loading ? " · waiting for the photo" : ""}
        </p>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {playButton}
        {speedButtons}
        {loopButton}
      </div>

      <div
        aria-hidden="true"
        className="mt-3 h-1.5 overflow-hidden rounded-full bg-sunken"
      >
        <div
          className={cn(
            "h-full rounded-full bg-ink/70",
            !reducedMotion && "transition-[width] duration-300 ease-out",
          )}
          style={{ width: `${progress * 100}%` }}
        />
      </div>

      <p className="mt-2 text-xs text-graphite">
        {canPlay
          ? "Each photo stays up for its full time once it has loaded."
          : "This session has only one photo."}
      </p>
      {live}
    </section>
  );
}
