"use client";

import {
  useMemo,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  capitalise,
  formatSpan,
  photoValueText,
  secondsForAll,
} from "@/lib/format";
import type { PhotoRef } from "@/lib/schemas";
import { nextChange, previousChange } from "@/lib/timeline";
import { cn } from "@/lib/utils";

/*
 * Steps through one session's photos. The track follows the WAI-ARIA slider
 * pattern (arrows, Home/End, Page Up/Down, a spoken value); labelled buttons
 * step one photo at a time (with the position between them) and jump to the
 * previous and next change, and, when moves were recorded, move.
 * Change ticks on the track are decorative; the buttons are how to reach them.
 * Photos an object moved into get a small diamond above the track, also
 * decorative: the slider's spoken value counts them, the move buttons step
 * between them, and the Moves tab lists them.
 * `children` (the time-lapse controls) sit in the button row, so the whole
 * transport under the photo is two rows: the track, then the buttons.
 */

const PAGE_STEP = 5;

export function PhotoScrubber({
  photos,
  index,
  changeIndexes,
  changesAtIndex,
  moveIndexes = [],
  moveClass = null,
  movesAtIndex = () => 0,
  onSelect,
  onNoChange,
  children = null,
}: {
  photos: PhotoRef[];
  index: number;
  changeIndexes: number[];
  changesAtIndex: (index: number) => number;
  /** Photos where an object was first seen at a new spot. */
  moveIndexes?: number[];
  /** The one class `moveIndexes` follows; null when it covers every class. */
  moveClass?: string | null;
  /** How many moves (of `moveClass`, when set) arrived at a photo, for the
   * slider's spoken value. */
  movesAtIndex?: (index: number) => number;
  onSelect: (index: number) => void;
  /** Shift + ← → found no change that way (true: forward). */
  onNoChange?: (forward: boolean) => void;
  /** More controls for the button row, between the photo and change steps. */
  children?: React.ReactNode;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const last = photos.length - 1;
  const clamp = (value: number) => Math.max(0, Math.min(last, value));
  const go = (value: number) => {
    const next = clamp(value);
    if (next !== index) onSelect(next);
  };
  const previous = previousChange(changeIndexes, index);
  const next = nextChange(changeIndexes, index);
  const previousMove = previousChange(moveIndexes, index);
  const moveKind = moveClass === null ? "move" : `${moveClass} move`;
  // Shown on the buttons, so a class filter from the Moves tab is visible here.
  const moveLabel = capitalise(moveKind);
  // One form for every photo's time, so stepping never drops the seconds.
  const seconds = useMemo(
    () => secondsForAll(photos.map((photo) => photo.captured_at)),
    [photos],
  );
  const nextMove = nextChange(moveIndexes, index);
  const fraction = last === 0 ? 0 : index / last;

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // Shift + ← → step by change here too, as the key hint says; the
    // console's own key handler leaves arrows to a focused slider.
    if (
      event.shiftKey &&
      (event.key === "ArrowLeft" || event.key === "ArrowRight")
    ) {
      event.preventDefault();
      const forward = event.key === "ArrowRight";
      const target = forward ? next : previous;
      if (target !== null) go(target);
      else onNoChange?.(forward);
      return;
    }
    const moves: Record<string, number> = {
      ArrowLeft: index - 1,
      ArrowDown: index - 1,
      ArrowRight: index + 1,
      ArrowUp: index + 1,
      PageDown: index - PAGE_STEP,
      PageUp: index + PAGE_STEP,
      Home: 0,
      End: last,
    };
    if (event.key in moves) {
      event.preventDefault();
      go(moves[event.key]);
    }
  }

  function indexFromPointer(clientX: number): number {
    const track = trackRef.current;
    if (!track || last === 0) return 0;
    const rect = track.getBoundingClientRect();
    return Math.round(((clientX - rect.left) / rect.width) * last);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    go(indexFromPointer(event.clientX));
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      go(indexFromPointer(event.clientX));
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-xs text-graphite tabular">
        <span>
          <span id="scrubber-label" className="text-sm font-medium text-ink">
            Photos in this session
          </span>{" "}
          {formatSpan(photos[0].captured_at, photos[last].captured_at)}
        </span>
        {/* Short, so it shares the label's line where it can: each line
            here is taken from the photo above. Shift + M and 0 (zoom reset)
            are in the buttons' titles. */}
        <span className="hidden sm:inline">
          Keys: <kbd>←</kbd> <kbd>→</kbd> photo · <kbd>Shift</kbd> <kbd>←</kbd>{" "}
          <kbd>→</kbd> change ·{" "}
          {moveIndexes.length > 0 ? (
            <>
              <kbd>M</kbd> {moveKind} ·{" "}
            </>
          ) : null}
          <kbd>Home</kbd> <kbd>End</kbd> first, last · <kbd>B</kbd> boxes ·{" "}
          <kbd>+</kbd> <kbd>−</kbd> zoom
        </span>
        <span className="hidden pointer-coarse:inline">
          Swipe the photo sideways for the next or previous one.
        </span>
      </div>
      <div
        ref={trackRef}
        // Inset by the thumb's radius so the thumb at either end stays inside the column.
        className="relative mx-3.5 h-11 touch-none select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
      >
        <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-rule" />
        <div
          className="absolute top-1/2 left-0 h-1.5 -translate-y-1/2 rounded-full bg-ink/70"
          style={{ width: `${fraction * 100}%` }}
        />
        {photos.map((photo, i) => (
          <span
            key={photo.photo_id}
            aria-hidden="true"
            className={cn(
              "absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full",
              changeIndexes.includes(i)
                ? "size-2.5 bg-ink ring-2 ring-stone"
                : "size-1 bg-rule-strong",
            )}
            style={{ left: `${last === 0 ? 0 : (i / last) * 100}%` }}
          />
        ))}
        {moveIndexes.map((i) => (
          <span
            key={`move-${i}`}
            aria-hidden="true"
            className="scrubber-move absolute top-1 size-2 -translate-x-1/2 rotate-45"
            style={{ left: `${last === 0 ? 0 : (i / last) * 100}%` }}
          />
        ))}
        <div
          role="slider"
          tabIndex={0}
          aria-labelledby="scrubber-label"
          aria-valuemin={1}
          aria-valuemax={photos.length}
          aria-valuenow={index + 1}
          aria-valuetext={photoValueText(
            index,
            photos.length,
            photos[index].captured_at,
            changesAtIndex(index),
            movesAtIndex(index),
            moveClass,
            seconds,
          )}
          onKeyDown={onKeyDown}
          className="absolute top-1/2 size-7 -translate-x-1/2 -translate-y-1/2 cursor-grab rounded-full border-2 border-surface bg-ink active:cursor-grabbing"
          style={{ left: `${fraction * 100}%` }}
        />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {/* Each step pair is one stepper, "‹ 17 / 84 ›": the word sits once
            between its arrows rather than on both buttons, so the transport
            fits one row beside the photo and the photo keeps that height.
            Each pair wraps as a unit, so a phone never splits a step from
            its partner. The buttons carry the full names and keys. */}
        <Stepper
          arrows={["‹", "›"]}
          earlier={{
            label: "Earlier photo",
            title: "Earlier photo (←)",
            onClick: () => go(index - 1),
            disabled: index === 0,
          }}
          later={{
            label: "Later photo",
            title: "Later photo (→)",
            onClick: () => go(index + 1),
            disabled: index === last,
          }}
        >
          {/* The slider speaks the position; this is the same number to see. */}
          <span className="inline-block min-w-[3.5rem] text-center tabular">
            {index + 1} / {photos.length}
          </span>
        </Stepper>
        {/* On a phone the extra controls take their own row, after the steps. */}
        {children ? (
          <div className="order-last w-full sm:order-none sm:w-auto">
            {children}
          </div>
        ) : null}
        {/* The change and move steps wrap together, kept at the right. */}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
          <Stepper
            arrows={["«", "»"]}
            earlier={{
              label: "Previous change",
              title: "Previous change (Shift + ←)",
              onClick: () => previous !== null && go(previous),
              disabled: previous === null,
            }}
            later={{
              label: "Next change",
              title: "Next change (Shift + →)",
              onClick: () => next !== null && go(next),
              disabled: next === null,
            }}
          >
            Change
          </Stepper>
          {moveIndexes.length > 0 ? (
            <Stepper
              arrows={["«", "»"]}
              earlier={{
                label: `Previous ${moveKind}`,
                title: `Previous ${moveKind} (Shift + M)`,
                onClick: () => previousMove !== null && go(previousMove),
                disabled: previousMove === null,
              }}
              later={{
                label: `Next ${moveKind}`,
                title: `Next ${moveKind} (M)`,
                onClick: () => nextMove !== null && go(nextMove),
                disabled: nextMove === null,
              }}
            >
              {moveLabel}
            </Stepper>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** A 44 px arrow button, as the other console controls. */
const STEP_BUTTON =
  "inline-flex size-11 items-center justify-center rounded-[3px] border border-rule bg-surface text-base font-medium text-ink hover:border-rule-strong disabled:cursor-not-allowed disabled:opacity-45";

interface Step {
  label: string;
  title: string;
  onClick: () => void;
  disabled: boolean;
}

/** Two arrow buttons with what they step through between them. */
function Stepper({
  arrows,
  earlier,
  later,
  children,
}: {
  arrows: [string, string];
  earlier: Step;
  later: Step;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        className={STEP_BUTTON}
        onClick={earlier.onClick}
        disabled={earlier.disabled}
        aria-label={earlier.label}
        title={earlier.title}
      >
        <span aria-hidden="true">{arrows[0]}</span>
      </button>
      <span
        aria-hidden="true"
        className="px-1 text-sm font-medium whitespace-nowrap text-ink"
      >
        {children}
      </span>
      <button
        type="button"
        className={STEP_BUTTON}
        onClick={later.onClick}
        disabled={later.disabled}
        aria-label={later.label}
        title={later.title}
      >
        <span aria-hidden="true">{arrows[1]}</span>
      </button>
    </div>
  );
}
