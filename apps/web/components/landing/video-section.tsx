import Link from "next/link";
import type { CSSProperties } from "react";
import { ArrowIcon, PRIMARY_ACTION } from "@/components/landing/console-header";
import {
  Kicker,
  PageColumn,
  PageHeading,
  revealDelay,
} from "@/components/landing/console-sections";
import { ReadoutPage } from "@/components/landing/readout-page";
import { APP_PATH } from "@/lib/params";
import { VIDEO_PANEL_ID } from "@/lib/video-upload";
import {
  chooseStills,
  illustrativeTrace,
  READS_PER_SECOND,
  STILL_MOTION_SHARE,
  TRACE_SECONDS,
} from "@/lib/video-story";

/*
 * "Film it": the video sessions, given a page of their own. The instrument is
 * a motion trace of a one-minute recording with the console's real rule
 * applied to it: a candidate every half second, kept only after a full still
 * second, long still stretches thinned. The trace itself is drawn for the
 * picture (and says so); the kept frames come from chooseStills(), the same
 * rule as objhist_detection.video_frames. When the section arrives, a
 * playhead sweeps the minute and each kept photo rises as it passes.
 */

const TRACE = illustrativeTrace();
const CANDIDATES = chooseStills(TRACE);
const KEPT = CANDIDATES.filter((c) => c.kept);

/** The SVG's drawing space; it scales with its frame. */
const VIEW_W = 1000;
const VIEW_H = 300;
const PLOT_X0 = 24;
const PLOT_X1 = 976;
const MOTION_TOP = 36;
const MOTION_BASE = 196;
const TICK_BASE = 262;
/** Motion is drawn on a square-root scale, so the 1% still line is visible. */
const MOTION_FULL_SCALE = 0.45;
/** How long the playhead takes to cross the minute, in milliseconds. */
const SWEEP_MS = 5200;

const xAt = (seconds: number) =>
  PLOT_X0 + (seconds / TRACE_SECONDS) * (PLOT_X1 - PLOT_X0);
const yAt = (share: number) =>
  MOTION_BASE -
  Math.sqrt(Math.min(share, MOTION_FULL_SCALE) / MOTION_FULL_SCALE) *
    (MOTION_BASE - MOTION_TOP);

const MOTION_PATH = TRACE.map(
  (share, i) =>
    `${i === 0 ? "M" : "L"}${xAt(i / READS_PER_SECOND).toFixed(1)} ${yAt(share).toFixed(1)}`,
).join(" ");
const MOTION_AREA = `${MOTION_PATH} L${PLOT_X1} ${MOTION_BASE} L${PLOT_X0} ${MOTION_BASE} Z`;

/** The still line's label sits in the quiet stretch between the third and fourth bursts. */
const STILL_LABEL_AT_SECONDS = 40;

/** What happens in the drawn minute, for its labels; the first starts at the plot's edge. */
const MOMENTS: [atSeconds: number, label: string][] = [
  [1.2, "phone propped up"],
  [16.3, "hands"],
  [31.7, "hands"],
  [48.2, "hands"],
];

const STEPS: [title: string, detail: string][] = [
  ["Record", "Prop the phone up and film. An .mp4 or .mov, up to an hour."],
  [
    "Find the still moments",
    "A look every half second; kept only once nothing moved for a full second.",
  ],
  ["Find the objects", "The same detector as for photos, frame by frame."],
  [
    "Write the session",
    "Times from the video's own clock, then counted like any photo session.",
  ],
];

