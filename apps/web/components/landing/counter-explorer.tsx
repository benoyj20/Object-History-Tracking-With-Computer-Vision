"use client";

import Image from "next/image";
import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";
import { ClassGlyph, classColor } from "@/components/class-glyph";
import { Readout } from "@/components/console/readout";
import { ArrowIcon } from "@/components/landing/console-header";
import {
  displayName,
  objectHistory,
  type ObjectHistory,
} from "@/lib/counter-history";
import { formatDay, formatOffset, parseLocal } from "@/lib/format";
import type { DemoChange } from "@/lib/landing-demo";
import {
  DEMO_EXPLORER,
  type ExplorerData,
  type ExplorerObject,
  type FractionBox,
} from "@/lib/landing-live";
import {
  betweenText,
  countsAt,
  countsSentence,
  intervalFigure,
  type StoryPhoto,
} from "@/lib/landing-story";
import { APP_PATH, selectionHref } from "@/lib/params";
import { anchorAt, labelRows } from "@/lib/strip-labels";
import { cn } from "@/lib/utils";
import { NO_ZOOM, viewOfCrop } from "@/lib/zoom";

/*
 * The landing page's counter, from `data` (lib/landing-live.ts): by default the
 * Blender render of the demo morning's 9:42 am photo, with every object
 * clickable on its own outline (traced from the render's click map); when the
 * page could read the history service, the newest session's photo, with every
 * object clickable on the detector's box. On load a scan beam sweeps it once:
 * each object's box appears as the beam reaches it (a wireframe render shows in
 * a band behind the beam, when there is one), and an amber lock-on settles on
 * the latest change the photo shows, with its interval. Clicking an object, or
 * its class's button below the print, opens that class's history and locks on
 * and zooms onto it: the print scales into the object's close-up crop, a
 * sharper image fades in over it (the demo's close-up render, or the full-size
 * photo), and the rest of the counter dims. The buttons and the summary table
 * give keyboards and screen readers the same history; the table is also the
 * print's text alternative. The history counts a class, so selecting a class
 * marks every box of it; nothing claims which cup is which.
 */

/**
 * Marks are sized in pixels of a 1600 px wide image (the demo render) and
 * scaled to the photo's longer side, so they look the same on any photo.
 */
const REFERENCE_LONG_SIDE_PX = 1600;
/** Extra hit area around thin cutlery, in reference pixels (about 7 px on screen). */
const HIT_STROKE_PX = 28;
/** Space between an object's box and its lock-on brackets, in reference pixels. */
const RING_PADDING_PX = 30;
/** The scan's lock-on sits this far outside the selection brackets, in reference pixels. */
const LOCK_EXTRA_PX = 22;
/** Lock-on bracket arm length, as a share of the shorter side of the box. */
const BRACKET_ARM_SHARE = 0.32;
/** Fixed navy wash, the console's own background. */
const DIM_COLOR = "oklch(0.12 0.03 258)";
const DIM_OPACITY = 0.6;
/**
 * Grows the undimmed cut-out just past the object's outline, in reference
 * pixels, so the edge stays crisp.
 */
const FOCUS_PADDING_PX = 2;
/** How long the beam takes to cross the counter, in milliseconds. */
const SCAN_MS = 2200;
/** The scan waits for the boot sequence on a first visit. */
const SCAN_DELAY_MS = 600;
const FOCUS_MASK_ID = "counter-focus-mask";
/** Share of the print on screen before the scan runs. */
const SCAN_ARM_SHARE = 0.35;
/** Largest tilt toward the mouse, in degrees. */
const TILT_DEG = 3;
/** The print never grows taller than this share of the viewport (portrait photos). */
const PRINT_MAX_HEIGHT_SVH = 78;

/**
 * Tilts the print toward the pointer and lets the scan overlay drift against
 * it (journey.css applies both, only for a fine pointer with motion allowed).
 * Written straight to CSS variables: a re-render per mouse move would be waste.
 */
function tiltToward(frame: HTMLElement | null, x: number, y: number) {
  if (!frame) return;
  const box = frame.getBoundingClientRect();
  const nx = ((x - box.left) / box.width) * 2 - 1;
  const ny = ((y - box.top) / box.height) * 2 - 1;
  frame.style.setProperty("--tilt-x", `${(nx * TILT_DEG).toFixed(2)}deg`);
  frame.style.setProperty("--tilt-y", `${(-ny * TILT_DEG).toFixed(2)}deg`);
  frame.style.setProperty("--drift-x", nx.toFixed(3));
  frame.style.setProperty("--drift-y", ny.toFixed(3));
}

function resetTilt(frame: HTMLElement | null) {
  for (const name of ["--tilt-x", "--tilt-y", "--drift-x", "--drift-y"]) {
    frame?.style.removeProperty(name);
  }
}

/** Everything the explorer shows, derived once from its data. */
interface Story {
  data: ExplorerData;
  live: boolean;
  viewW: number;
  viewH: number;
  /** Reference pixels to image pixels. */
  px: number;
  staged: StoryPhoto | undefined;
  first: StoryPhoto | undefined;
  last: StoryPhoto | undefined;
  /** "UTC−5", the staged photo's offset. */
  zone: string;
  /** "Dec 1", the staged photo's day. */
  day: string;
  /** Classes on the counter in the staged photo: boxed, or confirmed there. */
  classes: string[];
  histories: ReadonlyMap<string, ObjectHistory>;
  onCounter: string;
  lockedObjects: ExplorerObject[];
  lockedReadout: string | null;
}

