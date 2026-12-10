"use client";

import Image from "next/image";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { usePrefersReducedMotion } from "@/components/console/use-media-query";
import { PageColumn } from "@/components/landing/console-sections";
import { BOOT_DONE_EVENT, bootIsDone } from "@/lib/boot";
import { ASSEMBLY } from "@/lib/counter-scenes";
import { assemblyReadout, videoFrameAt } from "@/lib/journey";
import { cn } from "@/lib/utils";

/*
 * The landing page's opening shot: the headline over a cinematic Blender
 * animation (a 30 fps, motion-blurred video) in which the counter assembles
 * out of a dark void at night: the slab and wall sweep in, the light strip
 * switches on, then each object drops in as a hologram and solidifies under
 * the pendant. It plays by itself once the video can play through and the
 * boot overlay has lifted, and ends on the finished counter; Replay plays it
 * again. The readout is the real render camera of the frame on screen and how
 * many objects have landed.
 *
 * With reduced motion it is the finished shot, still. Before hydration the
 * CSS picks the same still from the same preference: the first frame where
 * the shot will play, the last where it will not. If the video cannot load
 * or the browser refuses to play it, the finished still stays, with Replay.
 */

const LAST_FRAME = ASSEMBLY.cameras.length - 1;
/** The objects sit right of centre; a narrow screen keeps them, not the void. */
const FOCUS_X = 0.6;
/** The phone-sized video serves views no wider, in device pixels, than it is. */
const PHONE_VIDEO_MAX_PX = ASSEMBLY.phoneWidth;

type Playback = "waiting" | "playing" | "done";

