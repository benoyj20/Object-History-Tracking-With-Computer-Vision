"use client";

import { useEffect, useId, useRef, useState } from "react";
import { SpotStrip } from "@/components/spot-strip";
import { describeSpot, loadSpot, type Spot } from "@/lib/spot";

/*
 * "How long here?" for one row of the photo's object list: a toggle button
 * (placed beside the row's own button, never inside it) and the answer shown
 * under the row. The answer is loaded once, on first open; a pending load is
 * aborted on unmount, and a failed one can be retried. The parent keys this by
 * photo and box, so an answer never outlives the photo it was asked about.
 * The answer is also drawn as a strip across the session (components/spot-strip),
 * whose cells open their photos.
 */

type SpotState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; spot: Spot }
  | { status: "error"; message: string };

export function SpotHistory({
  photoId,
  box,
  label,
  onSelectPhoto,
}: {
  photoId: string;
  /** Index in the snapshot's `objects`. */
  box: number;
  /** The row's label ("cup 1"), for the button's accessible name. */
  label: string;
  /** Opens a photo of this session by its index. */
  onSelectPhoto: (photoIndex: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<SpotState>({ status: "idle" });
  const controller = useRef<AbortController | null>(null);
  const panelId = useId();

  useEffect(() => () => controller.current?.abort(), []);

  async function load() {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setState({ status: "loading" });
    try {
      const result = await loadSpot(photoId, box, abort.signal);
      if (abort.signal.aborted) return;
      setState(
        result.ok
          ? { status: "ok", spot: result.spot }
          : { status: "error", message: result.message },
      );
    } catch {
      // Only an abort reaches here (loadSpot reports other failures), and an
      // aborted load belongs to an unmounted row.
    }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && state.status === "idle") void load();
  }

  // Stacked under its row (narrow panels), the button lines its clock up with
  // the row's words: 4.375rem clears the number badge and class mark.
  return (
    <>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={panelId}
        className="spot-toggle inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 ml-[4.375rem] justify-self-start rounded-[3px] px-2.5 text-xs font-medium text-graphite hover:bg-sunken hover:text-ink focus-visible:bg-sunken @md:ml-0 @md:justify-self-auto"
      >
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className="size-3.5 shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <circle cx="8" cy="8" r="6.25" />
          <path d="M8 4.5V8l2.5 1.5" strokeLinecap="round" />
        </svg>
        How long here?
        <span className="sr-only"> ({label})</span>
      </button>
      <div
        id={panelId}
        hidden={!open}
        aria-live="polite"
        className="col-span-full px-2 pb-2 text-sm break-words"
      >
        {open ? (
          <SpotAnswer
            state={state}
            onRetry={() => void load()}
            onSelectPhoto={onSelectPhoto}
          />
        ) : null}
      </div>
    </>
  );
}

function SpotAnswer({
  state,
  onRetry,
  onSelectPhoto,
}: {
  state: SpotState;
  onRetry: () => void;
  onSelectPhoto: (photoIndex: number) => void;
}) {
  switch (state.status) {
    case "idle":
    case "loading":
      return (
        <p className="flex items-center gap-2 text-graphite">
          <span
            aria-hidden="true"
            className="inline-block size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none"
          />
          Checking the session’s photos…
        </p>
      );
    case "error":
      return (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-[3px] border border-danger/50 px-3 py-2"
        >
          <p className="text-ink">Couldn’t check this spot: {state.message}</p>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex min-h-11 items-center rounded-[3px] border border-rule-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-sunken"
          >
            Try again
          </button>
        </div>
      );
    case "ok": {
      const text = describeSpot(state.spot);
      return (
        <div className="rounded-[3px] border-l-2 border-rule-strong bg-sunken px-3 py-2">
          <p className="font-medium text-ink">{text.headline}</p>
          <SpotStrip spot={state.spot} onSelect={onSelectPhoto} />
          <ul className="mt-1 flex flex-col gap-0.5 text-graphite">
            {text.details.map((detail) => (
              <li key={detail}>{detail}</li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-graphite">
            Any {state.spot.class_name} at the same place in this session, after
            correcting for camera movement; not necessarily the same one.
          </p>
        </div>
      );
    }
  }
}