function changeVerb(change: DemoChange): string {
  return change.change === "added" ? "put down" : "taken away";
}

function readStory(data: ExplorerData): Story {
  const { photos, changes, stagedIndex } = data;
  const staged = photos[stagedIndex];
  const counts = countsAt(photos, changes, stagedIndex);
  // The objects' own order, then any class confirmed here that has no box in
  // this photo (a detector miss): it has a history, but nothing to click.
  const classes = [
    ...new Set([
      ...data.objects.map((o) => o.className),
      ...[...counts.entries()]
        .filter(([, n]) => n > 0)
        .map(([name]) => name)
        .sort(),
    ]),
  ];
  const zone = staged ? formatOffset(parseLocal(staged.iso).offset) : "";
  const locked = changes.filter((c) => c.toIndex <= stagedIndex).at(-1);
  const from = locked ? photos[locked.fromIndex] : undefined;
  const to = locked ? photos[locked.toIndex] : undefined;
  return {
    data,
    live: data.source.kind === "live",
    viewW: data.print.widthPx,
    viewH: data.print.heightPx,
    px:
      Math.max(data.print.widthPx, data.print.heightPx) /
      REFERENCE_LONG_SIDE_PX,
    staged,
    first: photos[0],
    last: photos.at(-1),
    zone,
    day: staged ? formatDay(staged.iso) : "",
    classes,
    histories: new Map(
      classes.map((name) => [
        name,
        objectHistory(name, photos, changes, stagedIndex),
      ]),
    ),
    onCounter: countsSentence(counts),
    lockedObjects: data.objects.filter(
      (o) => o.className === locked?.className,
    ),
    lockedReadout:
      locked && from && to
        ? `${locked.className} · ${changeVerb(locked)} · ${betweenText(from.time, to.time)} ${zone}`
        : null,
  };
}

/** "Dec 1, 9:00–9:45 am (UTC−5)": the span of the story's photos. */
function spanText(story: Story): string {
  const { first, last } = story;
  if (!first || !last) return "";
  const zone = formatOffset(parseLocal(last.iso).offset);
  const firstDay = formatDay(first.iso);
  const lastDay = formatDay(last.iso);
  return firstDay === lastDay
    ? `${firstDay}, ${intervalFigure(first.time, last.time)} (${zone})`
    : `${firstDay}, ${first.time} – ${lastDay}, ${last.time} (${zone})`;
}

/** The summary sentence; the shared one says "all morning", which fits only the demo. */
function storyText(story: Story, history: ObjectHistory): string {
  const changed = story.data.changes.some(
    (c) => c.className === history.className,
  );
  if (!changed && story.live) return "No changes in this session.";
  return history.story;
}

function boxPath(box: FractionBox, viewW: number, viewH: number): string {
  const x0 = box.x * viewW;
  const y0 = box.y * viewH;
  return `M${x0} ${y0}H${x0 + box.w * viewW}V${y0 + box.h * viewH}H${x0}Z`;
}

/** The object's traced outline, or its box when it has none. */
function shapeOf(object: ExplorerObject, story: Story): string {
  return object.outline ?? boxPath(object.box, story.viewW, story.viewH);
}

function SourceNote({ story }: { story: Story }) {
  const { source } = story.data;
  if (source.kind === "live") {
    return (
      <div className="flex flex-col gap-1.5">
        <p className="console-label inline-flex w-fit flex-wrap items-center gap-2 rounded-[2px] border border-signal/70 bg-surface px-2 py-1 text-ink">
          <span className="status-dot" aria-hidden="true" />
          Your latest session · {source.sessionTitle}
        </p>
        <p className="text-sm text-graphite">
          Read from the history service as this page loaded:{" "}
          <span className="text-ink">{source.description}</span>.
        </p>
      </div>
    );
  }
  return (
    <p className="console-label inline-flex w-fit items-center rounded-[2px] border border-rule-strong bg-surface px-2 py-1 text-graphite">
      {source.unavailable
        ? `Synthetic demo (${source.unavailable}) · rendered in Blender, not a real kitchen`
        : "Rendered in Blender · not a real kitchen · demo history"}
    </p>
  );
}

function IntroText({ story }: { story: Story }) {
  const time = story.staged?.time ?? "";
  if (!story.live) {
    return (
      <p className="text-lg leading-snug text-graphite">
        This is the counter at {time} on {story.day}. Click an object to lock
        on, zoom in, and read what the console logged about it that morning.
      </p>
    );
  }
  return (
    <p className="text-lg leading-snug text-graphite">
      This is your counter at {time} on {story.day} ({story.zone}),{" "}
      {story.data.stagedBecause === "latest-change"
        ? "the photo that confirmed the session's latest change"
        : "the session's last photo"}
      . Click an object to lock on, zoom in, and read what the console logged
      about it in that session.
    </p>
  );
}