export function AssemblyHero({ children }: { children: ReactNode }) {
  const reducedMotion = usePrefersReducedMotion();
  const sectionRef = useRef<HTMLElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [frame, setFrame] = useState(0);
  const [playback, setPlayback] = useState<Playback>("waiting");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const section = sectionRef.current;
    const view = viewRef.current;
    const video = videoRef.current;
    if (reducedMotion || !section || !view || !video) return;

    let ready = false;
    let started = false;
    let visible = false;
    let syncing = 0;
    let shown = -1;

    // The HUD follows the frame the video is showing, read each animation
    // frame. (requestVideoFrameCallback would be exact but goes quiet
    // wherever frames are not composited, which would freeze the readout.)
    const showTime = (seconds: number) => {
      const next = videoFrameAt(seconds, ASSEMBLY.fps, ASSEMBLY.cameras.length);
      if (next !== shown) {
        shown = next;
        setFrame(next);
      }
      const share = video.duration > 0 ? seconds / video.duration : 0;
      section.style.setProperty("--assembly", Math.min(1, share).toFixed(4));
    };
    const sync = () => {
      if (video.paused || video.ended) return;
      syncing = requestAnimationFrame(() => {
        showTime(video.currentTime);
        sync();
      });
    };
    const stopSync = () => cancelAnimationFrame(syncing);

    const fail = () => {
      setFailed(true);
      setFrame(LAST_FRAME);
      setPlayback("done");
      section.style.setProperty("--assembly", "1");
    };
    // Plays once the video can run through without stalling, the overlay is
    // gone, and the shot is on screen.
    const maybeStart = () => {
      if (started || !ready || !bootIsDone() || !visible) return;
      started = true;
      video.play().catch(fail);
    };
    const onReady = () => {
      ready = true;
      maybeStart();
    };
    const onPlay = () => {
      setFailed(false);
      setPlayback("playing");
      sync();
    };
    const onEnded = () => {
      stopSync();
      showTime(video.duration);
      setFrame(LAST_FRAME);
      setPlayback("done");
    };

    video.addEventListener("canplaythrough", onReady);
    video.addEventListener("play", onPlay);
    video.addEventListener("ended", onEnded);
    video.addEventListener("error", fail);
    const ratio = Math.min(window.devicePixelRatio, 2);
    video.src =
      view.clientWidth * ratio <= PHONE_VIDEO_MAX_PX
        ? ASSEMBLY.phoneVideo
        : ASSEMBLY.video;
    video.load();

    const onScreen = new IntersectionObserver(
      (entries) => {
        visible = entries.some((entry) => entry.isIntersecting);
        maybeStart();
      },
      { threshold: 0.25 },
    );
    onScreen.observe(view);
    window.addEventListener(BOOT_DONE_EVENT, maybeStart);
    section.style.setProperty("--assembly", "0");

    return () => {
      stopSync();
      onScreen.disconnect();
      window.removeEventListener(BOOT_DONE_EVENT, maybeStart);
      video.removeEventListener("canplaythrough", onReady);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("error", fail);
      video.pause();
      video.removeAttribute("src");
      video.load();
      section.style.removeProperty("--assembly");
    };
  }, [reducedMotion]);

  const replay = () => {
    const video = videoRef.current;
    if (!video) return;
    setFrame(0);
    video.currentTime = 0;
    // A refusal here leaves the finished still in place, Replay still offered.
    video.play().catch(() => setPlayback("done"));
  };

  const shownFrame = reducedMotion ? LAST_FRAME : frame;
  const done = reducedMotion || playback === "done";
  const voidStyle: CSSProperties = { "--void": ASSEMBLY.voidColor };
  const focus = { objectPosition: `${FOCUS_X * 100}% 50%` };
  return (
    <section
      ref={sectionRef}
      aria-labelledby="hero-heading"
      data-assembly={reducedMotion ? "still" : playback}
      className="assembly"
      style={voidStyle}
    >
      <div className="assembly-stage">
        <div ref={viewRef} className="assembly-view">
          <Image
            src={ASSEMBLY.firstFrame}
            alt=""
            fill
            unoptimized
            loading="eager"
            fetchPriority="high"
            sizes="100vw"
            className="assembly-still-first object-cover"
            style={focus}
          />
          <Image
            src={ASSEMBLY.lastFrame}
            alt="A 3D render of the demo kitchen counter at night, with a cup, a glass, a plate, a fork, a knife and a spoon under a pendant light."
            fill
            unoptimized
            loading="eager"
            sizes="100vw"
            className="assembly-still-last object-cover"
            style={focus}
          />
          {reducedMotion ? null : (
            <video
              ref={videoRef}
              aria-hidden="true"
              muted
              playsInline
              preload="auto"
              disablePictureInPicture
              disableRemotePlayback
              tabIndex={-1}
              data-failed={failed || undefined}
              className="assembly-video absolute inset-0 size-full object-cover"
              style={focus}
            />
          )}
          <div aria-hidden="true" className="assembly-letterbox" />
          <AssemblyHud frame={shownFrame} done={done} />
          {playback === "done" && !reducedMotion ? (
            <button
              type="button"
              onClick={replay}
              className="assembly-replay console-label console-button inline-flex min-h-11 items-center gap-2 rounded-[2px] border border-signal/60 px-3 text-signal hover:bg-signal/15"
            >
              ↻ Replay
            </button>
          ) : null}
        </div>
        <PageColumn
          page={1}
          className="assembly-copy w-full max-sm:[&>p[aria-hidden=true]]:hidden"
        >
          <div className="max-w-[36rem]">{children}</div>
        </PageColumn>
      </div>
    </section>
  );
}

/** The camera readout over the shot. Decoration: the alt text says what it shows. */
function AssemblyHud({ frame, done }: { frame: number; done: boolean }) {
  const camera = ASSEMBLY.cameras[frame];
  const total = ASSEMBLY.objects.length;
  const readout = camera
    ? assemblyReadout(camera, total, ASSEMBLY.lensMm, ASSEMBLY.fstop)
    : null;
  return (
    <div
      aria-hidden="true"
      className="assembly-hud font-readout text-[0.66rem] text-signal sm:text-[0.72rem]"
    >
      <p className="assembly-hud-top flex items-center gap-2">
        <span className="status-dot" />
        {done ? "Assembled" : "Assembling"} · objects {readout?.objects}
      </p>
      {readout ? (
        <p className="assembly-hud-bottom tabular">
          <span className="text-graphite">CAM</span> {readout.optics} ·{" "}
          {readout.distanceM} m · EL {readout.elevation} · AZ {readout.azimuth}{" "}
          <span className="text-graphite">
            · frame {String(frame + 1).padStart(3, "0")}/
            {ASSEMBLY.cameras.length}
          </span>
        </p>
      ) : null}
      <p className={cn("assembly-cue text-warn", !done && "hidden")}>
        Now scan it ↓
      </p>
    </div>
  );
}
