"use client";

import { useRef, useState } from "react";
import { useMediaQuery } from "@/components/console/use-media-query";
import { CONSOLE_SCENES, SETUP_LOOP } from "@/lib/console-renders";
import { frameAt } from "@/lib/journey";

/*
 * The "Add a video" panel's two renders. Both are illustrations (Blender, not
 * the visitor's kitchen) and say so.
 *
 * SetupClip: a phone propped up facing the counter, its screen showing what it
 * films. The app does not loop animations, so it plays SETUP_PASSES times when
 * the panel opens, then rests on its first frame; Play again replays it. Under
 * reduced motion it is the still.
 *
 * JobPicture: the counter assembling as a video job moves on. `progress` comes
 * from jobProgress() (lib/video-upload.ts), which moves only with what the
 * service reports, and each newer moment fades in over the last.
 */

const SETUP_PASSES = 3;
const MOTION_QUERY = "(prefers-reduced-motion: no-preference)";

const TIPS = [
  "Stand the phone where it sees the whole counter, sideways.",
  "Keep it still: only the moments when nothing moves are kept.",
  "Pause for a couple of seconds after each change.",
];

export function SetupClip() {
  const video = useRef<HTMLVideoElement>(null);
  const passes = useRef(0);
  const [resting, setResting] = useState(false);
  const motion = useMediaQuery(MOTION_QUERY);

  function playAgain() {
    const element = video.current;
    if (!element) return;
    passes.current = 0;
    setResting(false);
    element.currentTime = 0;
    void element.play().catch(() => setResting(true));
  }

  return (
    <figure className="flex flex-col gap-3">
      <div
        className="setup-clip"
        style={{ aspectRatio: `${SETUP_LOOP.width} / ${SETUP_LOOP.height}` }}
      >
        {motion ? (
          <video
            ref={video}
            src={SETUP_LOOP.video}
            poster={SETUP_LOOP.still}
            muted
            playsInline
            autoPlay
            preload="auto"
            aria-hidden="true"
            className="size-full object-cover"
            onEnded={(event) => {
              passes.current += 1;
              if (passes.current < SETUP_PASSES) {
                event.currentTarget.currentTime = 0;
                void event.currentTarget.play().catch(() => setResting(true));
              } else {
                event.currentTarget.currentTime = 0;
                setResting(true);
              }
            }}
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- the clip's own still, sized by its frame
          <img
            src={SETUP_LOOP.still}
            alt=""
            className="size-full object-cover"
          />
        )}
        {motion && resting ? (
          <button
            type="button"
            onClick={playAgain}
            className="console-label absolute right-2 bottom-2 inline-flex min-h-11 items-center rounded-[2px] border border-signal/60 bg-stone/80 px-3 text-signal hover:bg-signal/15"
          >
            ↻ Play again
          </button>
        ) : null}
      </div>
      <figcaption className="flex flex-col gap-2">
        <ol className="flex flex-col gap-1.5 text-sm text-ink">
          {TIPS.map((tip, i) => (
            <li key={tip} className="flex gap-2">
              <span className="font-readout text-signal tabular">
                {String(i + 1).padStart(2, "0")}
              </span>
              <span>{tip}</span>
            </li>
          ))}
        </ol>
        <span className="text-xs text-graphite">
          Illustration: a 3D render of a phone filming the demo counter, not
          your kitchen.
        </span>
      </figcaption>
    </figure>
  );
}

export function JobPicture({
  progress,
  failed,
}: {
  progress: number;
  failed: boolean;
}) {
  const frames = CONSOLE_SCENES.progress;
  const shown = Math.max(0, frameAt(progress, frames.length));
  return (
    <figure className="flex flex-col gap-1.5">
      <div
        className="job-picture aspect-video"
        data-failed={failed ? "true" : undefined}
      >
        {/* Every moment reached so far, stacked: each newer one fades in on
            top, so the counter never jumps backward. */}
        {frames.slice(0, shown + 1).map((src, i) => (
          // eslint-disable-next-line @next/next/no-img-element -- stacked frames of one picture; next/image's wrapper would break the stack
          <img
            key={src}
            src={src}
            alt=""
            aria-hidden="true"
            className="job-frame"
            style={{ zIndex: i }}
          />
        ))}
      </div>
      <figcaption className="text-xs text-graphite">
        Illustration, not your video: the demo counter assembles as the job
        reports each step.
      </figcaption>
    </figure>
  );
}