export function CounterExplorer({
  data = DEMO_EXPLORER,
  intro,
}: {
  data?: ExplorerData;
  intro?: ReactNode;
}) {
  const story = useMemo(() => readStory(data), [data]);
  const [selected, setSelected] = useState(data.defaultSelection ?? "");
  const [hovered, setHovered] = useState<string | null>(null);
  // The object zoomed onto; a class can have several.
  const [zoomedKey, setZoomedKey] = useState<string | null>(null);
  // The full-size photo loads only once someone zooms in.
  const [zoomWanted, setZoomWanted] = useState(false);
  const history = story.histories.get(selected);

  const zoomInOn = (className: string, key?: string) => {
    const target =
      data.objects.find((o) => o.key === key) ??
      data.objects.find((o) => o.className === className);
    setSelected(className);
    setZoomedKey(target?.key ?? null);
    if (target) setZoomWanted(true);
  };

  // An intro, when given, shares the first row with this section's heading on
  // wide screens, so the print starts inside the first viewport.
  return (
    <div className="grid grid-cols-1 gap-x-10 gap-y-10 lg:grid-cols-12 lg:gap-y-12">
      {intro ? <div className="min-w-0 lg:col-span-7">{intro}</div> : null}
      <div
        className={cn(
          "flex max-w-[60ch] min-w-0 flex-col gap-3",
          intro
            ? "lg:col-span-5 lg:self-end lg:border-l lg:border-rule-strong lg:pb-1 lg:pl-8"
            : "lg:col-span-12",
        )}
      >
        <h2
          id="counter-heading"
          className="font-display text-[1.9rem] leading-[1.05] font-extrabold tracking-[-0.02em] text-ink sm:text-[2.4rem] lg:text-[2.1rem]"
        >
          Click anything on the counter.
        </h2>
        <IntroText story={story} />
        <SourceNote story={story} />
      </div>

      <div className="grid grid-cols-1 items-start gap-8 lg:col-span-12 lg:grid-cols-[minmax(0,8fr)_minmax(0,4.6fr)] lg:gap-10">
        <div className="flex min-w-0 flex-col gap-5">
          <Print
            story={story}
            selected={selected}
            hovered={hovered}
            zoomedKey={zoomedKey}
            loadZoom={zoomWanted}
            onHover={setHovered}
            onZoomIn={zoomInOn}
            onZoomOut={() => setZoomedKey(null)}
          />
          <div
            role="group"
            aria-label="Objects on the counter"
            className="flex flex-wrap gap-2"
          >
            {story.classes.map((className) => {
              const pressed = className === selected;
              return (
                <button
                  key={className}
                  type="button"
                  aria-pressed={pressed}
                  onClick={() => zoomInOn(className)}
                  className={cn(
                    "console-button inline-flex min-h-11 items-center gap-2 rounded-[2px] border py-1 pr-3.5 pl-2 text-[0.95rem] font-semibold",
                    pressed
                      ? "border-ink bg-ink text-stone"
                      : "border-rule-strong bg-surface text-ink hover:border-signal",
                  )}
                >
                  <ClassGlyph
                    name={className}
                    variant="pencil"
                    className={pressed ? "text-stone" : undefined}
                  />
                  {displayName(className)}
                </button>
              );
            })}
          </div>
        </div>

        {history ? <HistorySheet story={story} history={history} /> : null}
      </div>

      <div className="min-w-0 lg:col-span-12">
        <SummaryTable
          story={story}
          selected={selected}
          onSelect={setSelected}
        />
      </div>
    </div>
  );
}