export function VideoSection() {
  return (
    <ReadoutPage
      id="video"
      labelledBy="video-heading"
      className="video-band relative"
    >
      <PageColumn page={3} className="py-20 sm:py-28">
        <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-14">
          <div className="flex flex-col gap-5">
            <Kicker>Film it</Kicker>
            <PageHeading id="video-heading">
              Or just <span className="glow-text text-signal">film</span> the
              counter.
            </PageHeading>
            <p
              className="reveal-rise max-w-[46ch] text-lg leading-snug text-graphite"
              style={revealDelay(140)}
            >
              No need to take photos. Prop your phone up and record while you go
              about the morning: the console pulls out the moments when the
              counter was still, and turns them into a session it can count.
            </p>
            <div
              className="reveal-rise flex flex-wrap items-center gap-x-5 gap-y-3"
              style={revealDelay(220)}
            >
              <Link
                href={`${APP_PATH}#${VIDEO_PANEL_ID}`}
                className={`${PRIMARY_ACTION} min-h-13 px-6 text-base`}
              >
                Add a video
                <ArrowIcon className="size-5" />
              </Link>
              <span className="console-label text-graphite">
                .mp4 or .mov · up to 4 GB
              </span>
            </div>
          </div>

          <figure
            className="console-frame glow-line reveal-frame min-w-0 bg-sunken p-2 sm:p-2.5"
            style={{ "--sweep-ms": `${SWEEP_MS}ms` }}
          >
            <div>
              <div
                aria-hidden="true"
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 pt-2 pb-1"
              >
                <p className="console-label flex items-center gap-2 text-ink">
                  <span className="rec-dot" />
                  Rec · 1:00 · motion
                </p>
                <p className="console-label text-signal tabular">
                  {KEPT.length} photos from {CANDIDATES.length} looks
                </p>
              </div>
              <svg
                role="img"
                aria-labelledby="video-trace-title"
                viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
                className="block h-auto w-full"
              >
                <title id="video-trace-title">
                  {`An illustrated minute of video: motion rises when the phone is propped up and three times when hands reach in. The rule keeps ${KEPT.length} still photos, all in the quiet stretches between.`}
                </title>
                <defs>
                  <linearGradient id="motion-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="0"
                      stopColor="var(--warn)"
                      stopOpacity="0.32"
                    />
                    <stop offset="1" stopColor="var(--warn)" stopOpacity="0" />
                  </linearGradient>
                </defs>
                {/* Still line: under 1% of the picture moving. */}
                <line
                  x1={PLOT_X0}
                  x2={PLOT_X1}
                  y1={yAt(STILL_MOTION_SHARE)}
                  y2={yAt(STILL_MOTION_SHARE)}
                  stroke="var(--signal)"
                  strokeOpacity="0.55"
                  strokeDasharray="6 6"
                  vectorEffect="non-scaling-stroke"
                />
                <text
                  x={xAt(STILL_LABEL_AT_SECONDS)}
                  y={yAt(STILL_MOTION_SHARE) - 8}
                  textAnchor="middle"
                  className="trace-text trace-note"
                  fill="var(--signal)"
                >
                  still: &lt;1% moving
                </text>
                <path
                  d={MOTION_AREA}
                  fill="url(#motion-fill)"
                  className="trace-area"
                />
                <path
                  d={MOTION_PATH}
                  pathLength={1}
                  fill="none"
                  stroke="var(--warn)"
                  strokeWidth="1.6"
                  vectorEffect="non-scaling-stroke"
                  className="trace-line"
                />
                {MOMENTS.map(([at, label], i) => (
                  <text
                    key={at}
                    x={i === 0 ? PLOT_X0 : xAt(at)}
                    y={MOTION_TOP - 8}
                    textAnchor={i === 0 ? "start" : "middle"}
                    className="trace-text trace-note trace-late"
                    fill="var(--warn)"
                  >
                    {label}
                  </text>
                ))}
                {/* Every look, and the photos it keeps. */}
                {CANDIDATES.map((candidate) => {
                  const x = xAt(candidate.atSeconds);
                  const place: CSSProperties = {
                    "--at": candidate.atSeconds / TRACE_SECONDS,
                  };
                  if (candidate.kept) {
                    return (
                      <g
                        key={candidate.atSeconds}
                        className="trace-kept"
                        style={place}
                      >
                        <line
                          x1={x}
                          x2={x}
                          y1={MOTION_BASE + 6}
                          y2={TICK_BASE}
                          stroke="var(--signal)"
                          strokeWidth="2"
                          vectorEffect="non-scaling-stroke"
                        />
                        <rect
                          x={x - 7}
                          y={MOTION_BASE + 6}
                          width={14}
                          height={11}
                          rx={1.5}
                          fill="var(--signal)"
                        />
                      </g>
                    );
                  }
                  return (
                    <line
                      key={candidate.atSeconds}
                      x1={x}
                      x2={x}
                      y1={TICK_BASE - (candidate.settled ? 12 : 6)}
                      y2={TICK_BASE}
                      stroke={
                        candidate.settled
                          ? "var(--signal)"
                          : "var(--rule-strong)"
                      }
                      strokeOpacity={candidate.settled ? 0.45 : 1}
                      vectorEffect="non-scaling-stroke"
                    />
                  );
                })}
                <line
                  x1={PLOT_X0}
                  x2={PLOT_X1}
                  y1={TICK_BASE}
                  y2={TICK_BASE}
                  stroke="var(--rule-strong)"
                  vectorEffect="non-scaling-stroke"
                />
                {[0, 15, 30, 45, 60].map((s) => (
                  <text
                    key={s}
                    x={xAt(s)}
                    y={TICK_BASE + 24}
                    textAnchor={s === 0 ? "start" : s === 60 ? "end" : "middle"}
                    className="trace-text"
                    fill="var(--graphite)"
                  >
                    {s === 60 ? "1:00" : `0:${String(s).padStart(2, "0")}`}
                  </text>
                ))}
                <line
                  x1={PLOT_X0}
                  x2={PLOT_X0}
                  y1={MOTION_TOP - 20}
                  y2={TICK_BASE}
                  stroke="var(--signal)"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                  className="trace-head"
                />
              </svg>
            </div>
            <figcaption className="flex flex-wrap items-center gap-x-5 gap-y-1.5 px-1 pt-2.5 text-xs text-graphite">
              <span className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-0.5 w-4 bg-warn"
                />
                motion
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-0.5 bg-rule-strong"
                />
                a look, every half second
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block w-4 border-t-2 border-dashed border-signal/60"
                />
                still: under 1% moving
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-3 rounded-[1px] bg-signal"
                />
                a photo kept
              </span>
              <span className="basis-full">
                Illustration: the trace is drawn, not read from a real video;
                the photos are what the console&apos;s rule keeps from it.
              </span>
            </figcaption>
          </figure>
        </div>

        <ol className="video-steps mt-14 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map(([title, detail], i) => (
            <li
              key={title}
              className="video-step reveal-rise relative flex flex-col gap-2 rounded-[2px] border border-rule-strong bg-surface/80 p-4"
              style={revealDelay(260 + i * 90)}
            >
              <span className="font-readout text-[0.72rem] text-signal tabular">
                {String(i + 1).padStart(2, "0")}
              </span>
              <span className="font-semibold text-ink">{title}</span>
              <span className="text-[0.92rem] leading-snug text-graphite">
                {detail}
              </span>
            </li>
          ))}
        </ol>
      </PageColumn>
    </ReadoutPage>
  );
}