function Print({
  story,
  selected,
  hovered,
  zoomedKey,
  loadZoom,
  onHover,
  onZoomIn,
  onZoomOut,
}: {
  story: Story;
  selected: string;
  hovered: string | null;
  zoomedKey: string | null;
  loadZoom: boolean;
  onHover: (className: string | null) => void;
  onZoomIn: (className: string, key: string) => void;
  onZoomOut: () => void;
}) {
  const figureRef = useRef<HTMLElement>(null);
  const tiltRef = useRef<HTMLDivElement>(null);
  // Each replay remounts the scan layer, which restarts its one-shot animation.
  const [scanRun, setScanRun] = useState(0);
  // The scan waits until the print is on screen: it sits below the assembly.
  const [armed, setArmed] = useState(false);
  const { data, viewW, viewH, px } = story;
  const objects = data.objects;
  const selectedObjects = objects.filter((o) => o.className === selected);
  const labelled = new Set([selected, ...(hovered ? [hovered] : [])]);
  const focused = objects.find((o) => o.key === zoomedKey) ?? null;
  const zoomed = focused !== null;
  const view = focused ? viewOfCrop(focused.closeup) : NO_ZOOM;
  // Smaller objects paint last, so a box inside a bigger one stays clickable.
  const paintOrder = [...objects].sort(
    (a, b) => b.box.w * b.box.h - a.box.w * a.box.h,
  );
  const time = story.staged?.time ?? "";
  const alt = story.live
    ? `Your counter at ${time}, ${story.day}, with ${story.onCounter} on it by the confirmed counts. The table below lists each one's history.`
    : `A 3D render of a kitchen counter with ${story.onCounter} on it. The table below lists each one's history.`;

  // The zoom-out button unmounts as the print zooms out; keep focus in the
  // figure rather than letting it fall back to the page.
  const zoomOut = () => {
    const figure = figureRef.current;
    if (figure?.contains(document.activeElement)) figure.focus();
    onZoomOut();
  };

  useEffect(() => {
    const figure = figureRef.current;
    if (!figure || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setArmed(true);
        observer.disconnect();
      },
      { threshold: SCAN_ARM_SHARE },
    );
    observer.observe(figure);
    return () => observer.disconnect();
  }, []);

  // Zoomed in, the print lies flat.
  useEffect(() => {
    if (zoomed) resetTilt(tiltRef.current);
  }, [zoomed]);

  useEffect(() => {
    if (!zoomed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const figure = figureRef.current;
      if (figure?.contains(document.activeElement)) figure.focus();
      onZoomOut();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [zoomed, onZoomOut]);

  // Clicking the object already zoomed in on zooms back out.
  const onObjectClick = (object: ExplorerObject) => {
    if (object.key === zoomedKey) zoomOut();
    else onZoomIn(object.className, object.key);
  };

  // Hover outlines are for a mouse; a tap selects straight away.
  const hoverHandlers = (className: string) => ({
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType === "mouse") onHover(className);
    },
    onPointerLeave: () => onHover(null),
  });

  return (
    <figure
      ref={figureRef}
      tabIndex={-1}
      className="relative mx-auto w-full outline-none"
      // A portrait photo would otherwise run far below the fold.
      style={{
        maxWidth: `calc(${(viewW / viewH).toFixed(4)} * ${PRINT_MAX_HEIGHT_SVH}svh)`,
      }}
      onPointerMove={(event) => {
        if (event.pointerType === "mouse" && !zoomed) {
          tiltToward(tiltRef.current, event.clientX, event.clientY);
        }
      }}
      onPointerLeave={() => resetTilt(tiltRef.current)}
    >
      <p className="sr-only" aria-live="polite">
        {focused
          ? `Zoomed in on the ${focused.className}. Press Escape to see the whole counter.`
          : ""}
      </p>
      <div
        ref={tiltRef}
        className="tilt-frame console-frame glow-line bg-sunken p-2 sm:p-2.5"
      >
        <div
          data-zoomed={zoomed}
          className="relative overflow-hidden bg-sunken"
          style={{ aspectRatio: `${viewW} / ${viewH}` }}
        >
          {/* Everything that zooms moves together: the print, the close-ups
              laid over their crops, and the outlines. */}
          <div
            className="counter-stage absolute inset-0 origin-top-left"
            style={{
              transform: `translate(${view.x * 100}%, ${view.y * 100}%) scale(${view.scale})`,
            }}
          >
            {/* The demo render ships pre-sized (1600 px WebP, ~30 KB) and a
                live photo comes through the app's photo relay, so both skip
                the optimizer, which the local-only host check would refuse.
                Below the assembly, so it loads as the visitor scrolls. */}
            <Image
              src={data.print.src}
              alt={alt}
              fill
              unoptimized
              loading="lazy"
              sizes="(min-width: 1024px) 58vw, 100vw"
              className="object-cover"
            />
            {data.print.zoomSrc && loadZoom ? (
              <div
                aria-hidden="true"
                data-shown={zoomed}
                className="closeup-layer pointer-events-none absolute inset-0"
              >
                <Image
                  src={data.print.zoomSrc}
                  alt=""
                  fill
                  unoptimized
                  sizes="(min-width: 1024px) 58vw, 100vw"
                  className="object-cover"
                />
              </div>
            ) : null}
            {objects.map(({ key, closeup }) =>
              closeup.src ? (
                <div
                  key={key}
                  aria-hidden="true"
                  data-shown={focused?.key === key}
                  className="closeup-layer pointer-events-none absolute"
                  style={{
                    left: `${closeup.x * 100}%`,
                    top: `${closeup.y * 100}%`,
                    width: `${closeup.w * 100}%`,
                    height: `${closeup.h * 100}%`,
                  }}
                >
                  {/* Each close-up fills the frame once zoomed, so it is
                      sized like the print. */}
                  <Image
                    src={closeup.src}
                    alt=""
                    fill
                    unoptimized
                    loading="lazy"
                    fetchPriority="low"
                    sizes="(min-width: 1024px) 58vw, 100vw"
                    className="object-cover"
                  />
                </div>
              ) : null,
            )}
            <svg
              aria-hidden="true"
              viewBox={`0 0 ${viewW} ${viewH}`}
              className="absolute inset-0 size-full"
            >
              <defs>
                <mask
                  id={FOCUS_MASK_ID}
                  maskUnits="userSpaceOnUse"
                  x={0}
                  y={0}
                  width={viewW}
                  height={viewH}
                >
                  <rect width={viewW} height={viewH} fill="#fff" />
                  {selectedObjects.map((object) => (
                    <path
                      key={object.key}
                      d={shapeOf(object, story)}
                      fill="#000"
                      stroke="#000"
                      strokeWidth={FOCUS_PADDING_PX * 2 * px}
                      strokeLinejoin="round"
                    />
                  ))}
                </mask>
              </defs>
              {/* Zoomed in, the counter around the object zooms back out. */}
              <rect
                width={viewW}
                height={viewH}
                fill="transparent"
                pointerEvents={zoomed ? "all" : "none"}
                onClick={zoomOut}
                className="cursor-zoom-out"
              />
              <rect
                width={viewW}
                height={viewH}
                fill={DIM_COLOR}
                fillOpacity={DIM_OPACITY}
                mask={`url(#${FOCUS_MASK_ID})`}
                pointerEvents="none"
                className="counter-dim"
              />
              {paintOrder.map((object) => {
                const isSelected = object.className === selected;
                const isHovered = object.className === hovered && !isSelected;
                const color = classColor(object.className);
                return (
                  <path
                    key={object.key}
                    d={shapeOf(object, story)}
                    onClick={() => onObjectClick(object)}
                    {...hoverHandlers(object.className)}
                    pointerEvents="all"
                    fill={isHovered ? color : "transparent"}
                    fillOpacity={isHovered ? 0.14 : 1}
                    stroke={isHovered ? color : "transparent"}
                    strokeWidth={isHovered ? 3 : HIT_STROKE_PX * px}
                    strokeDasharray={isHovered ? "10 7" : undefined}
                    strokeLinejoin="round"
                    vectorEffect={isHovered ? "non-scaling-stroke" : undefined}
                    className={
                      object.key === zoomedKey
                        ? "cursor-zoom-out"
                        : "cursor-zoom-in"
                    }
                  />
                );
              })}
              {selectedObjects.map((object) => (
                <LockOn
                  key={`${selected}-${object.key}`}
                  story={story}
                  object={object}
                  color={classColor(object.className)}
                />
              ))}
            </svg>
          </div>
          {/* Hidden, not unmounted, while zoomed: leaving a zoom must not
              replay the scan. */}
          <ScanLayer
            key={scanRun}
            story={story}
            armed={armed}
            hidden={zoomed}
          />
          {objects
            .filter((o) => labelled.has(o.className))
            .map((object) => (
              <span
                key={object.key}
                aria-hidden="true"
                className="counter-label console-label pointer-events-none absolute -translate-y-full rounded-[2px] bg-stone/85 px-1.5 py-0.5 text-[0.68rem] leading-tight sm:text-[0.74rem]"
                style={{
                  left: `${object.box.x * 100}%`,
                  // Above the selection ring, which pads the box,
                  // and never above the photo's top edge (the label sits on its baseline).
                  top: `max(1.35rem, calc(${(object.box.y - (RING_PADDING_PX * px) / viewH) * 100}% - 0.15rem))`,
                  color: classColor(object.className),
                }}
              >
                {object.className === selected
                  ? object.className
                  : `${object.className} · click to zoom in`}
              </span>
            ))}
          {focused ? (
            <button
              type="button"
              onClick={zoomOut}
              className="console-button absolute top-2.5 left-2.5 z-10 inline-flex min-h-11 items-center gap-2 rounded-[2px] border border-signal bg-stone/90 py-1 pr-3.5 pl-2.5 text-[0.95rem] font-semibold text-ink hover:bg-surface"
            >
              <ZoomOutIcon className="size-4" />
              Whole counter
            </button>
          ) : null}
        </div>
        <figcaption className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 pt-2.5 text-xs text-graphite">
          <span className="font-readout text-[0.8rem] text-ink">
            {focused ? `Close-up of the ${focused.className} · ` : ""}
            {story.day}, {time} {story.zone} · frame {data.stagedIndex + 1} of{" "}
            {data.photos.length}
          </span>
          <span className="flex items-center gap-3">
            <span>
              {story.live
                ? "Boxes by the detector, from the history service."
                : "Rendered in Blender, not a real kitchen."}
            </span>
            {zoomed ? null : (
              <button
                type="button"
                onClick={() => setScanRun((run) => run + 1)}
                className="console-label console-button inline-flex min-h-11 items-center rounded-[2px] px-2 text-signal hover:text-ink motion-reduce:hidden"
              >
                Rescan
              </button>
            )}
          </span>
        </figcaption>
      </div>
    </figure>
  );
}

function ZoomOutIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
    >
      <circle cx="6.75" cy="6.75" r="4.75" />
      <path d="M4.5 6.75h4.5M10.3 10.3l3.7 3.7" />
    </svg>
  );
}

/** Corner brackets around an object's box, padded, in image pixels. */
function bracketPath(box: FractionBox, story: Story, padding: number): string {
  const { viewW, viewH } = story;
  const x0 = box.x * viewW - padding;
  const y0 = box.y * viewH - padding;
  const x1 = (box.x + box.w) * viewW + padding;
  const y1 = (box.y + box.h) * viewH + padding;
  const arm = Math.min(x1 - x0, y1 - y0) * BRACKET_ARM_SHARE;
  return [
    `M${x0} ${y0 + arm}V${y0}H${x0 + arm}`,
    `M${x1 - arm} ${y0}H${x1}V${y0 + arm}`,
    `M${x1} ${y1 - arm}V${y1}H${x1 - arm}`,
    `M${x0 + arm} ${y1}H${x0}V${y1 - arm}`,
  ].join("");
}

function boxCentre(box: FractionBox, story: Story): string {
  return `${(box.x + box.w / 2) * story.viewW}px ${(box.y + box.h / 2) * story.viewH}px`;
}

/** A selected object's lock-on: brackets that snap in around its box. */
function LockOn({
  story,
  object,
  color,
}: {
  story: Story;
  object: ExplorerObject;
  color: string;
}) {
  return (
    <path
      d={bracketPath(object.box, story, RING_PADDING_PX * story.px)}
      fill="none"
      stroke={color}
      strokeWidth={3}
      strokeLinecap="square"
      vectorEffect="non-scaling-stroke"
      pointerEvents="none"
      className="lock-select"
      style={{ transformOrigin: boxCentre(object.box, story) }}
    />
  );
}

/**
 * The one-shot scan over the whole counter: the beam, the wireframe band
 * trailing it (when there is one), each object's box as the beam reaches it,
 * then the amber lock-on on the latest change and its readout. Decoration
 * over the print; at rest (and with reduced motion) it shows the boxes,
 * lock-on and readout.
 */
function ScanLayer({
  story,
  armed,
  hidden,
}: {
  story: Story;
  armed: boolean;
  hidden: boolean;
}) {
  const { data, viewW, viewH, px } = story;
  const style: CSSProperties = {
    "--scan-ms": `${SCAN_MS}ms`,
    "--scan-delay": `${SCAN_DELAY_MS}ms`,
  };
  return (
    <div
      aria-hidden="true"
      data-scan={armed ? "run" : "wait"}
      style={style}
      className={cn(
        "pointer-events-none absolute inset-0 transition-opacity duration-200 motion-reduce:transition-none",
        hidden && "opacity-0",
      )}
    >
      {data.print.wireframe ? (
        <Image
          src={data.print.wireframe}
          alt=""
          fill
          unoptimized
          sizes="(min-width: 1024px) 58vw, 100vw"
          className="scan-wire object-cover"
        />
      ) : null}
      <svg
        viewBox={`0 0 ${viewW} ${viewH}`}
        className="absolute inset-0 size-full"
      >
        {data.objects.map((object) => (
          <rect
            key={object.key}
            x={object.box.x * viewW}
            y={object.box.y * viewH}
            width={object.box.w * viewW}
            height={object.box.h * viewH}
            fill="none"
            stroke="var(--signal)"
            strokeOpacity={0.7}
            strokeWidth={1.5}
            strokeDasharray="8 6"
            vectorEffect="non-scaling-stroke"
            className="scan-found"
            style={{ "--at": object.box.y + object.box.h }}
          />
        ))}
        {story.lockedObjects.map((object) => (
          <path
            key={object.key}
            d={bracketPath(
              object.box,
              story,
              (RING_PADDING_PX + LOCK_EXTRA_PX) * px,
            )}
            fill="none"
            stroke="var(--warn)"
            strokeWidth={3}
            strokeLinecap="square"
            vectorEffect="non-scaling-stroke"
            className="lock-on"
            style={{ transformOrigin: boxCentre(object.box, story) }}
          />
        ))}
      </svg>
      <div className="scan-beam" />
      {story.lockedReadout ? (
        <p className="scan-after console-label absolute right-2 bottom-2 max-w-[calc(100%-1rem)] rounded-[2px] border border-warn/60 bg-stone/90 px-2.5 py-1.5 text-warn">
          <Readout text={story.lockedReadout} className="whitespace-normal" />
        </p>
      ) : null}
    </div>
  );
}

function HistorySheet({
  story,
  history,
}: {
  story: Story;
  history: ObjectHistory;
}) {
  const { data } = story;
  const name = displayName(history.className);
  const lower = history.className;
  const there = (history.counts[data.stagedIndex] ?? 0) > 0;
  const total = data.photos.length;
  const consoleLink =
    data.source.kind === "live"
      ? {
          href: selectionHref({
            session: data.source.sessionId,
            photo: data.source.photoId,
            focus: history.className,
          }),
          text: "Open this session in the console",
        }
      : { href: APP_PATH, text: "Ask about it in the demo console" };
  return (
    <aside
      aria-labelledby="counter-history-title"
      className="console-frame flex min-w-0 flex-col gap-5 bg-surface/80 p-5 sm:p-6"
    >
      {/* Announces the new history when a button changes it. */}
      <p className="sr-only" aria-live="polite">
        Showing the {lower}&apos;s history.
      </p>
      <div className="flex flex-col gap-2">
        <h3
          id="counter-history-title"
          className="font-display flex items-center gap-3 text-[1.9rem] leading-none font-extrabold tracking-[-0.02em] text-ink sm:text-[2.1rem]"
        >
          <ClassGlyph
            name={history.className}
            variant="pencil"
            className="size-9 [&>svg]:size-6"
          />
          {name}
        </h3>
        <p className="text-sm text-graphite">
          {story.live ? "This session" : "Demo morning"}, {spanText(story)}
        </p>
        <p className="console-label mt-1 inline-flex w-fit items-center gap-2 rounded-[2px] border border-rule-strong px-2.5 py-1.5 text-ink">
          <span
            aria-hidden="true"
            className={cn(
              "size-2 rounded-full border-[1.5px] border-ink",
              there && "bg-ink",
            )}
          />
          {there
            ? "On the counter in this photo"
            : "Not on the counter in this photo"}
        </p>
      </div>

      <MorningStrip story={story} history={history} />

      <ol className="flex flex-col border-t border-rule-strong">
        {history.entries.map((entry) => (
          <li
            key={entry.key}
            className="grid grid-cols-[5.25rem_1.25rem_minmax(0,1fr)] items-start gap-2.5 border-b border-rule py-3 text-[0.95rem] leading-snug"
          >
            <span className="font-readout pt-0.5 text-right text-[0.72rem] text-graphite tabular">
              {entry.time}
            </span>
            <EntryMark kind={entry.mark} />
            <span
              className={cn(
                "min-w-0",
                entry.relation === "after" ? "text-graphite" : "text-ink",
              )}
            >
              <span className="font-semibold">{entry.title}</span>{" "}
              <span className="text-graphite">{entry.detail}</span>
            </span>
          </li>
        ))}
      </ol>

      <div className="flex flex-col gap-3 text-sm text-graphite">
        <p>
          Seen in {history.photosSeen} of {total} photos
          {history.slips === 0
            ? ", never missed while there."
            : `, missed in ${history.slips} while still there.`}{" "}
          The console counts every {lower} on the counter; it does not follow
          one particular {lower}.
        </p>
        <Link
          href={consoleLink.href}
          className="inline-flex min-h-11 w-fit items-center gap-2 font-semibold text-signal underline decoration-rule-strong decoration-1 underline-offset-4 hover:decoration-signal"
        >
          {consoleLink.text}
          <ArrowIcon className="size-4" />
        </Link>
      </div>
    </aside>
  );
}

/** Font size of a change's label over the strip, in strip units. */
const STRIP_LABEL_SIZE = 11;
/** Height of one row of change labels, in strip units. */
const STRIP_LABEL_ROW = 13;
/** The strip's line of photo dots, in strip units from the top of the drawing. */
const STRIP_LINE_Y = 50;
/** A change bracket's bar sits this far from the line; its ticks run 5 units each way. */
const BRACKET_OFFSET = 29;
/** A change label's near edge sits this far from the line, past its bracket. */
const LABEL_OFFSET = 40;
/** A label's text rises about this far above its baseline, in strip units. */
const LABEL_ASCENT = 9;
/** Room under the last row of put-down labels for the first and last times. */
const STRIP_FOOT = 24;

/**
 * The session at a glance: one dot per photo (solid when the class was there,
 * hollow when not, dashed when the detector missed it), a coloured run while
 * it was on the counter, a ring on this photo (named in a legend above the
 * strip, so no label crowds the line), and a bracket for each change:
 * taken away above the line, put down below it, so neighbouring changes,
 * which alternate, never share a row. Two changes of one kind close enough to
 * collide stack outward, each moved label joined to its bracket by a leader.
 * The entries list carries the same facts as text.
 */
function MorningStrip({
  story,
  history,
}: {
  story: Story;
  history: ObjectHistory;
}) {
  const n = history.counts.length;
  const left = 14;
  const right = 386;
  const gap = (right - left) / Math.max(n - 1, 1);
  // A long video session has many photos: the dots shrink to stay apart.
  const dotR = Math.min(6, gap * 0.4);
  const xAt = (i: number) => left + gap * i;
  const color = classColor(history.className);
  const own = story.data.changes.filter(
    (c) => c.className === history.className,
  );
  const stagedX = xAt(story.data.stagedIndex);
  const bounds = { left, right, fontSize: STRIP_LABEL_SIZE };
  const midOf = (change: DemoChange) =>
    (xAt(change.fromIndex) + xAt(change.toIndex)) / 2;
  const removed = own.filter((change) => change.change === "removed");
  const added = own.filter((change) => change.change === "added");
  const removedRows = labelRows(
    removed.map((change) => ({ x: midOf(change), text: changeVerb(change) })),
    bounds,
  );
  const addedRows = labelRows(
    added.map((change) => ({ x: midOf(change), text: changeVerb(change) })),
    bounds,
  );
  // Each extra row of labels makes the strip taller by one row on its side.
  const lift = Math.max(0, ...removedRows) * STRIP_LABEL_ROW;
  const drop = Math.max(0, ...addedRows) * STRIP_LABEL_ROW;
  /** Baseline of the lowest row of put-down labels. */
  const footY = STRIP_LINE_Y + LABEL_OFFSET + LABEL_ASCENT + drop;
  /** Above the line (-1) for taken away, below it (1) for put down. */
  const changeMark = (change: DemoChange, row: number, side: 1 | -1) => {
    const x1 = xAt(change.fromIndex);
    const x2 = xAt(change.toIndex);
    const mid = midOf(change);
    const bar = STRIP_LINE_Y + side * BRACKET_OFFSET;
    const away = LABEL_OFFSET + row * STRIP_LABEL_ROW;
    // Text sits on its baseline, so below the line it starts one ascent lower.
    const baseline =
      side === -1 ? STRIP_LINE_Y - away : STRIP_LINE_Y + away + LABEL_ASCENT;
    // The leader runs from the bracket's bar to the label's near edge.
    const labelEdge = side === -1 ? baseline + 3 : baseline - LABEL_ASCENT;
    return (
      <g key={`${change.change}-${change.toIndex}`}>
        <path
          d={`M${x1} ${bar - 5}v10M${x2} ${bar - 5}v10M${x1} ${bar}h${x2 - x1}`}
          stroke="var(--ink)"
          strokeWidth={1.4}
          fill="none"
        />
        {row > 0 ? (
          <line
            x1={mid}
            y1={labelEdge}
            x2={mid}
            y2={bar}
            stroke="var(--graphite)"
            strokeWidth={1}
            strokeDasharray="2 2"
          />
        ) : null}
        <text
          x={mid}
          y={baseline}
          textAnchor={anchorAt(mid, left, right)}
          fontSize={STRIP_LABEL_SIZE}
          fill="var(--ink)"
        >
          {changeVerb(change)}
        </text>
      </g>
    );
  };
  // Decorative: the "On the counter in this photo" line and the entries list
  // below say the same in words.
  return (
    <div
      aria-hidden="true"
      className="flex w-full max-w-[26rem] flex-col gap-1"
    >
      <p className="font-readout flex items-center gap-1.5 text-[0.72rem] text-graphite">
        <svg viewBox="0 0 16 16" className="size-3.5 shrink-0">
          <circle
            cx={8}
            cy={8}
            r={6}
            fill="none"
            stroke={color}
            strokeWidth={2}
          />
        </svg>
        this photo
      </p>
      <svg
        viewBox={`0 0 400 ${lift + footY + STRIP_FOOT}`}
        className="h-auto w-full"
      >
        <g transform={`translate(0 ${lift})`}>
          <line
            x1={left}
            y1={STRIP_LINE_Y}
            x2={right}
            y2={STRIP_LINE_Y}
            stroke="var(--rule-strong)"
            strokeWidth={2}
          />
          {history.counts.slice(1).map((count, k) => {
            const there = count > 0 && (history.counts[k] ?? 0) > 0;
            return there ? (
              <line
                key={k}
                x1={xAt(k)}
                y1={STRIP_LINE_Y}
                x2={xAt(k + 1)}
                y2={STRIP_LINE_Y}
                stroke={color}
                strokeWidth={4}
              />
            ) : null;
          })}
          {removed.map((change, k) =>
            changeMark(change, removedRows[k] ?? 0, -1),
          )}
          {added.map((change, k) => changeMark(change, addedRows[k] ?? 0, 1))}
          {history.counts.map((count, i) => {
            const missed = count > 0 && (history.boxes[i] ?? 0) < count;
            return (
              <g key={i}>
                <circle
                  cx={xAt(i)}
                  cy={STRIP_LINE_Y}
                  r={count > 0 ? dotR : dotR - 1}
                  fill={count > 0 && !missed ? "var(--ink)" : "var(--surface)"}
                  stroke={count > 0 ? "var(--ink)" : "var(--graphite)"}
                  strokeWidth={1.5}
                  strokeDasharray={missed ? "2.5 2" : undefined}
                />
                {count > 1 ? (
                  <text
                    x={xAt(i)}
                    y={STRIP_LINE_Y - 10}
                    textAnchor="middle"
                    fontSize={10}
                    fontWeight={700}
                    fill="var(--ink)"
                  >
                    {count}
                  </text>
                ) : null}
              </g>
            );
          })}
          <circle
            cx={stagedX}
            cy={STRIP_LINE_Y}
            r={11}
            fill="none"
            stroke={color}
            strokeWidth={2}
          />
          <text x={left} y={footY + 16} fontSize={11} fill="var(--graphite)">
            {story.first?.time}
          </text>
          <text
            x={right}
            y={footY + 16}
            textAnchor="end"
            fontSize={11}
            fill="var(--graphite)"
          >
            {story.last?.time}
          </text>
        </g>
      </svg>
    </div>
  );
}

/** Solid dot: seen in a photo. Hairline bracket: between two photos. */
function EntryMark({ kind }: { kind: "seen" | "between" }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="mt-0.5 size-5 shrink-0 text-ink"
      role="img"
      aria-label={kind === "seen" ? "Seen in a photo" : "Between two photos"}
    >
      {kind === "seen" ? (
        <circle cx="12" cy="12" r="5" fill="currentColor" />
      ) : (
        <path
          d="M4 7v10M20 7v10M4 12h16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

function SummaryTable({
  story,
  selected,
  onSelect,
}: {
  story: Story;
  selected: string;
  onSelect: (className: string) => void;
}) {
  return (
    <div className="flex flex-col gap-4 pt-6">
      <h3
        id="counter-table-heading"
        className="font-display text-[1.6rem] leading-tight font-extrabold tracking-[-0.02em] text-ink sm:text-[1.9rem]"
      >
        Everything on the counter at {story.staged?.time}
      </h3>
      {/* On a phone each object is one stacked entry; from 640 px it is a
          table. Only one of the two is displayed, so assistive technology
          reads the history once. */}
      <ul
        aria-labelledby="counter-table-heading"
        className="flex flex-col border-t border-rule-strong sm:hidden"
      >
        {story.classes.map((className) => {
          const history = story.histories.get(className);
          const isSelected = className === selected;
          return (
            <li
              key={className}
              className={cn(
                "flex flex-col gap-1.5 border-b border-rule-strong px-1 pt-1.5 pb-3.5",
                isSelected && "bg-sunken",
              )}
            >
              <ObjectButton
                className={className}
                pressed={isSelected}
                onSelect={onSelect}
              />
              <p className="px-1.5 text-[0.95rem] text-ink">
                <span className="font-legend mr-1.5 text-[0.68rem] text-graphite">
                  On the counter since
                </span>
                {history?.since}
              </p>
              <p className="px-1.5 text-[0.95rem] text-graphite">
                {history ? storyText(story, history) : null}
              </p>
            </li>
          );
        })}
      </ul>
      <table
        aria-labelledby="counter-table-heading"
        className="hidden w-full border-collapse text-[0.95rem] sm:table"
      >
        <thead>
          <tr className="border-b border-rule-strong">
            {[
              "Object",
              "On the counter since",
              story.live ? "This session" : "This morning",
            ].map((label) => (
              <th
                key={label}
                scope="col"
                className="console-label px-2.5 py-2 text-left text-graphite"
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {story.classes.map((className) => {
            const history = story.histories.get(className);
            const isSelected = className === selected;
            return (
              <tr
                key={className}
                className={cn(
                  "border-b border-rule-strong align-middle",
                  isSelected && "bg-sunken",
                )}
              >
                <th scope="row" className="px-1 py-1.5 text-left">
                  <ObjectButton
                    className={className}
                    pressed={isSelected}
                    onSelect={onSelect}
                  />
                </th>
                <td className="px-2.5 py-3 text-ink">{history?.since}</td>
                <td className="px-2.5 py-3 text-graphite">
                  {history ? storyText(story, history) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ObjectButton({
  className,
  pressed,
  onSelect,
}: {
  className: string;
  pressed: boolean;
  onSelect: (className: string) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={`${displayName(className)}: show its history`}
      onClick={() => onSelect(className)}
      className="inline-flex min-h-11 w-fit items-center gap-2.5 rounded-[2px] px-1.5 font-bold text-ink hover:text-signal"
    >
      <ClassGlyph name={className} variant="pencil" />
      {displayName(className)}
    </button>
  );
}
