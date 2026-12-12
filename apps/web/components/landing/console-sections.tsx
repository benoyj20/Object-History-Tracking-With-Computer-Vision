import Image from "next/image";
import Link from "next/link";
import { Fragment, type CSSProperties, type ReactNode } from "react";
import { Logo } from "@/components/brand/logo";
import { ClassGlyph, classColor } from "@/components/class-glyph";
import { Readout } from "@/components/console/readout";
import { ArrowIcon, PRIMARY_ACTION } from "@/components/landing/console-header";
import { ReadoutPage } from "@/components/landing/readout-page";
import { classPlural } from "@/lib/format";
import { DEMO_CHANGES, DEMO_PHOTOS } from "@/lib/landing-demo";
import { betweenText, countsAt, intervalFigure } from "@/lib/landing-story";
import type { PanelTab } from "@/lib/console-panel";
import { APP_PATH, selectionHref } from "@/lib/params";
import { DEFAULT_SPEED, TIMELAPSE_SPEEDS } from "@/lib/timelapse";
import { cn } from "@/lib/utils";
import { MAX_ZOOM } from "@/lib/zoom";

/*
 * The landing page's later sections, in reading order. Each is a panel of the
 * same console: a numbered readout in the corner, framed instruments that
 * assemble as they scroll in, and times and photos from the demo history.
 */

const CLASSES = ["cup", "glass", "plate", "fork", "knife", "spoon"] as const;

/** The demo morning's date, shown on every numbered section. */
const ARCHIVE_DATE = DEMO_PHOTOS[0]?.iso.slice(0, 10) ?? "";

export const revealDelay = (ms: number): CSSProperties => ({
  "--reveal-delay": `${ms}ms`,
});

/**
 * Content column. A numbered section shows its number and the archive date in
 * the top outer corner, like a channel readout on an instrument.
 */
export function PageColumn({
  className,
  page,
  children,
}: {
  className?: string;
  page?: number;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "relative mx-auto max-w-[86rem] px-5 sm:pl-10 lg:pr-12 lg:pl-[140px]",
        className,
      )}
    >
      {page === undefined ? null : (
        <p
          aria-hidden="true"
          className="console-label absolute top-5 right-5 text-graphite tabular lg:top-7 lg:right-12"
        >
          <span className="text-signal">[{String(page).padStart(2, "0")}]</span>{" "}
          {ARCHIVE_DATE}
        </p>
      )}
      {children}
    </div>
  );
}

export function Kicker({ children }: { children: ReactNode }) {
  return (
    <p className="console-label reveal-rise flex items-center gap-2 text-signal">
      <span aria-hidden="true" className="h-px w-8 bg-signal glow-line" />
      {children}
    </p>
  );
}

export function PageHeading({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  return (
    <h2
      id={id}
      className="font-display reveal-rise mt-4 max-w-[18ch] text-[2.1rem] leading-[1.02] font-extrabold text-balance text-ink sm:text-5xl"
      style={revealDelay(80)}
    >
      {children}
    </h2>
  );
}

/* ---------------------------------------------------------------- How it works */

export function HowItWorks() {
  const stages: {
    label: string;
    title: string;
    body: string;
    art: ReactNode;
  }[] = [
    {
      label: "Capture",
      title: "Snap photos, or film a video.",
      body: "Prop a phone on a stand and photograph the counter now and then, or record a video and let the console pull out the still moments.",
      art: <FrameStack />,
    },
    {
      label: "Detect",
      title: "It finds six kinds of things.",
      body: "Cups, glasses, plates, forks, knives and spoons, boxed in every frame, each with its own colour and mark.",
      art: <ClassRow />,
    },
    {
      label: "Confirm",
      title: "Two frames must agree.",
      body: "A count only changes when two frames in a row agree, and the entry gets the window between them, never a made-up minute.",
      art: <MiniEntry />,
    },
    {
      label: "Ask",
      title: "Then just ask.",
      body: "“Where did the fork go?” The assistant answers from the log and shows the frames behind the answer.",
      art: <MiniAsk />,
    },
  ];
  return (
    <ReadoutPage id="how" labelledBy="how-heading">
      <PageColumn page={5} className="py-20 sm:py-28">
        <Kicker>How it works</Kicker>
        <PageHeading id="how-heading">
          From a photo to a logged change
        </PageHeading>
        <ol className="mt-12 grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
          {stages.map((stage, i) => (
            <li
              key={stage.label}
              className="console-frame reveal-frame reveal-rise flex flex-col gap-5 bg-surface/70 p-5"
              style={revealDelay(160 + i * 110)}
            >
              <p className="console-label text-graphite">
                <Readout
                  text={`${String(i + 1).padStart(2, "0")} · ${stage.label}`}
                  className="text-signal"
                  delayMs={260 + i * 110}
                />
              </p>
              <div className="flex h-32 items-center">{stage.art}</div>
              <div className="flex flex-col gap-2">
                <h3 className="text-lg font-bold text-ink">{stage.title}</h3>
                <p className="text-graphite">{stage.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </PageColumn>
    </ReadoutPage>
  );
}

function FramedPrint({
  src,
  className,
  style,
  caption,
  sizes = "12rem",
}: {
  src: string;
  className?: string;
  style?: CSSProperties;
  caption?: string;
  sizes?: string;
}) {
  return (
    <figure
      className={cn("console-frame relative bg-sunken p-1", className)}
      style={style}
    >
      <div className="relative aspect-[4/3] overflow-hidden">
        {/* Pre-sized demo prints (960 px WebP), so they skip the optimizer,
            which the local-only host check would refuse. */}
        <Image
          src={src}
          alt=""
          fill
          unoptimized
          sizes={sizes}
          className="object-cover"
        />
      </div>
      {caption ? (
        <figcaption className="font-readout px-0.5 pt-1 text-[0.7rem] text-graphite">
          {caption}
        </figcaption>
      ) : null}
    </figure>
  );
}

/** Earlier frames stay visible beneath the newest, offset like a stack. */
function FrameStack() {
  const picks = [0, 3, 6].map((i) => DEMO_PHOTOS[i]).filter(Boolean);
  return (
    <div aria-hidden="true" className="relative h-28 w-52">
      {picks.map((photo, i) =>
        photo ? (
          <FramedPrint
            key={photo.src}
            src={photo.src}
            className="absolute w-32"
            sizes="8rem"
            caption={photo.time}
            style={{ left: `${i * 2.2}rem`, top: `${i * 0.6}rem` }}
          />
        ) : null,
      )}
    </div>
  );
}

function ClassRow() {
  return (
    <ul className="grid grid-cols-2 gap-x-5 gap-y-2.5">
      {CLASSES.map((name) => (
        <li key={name} className="flex items-center gap-2">
          <ClassGlyph name={name} variant="pencil" />
          <span className="font-readout text-sm text-ink">{name}</span>
        </li>
      ))}
    </ul>
  );
}

function MiniEntry() {
  const from = DEMO_PHOTOS[5]?.time ?? "";
  const to = DEMO_PHOTOS[6]?.time ?? "";
  return (
    <div aria-hidden="true" className="w-full max-w-64">
      <div className="flex items-center gap-2 border-b border-rule pb-2 text-sm">
        <ClassGlyph name="spoon" variant="pencil" />
        <span className="font-semibold text-ink">Spoon put down</span>
      </div>
      <svg viewBox="0 0 240 44" className="mt-2 w-full text-signal">
        <path
          d="M20 10v18M220 10v18M20 19h200"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          pathLength={100}
          className="draw-on"
        />
        <circle cx="220" cy="19" r="4.5" fill="currentColor" />
        <text
          x="20"
          y="42"
          textAnchor="middle"
          className="fill-graphite font-readout text-[11px]"
        >
          {from}
        </text>
        <text
          x="220"
          y="42"
          textAnchor="middle"
          className="fill-graphite font-readout text-[11px]"
        >
          {to}
        </text>
      </svg>
    </div>
  );
}

function MiniAsk() {
  return (
    <div aria-hidden="true" className="flex w-full flex-col gap-2 text-sm">
      <p className="font-readout text-signal">› where did the cup go?</p>
      <p className="border-l-2 border-signal pl-3 text-ink">
        Taken away between {DEMO_PHOTOS[2]?.time} and {DEMO_PHOTOS[3]?.time}.
      </p>
    </div>
  );
}

/* --------------------------------------------------------- What it logs */

export function HonestyLegend() {
  const from = DEMO_PHOTOS[5]?.time ?? "";
  const to = DEMO_PHOTOS[6]?.time ?? "";
  const rows: { mark: ReactNode; title: string; body: ReactNode }[] = [
    {
      mark: <SeenMark />,
      title: "Seen in a frame.",
      body: `The spoon is in the ${to} photo. That is a fact the console can show you.`,
    },
    {
      mark: <BetweenMark />,
      title: "Happened between two frames.",
      body: (
        <>
          {/* The figure is about 6.75 em wide with its "am", so 13.5% of
              the column keeps it on one line at every width. */}
          <span className="font-display glow-text block text-[clamp(2rem,13.5cqi,5.25rem)] leading-none font-black tracking-[-0.03em] whitespace-nowrap text-ink tabular">
            {intervalFigure(from, to).replace(/ (am|pm)$/, "")}
            <span className="ml-2 text-[0.42em] tracking-normal text-signal">
              {to.slice(-2)}
            </span>
          </span>
          <span className="mt-3 block">
            The spoon is not in the {from} photo and is there by {to}. So the
            console says it was put down between the two, and no closer.
          </span>
        </>
      ),
    },
    {
      mark: <SlipMark />,
      title: "A one-frame slip, struck out.",
      body: "If a hand hides the fork in one photo and the next photo shows it again, the fork stays counted. Slips are listed for you, never turned into changes.",
    },
    {
      mark: <WitnessMark />,
      title: "Every answer, checked.",
      body: "Before you read an answer, each time and count in it is looked up in the record, and you see whether it matched.",
    },
  ];
  return (
    <ReadoutPage
      id="honest"
      labelledBy="honest-heading"
      className="border-t border-rule"
    >
      <PageColumn page={6} className="py-20 sm:py-28">
        <Kicker>What it logs</Kicker>
        <PageHeading id="honest-heading">It only logs what it saw.</PageHeading>
        <p
          className="reveal-rise mt-5 max-w-[60ch] text-lg text-graphite"
          style={revealDelay(160)}
        >
          Every mark on the console means one thing, so you can read any entry
          and know how it was found.
        </p>
        <dl className="mt-12 border-t border-rule-strong">
          {rows.map((row, i) => (
            <div
              key={row.title}
              className="reveal-rise grid gap-x-8 gap-y-3 border-b border-rule py-8 md:grid-cols-[5rem_minmax(0,1fr)] lg:grid-cols-[5rem_minmax(0,18rem)_minmax(0,1fr)]"
              style={revealDelay(200 + i * 90)}
            >
              {/* The mark belongs to the term (a dl row holds only dt and
                  dd); the subgrid keeps it in its own column. */}
              <dt className="grid grid-cols-subgrid gap-y-3 md:col-span-2">
                <span className="flex h-12 items-center text-signal">
                  {row.mark}
                </span>
                <span className="text-xl font-bold text-ink">{row.title}</span>
              </dt>
              <dd className="@container max-w-[62ch] text-graphite md:col-start-2 lg:col-start-auto">
                {row.body}
              </dd>
            </div>
          ))}
        </dl>
      </PageColumn>
    </ReadoutPage>
  );
}

function SeenMark() {
  return (
    <svg viewBox="0 0 64 32" className="w-20" role="img" aria-label="Solid dot">
      <path d="M4 16h40" stroke="currentColor" strokeWidth="2" />
      <circle cx="50" cy="16" r="7" fill="currentColor" />
    </svg>
  );
}

function BetweenMark() {
  return (
    <svg
      viewBox="0 0 64 32"
      className="w-20"
      role="img"
      aria-label="Hairline bracket"
    >
      <path
        d="M4 6v20M60 6v20M4 16h56"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        pathLength={100}
        className="draw-on"
      />
    </svg>
  );
}

function SlipMark({ className = "w-20" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 32"
      className={className}
      role="img"
      aria-label="Struck-out count"
    >
      <text
        x="18"
        y="25"
        className="fill-ink font-readout text-[22px] font-bold"
        textAnchor="middle"
      >
        0
      </text>
      <path
        d="M6 26 30 6M42 16h16"
        fill="none"
        stroke="var(--warn)"
        strokeWidth="2.2"
        strokeLinecap="round"
        pathLength={100}
        className="draw-on"
      />
      <text
        x="50"
        y="12"
        className="fill-ink font-readout text-[9px]"
        textAnchor="middle"
      >
        kept 1
      </text>
    </svg>
  );
}

function WitnessMark() {
  return (
    <svg
      viewBox="0 0 64 32"
      className="w-20"
      role="img"
      aria-label="Witness check"
    >
      <path
        d="M3 9V3h8M53 3h8v6M61 23v6h-8M11 29H3v-6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="m21 16 7 7 15-14"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={100}
        className="draw-on"
      />
    </svg>
  );
}

/* --------------------------------------------------------------- Ask */

export function AskExample() {
  const before = DEMO_PHOTOS[2];
  const after = DEMO_PHOTOS[3];
  const question = "When was the last cup taken away?";
  return (
    <ReadoutPage id="ask" labelledBy="ask-heading">
      <PageColumn page={7} className="py-20 sm:py-28">
        <div className="grid gap-12 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <Kicker>Ask</Kicker>
            <PageHeading id="ask-heading">
              Ask it like you would ask a person.
            </PageHeading>
            <p
              className="reveal-rise mt-5 max-w-[46ch] text-lg text-graphite"
              style={revealDelay(160)}
            >
              The assistant answers from the log, shows the frames behind the
              answer, and says so when the record cannot tell.
            </p>
          </div>
          <div
            className="console-frame reveal-frame reveal-rise flex flex-col gap-6 bg-surface/70 p-5 sm:p-7 lg:col-span-7"
            style={revealDelay(200)}
          >
            <p className="text-lg leading-snug text-signal sm:text-xl">
              <span aria-hidden="true">› </span>
              <Readout
                text={question}
                delayMs={300}
                className="whitespace-normal"
              />
            </p>
            <div className="border-t border-rule pt-5">
              <p className="write-on text-xl leading-relaxed font-medium text-ink">
                Between {before?.time.slice(0, -3)} and {after?.time} on Dec 1.
                The cup is in the {before?.time} photo and gone by {after?.time}
                , and the count went from 2 cups to 1.
              </p>
              <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-4">
                <div className="flex items-center gap-3 rounded-[2px] border border-signal px-3 py-2 text-signal">
                  <svg
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    className="size-6"
                  >
                    <path
                      d="m5 12.5 4.5 4.5L19 7.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      pathLength={100}
                      className="draw-on"
                      style={{ "--draw-delay": "700ms" }}
                    />
                  </svg>
                  <span className="console-label">
                    Checked against the record
                  </span>
                </div>
                <span className="text-sm text-graphite">
                  Every time and count matches the history.
                </span>
              </div>
            </div>
            <div className="flex flex-wrap gap-5 pt-1">
              {before ? (
                <FramedPrint
                  src={before.src}
                  className="w-44"
                  caption={`Before · ${before.time}`}
                />
              ) : null}
              {after ? (
                <FramedPrint
                  src={after.src}
                  className="w-44"
                  caption={`After · ${after.time}`}
                />
              ) : null}
            </div>
            <p className="text-xs text-graphite">
              An example from the demo history, with its drawn photos.
            </p>
          </div>
        </div>
      </PageColumn>
    </ReadoutPage>
  );
}

/* --------------------------------------------------------------- Instruments */

/*
 * The console at /app, instrument by instrument. Every readout here is drawn
 * from the demo morning (its drawn photos, detector boxes and confirmed
 * changes), the same way the console would show it; the map is a schematic of
 * the console's wide-screen layout, not a screenshot.
 */

/** The spoon put down: the map's photo is the first one that shows it. */
const PUT_DOWN = DEMO_CHANGES.find((c) => c.change === "added");
const MAP_INDEX = PUT_DOWN?.toIndex ?? 0;
const LAST_INDEX = DEMO_PHOTOS.length - 1;

interface Instrument {
  /** Channel number, shared with the zone on the console map. */
  ch: number;
  zone: string;
  title: string;
  body: string;
  /** Key bindings on /app, as [keys, what they do]. */
  keys?: [string[], string][];
  /** The side-panel tab this instrument is, for a link straight to it. */
  tab?: PanelTab;
  /** Spans both columns of the two-column (tablet) grid. */
  wide?: boolean;
  art: ReactNode;
}

const speedText = (speed: number) => `${speed}×`;

const AROUND_THE_PHOTO: Instrument[] = [
  {
    ch: 1,
    zone: "Session bar",
    title: "Sessions",
    body: "Find any session in All sessions by typing its name or day, step to the earlier or later one in the same tab, add a video you filmed on your phone, or download a session’s changes and moves as CSV.",
    art: <SessionArt />,
  },
  {
    ch: 2,
    zone: "Stage",
    title: "The photo",
    body: `The detector’s boxes on the photo, or the same detections on a counter you can turn in 3D; on either, an arrow from where anything that moved had stood. Remove the boxes, wipe before and after a change, open the original, or zoom in up to ${MAX_ZOOM}×.`,
    keys: [
      [["B"], "boxes"],
      [["+", "−", "0"], "zoom"],
    ],
    art: <WipeArt />,
  },
  {
    ch: 3,
    zone: "Transport",
    title: "One transport",
    body: `One slider for the whole session, ticked at every change and move. Step photo by photo, change by change or move by move, or play it as a time-lapse at ${speedText(TIMELAPSE_SPEEDS[0])} to ${speedText(TIMELAPSE_SPEEDS[TIMELAPSE_SPEEDS.length - 1])}.`,
    keys: [
      [["←", "→"], "photos"],
      [["Shift", "←", "→"], "changes"],
      [["M"], "moves"],
    ],
    wide: true,
    art: <TransportArt />,
  },
];

const SIDE_PANEL: Instrument[] = [
  {
    ch: 4,
    zone: "Tab · Ask",
    tab: "ask",
    title: "Ask",
    body: "Questions answered only from the recorded history. A class named in an answer points at the photo behind it.",
    art: <AskArt />,
  },
  {
    ch: 5,
    zone: "Tab · In photo",
    tab: "photo",
    title: "In photo",
    body: "The photo’s boxes as a list beside its confirmed counts, saying where any that moved came from. “How long here?” draws one object’s stay across the session.",
    art: <LifeStripArt />,
  },
  {
    ch: 6,
    zone: "Tab · Changes",
    tab: "changes",
    title: "Changes",
    body: "The change log: each change between its two photos, with before and after thumbnails and, when the service has one, how likely it is to be real.",
    art: <ChangeLogArt />,
  },
  {
    ch: 7,
    zone: "Tab · Moves",
    tab: "moves",
    title: "Moves",
    body: "Where things went: each move between its two photos, which open side by side to compare, and on the photo a ghost of the old spot with an arrow to the new one, drawn only when the camera can be lined up. Things lifted and set down again are paired too.",
    art: <MovesArt />,
  },
  {
    ch: 8,
    zone: "Tab · Compare",
    tab: "compare",
    title: "Compare",
    body: "A summary of the session, and any two moments compared, like a diff of the counter: the counts, changes and moves between them.",
    art: <CompareArt />,
  },
  {
    ch: 9,
    zone: "Tab · Detector",
    tab: "detector",
    title: "Detector",
    body: "Every photo where the detector’s count differs from the count the history kept, listed for you and never turned into a change. Open one and the photo says what slipped.",
    art: <DetectorArt />,
  },
  {
    ch: 10,
    zone: "Tab · Where",
    tab: "where",
    title: "Where",
    body: "Where each kind of thing sat across the session, as a heat map over the first photo, with numbered arrows for where it moved. Point at a move in the list to pick out its arrow, open a number’s photo, or enlarge the map.",
    art: <HeatArt />,
  },
];

const channel = (ch: number) => String(ch).padStart(2, "0");

export function ConsoleIndex() {
  return (
    <ReadoutPage
      id="tools"
      labelledBy="tools-heading"
      className="border-t border-rule"
    >
      <PageColumn page={4} className="instruments py-20 sm:py-28">
        <div className="grid gap-10 lg:grid-cols-12 lg:items-center lg:gap-12">
          <div className="lg:col-span-5">
            <Kicker>Instruments</Kicker>
            <PageHeading id="tools-heading">
              The whole session on one screen.
            </PageHeading>
            <p
              className="reveal-rise mt-5 max-w-[46ch] text-lg text-graphite"
              style={revealDelay(160)}
            >
              The photo with the detector’s boxes, one transport under it, and
              seven instruments beside it. Each one below is drawn from the demo
              morning, except Moves, which is a schematic: nothing moves that
              morning.
            </p>
            <Link
              href={APP_PATH}
              className="console-label reveal-rise mt-6 inline-flex min-h-11 items-center gap-2 text-signal underline decoration-1 underline-offset-4 hover:decoration-2"
              style={revealDelay(220)}
            >
              Try every instrument
              <ArrowIcon />
            </Link>
          </div>
          <figure
            className="console-frame reveal-frame reveal-rise bg-sunken/70 p-3 sm:p-4 lg:col-span-7"
            style={revealDelay(200)}
          >
            <ConsoleMap />
            <figcaption className="font-readout mt-3 text-[0.72rem] leading-snug text-graphite">
              A schematic of the console at /app on a wide screen, numbered by
              channel. The photo is the demo’s drawn{" "}
              {DEMO_PHOTOS[MAP_INDEX]?.time} photo with its detector boxes.
            </figcaption>
          </figure>
        </div>
        <InstrumentGroup
          id="tools-around"
          label="Around the photo"
          items={AROUND_THE_PHOTO}
          className="md:grid-cols-2 xl:grid-cols-3"
          delayStart={260}
        />
        <InstrumentGroup
          id="tools-panel"
          label="Side panel · seven tabs"
          items={SIDE_PANEL}
          className="md:grid-cols-2 xl:grid-cols-3"
          delayStart={300}
        />
      </PageColumn>
    </ReadoutPage>
  );
}

function InstrumentGroup({
  id,
  label,
  items,
  className,
  delayStart,
}: {
  id: string;
  label: string;
  items: Instrument[];
  className?: string;
  delayStart: number;
}) {
  return (
    <div className="mt-14">
      <h3
        id={id}
        className="console-label reveal-rise flex items-center gap-3 text-graphite"
        style={revealDelay(delayStart - 60)}
      >
        {label}
        <span aria-hidden="true" className="h-px flex-1 bg-rule" />
      </h3>
      <ul aria-labelledby={id} className={cn("mt-5 grid gap-5", className)}>
        {items.map((item, i) => (
          <li
            key={item.ch}
            data-ch={item.ch}
            className={cn(
              "instrument console-frame reveal-frame reveal-rise flex flex-col gap-4 bg-surface/70 p-5",
              item.wide && "md:col-span-2 xl:col-span-1",
            )}
            style={revealDelay(delayStart + i * 80)}
          >
            <span aria-hidden="true" className="instrument-lock" />
            <div className="flex items-baseline justify-between gap-3">
              <p className="console-label">
                <Readout
                  text={`CH ${channel(item.ch)}`}
                  className="text-signal"
                  delayMs={delayStart + 100 + i * 80}
                />
              </p>
              <p className="console-label text-right text-graphite">
                {item.zone}
              </p>
            </div>
            <div aria-hidden="true" className="flex min-h-24 items-center">
              {item.art}
            </div>
            <div className="flex flex-col gap-1.5">
              <h4 className="text-lg font-bold text-ink">{item.title}</h4>
              <p className="text-graphite">{item.body}</p>
            </div>
            {item.keys ? (
              <p className="mt-auto flex flex-wrap gap-x-4 gap-y-2 border-t border-rule pt-3 text-sm text-graphite">
                <span className="sr-only">Keys:</span>
                {item.keys.map(([keys, action]) => (
                  <span key={action} className="inline-flex items-center gap-1">
                    {keys.map((key) => (
                      <kbd key={key} className="instrument-key">
                        {key}
                      </kbd>
                    ))}
                    <span className="ml-1">{action}</span>
                  </span>
                ))}
              </p>
            ) : null}
            {item.tab ? (
              <Link
                href={selectionHref({ tab: item.tab })}
                className="console-label mt-auto inline-flex min-h-11 items-center gap-2 self-start text-signal underline decoration-1 underline-offset-4 hover:decoration-2"
              >
                Open the {item.title} tab
                <ArrowIcon />
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/* The console map: the wide-screen layout of /app as line art, with the demo
   photo and its real boxes on the stage. Zones light when their instrument
   below is pointed at (landing.css). */

const MAP_PHOTO = { x: 46, y: 88, w: 336, h: 252 };
const MAP_TRACK = { x0: 56, x1: 404, y: 374 };
const MAP_TABS = { x0: 436, y: 64, w: 25, step: 27.2, h: 26 };

const trackX = (index: number) =>
  MAP_TRACK.x0 +
  (index / Math.max(1, LAST_INDEX)) * (MAP_TRACK.x1 - MAP_TRACK.x0);

function ConsoleMap() {
  const photo = DEMO_PHOTOS[MAP_INDEX];
  const zones: { ch: number; x: number; y: number; w: number; h: number }[] = [
    { ch: 1, x: 12, y: 12, w: 616, h: 34 },
    { ch: 2, x: 12, y: 56, w: 404, h: 294 },
    { ch: 3, x: 12, y: 360, w: 404, h: 48 },
    ...SIDE_PANEL.map((item, i) => ({
      ch: item.ch,
      x: MAP_TABS.x0 + i * MAP_TABS.step,
      y: MAP_TABS.y,
      w: MAP_TABS.w,
      h: MAP_TABS.h,
    })),
  ];
  return (
    <svg
      viewBox="0 0 640 420"
      className="block h-auto w-full"
      role="img"
      aria-label="Schematic of the console: the session bar across the top, the photo with its boxes, the transport under it, and a side panel with seven tabs."
    >
      {/* Panel body behind its tabs. */}
      <rect
        x="428"
        y="56"
        width="200"
        height="352"
        fill="none"
        stroke="var(--rule)"
      />
      {zones.map((zone, i) => (
        <rect
          key={zone.ch}
          data-zone={zone.ch}
          className="imap-zone draw-on"
          x={zone.x}
          y={zone.y}
          width={zone.w}
          height={zone.h}
          pathLength={100}
          style={{ "--draw-delay": `${300 + i * 70}ms` }}
        />
      ))}
      {/* Channel numbers. */}
      <g className="fill-signal font-readout text-[12px] font-semibold">
        <text x="20" y="33">
          01
        </text>
        <text x="20" y="77">
          02
        </text>
        <text x="20" y="378">
          03
        </text>
        {SIDE_PANEL.map((item, i) => (
          <text
            key={item.ch}
            x={MAP_TABS.x0 + i * MAP_TABS.step + MAP_TABS.w / 2}
            y={MAP_TABS.y + 17}
            textAnchor="middle"
          >
            {channel(item.ch)}
          </text>
        ))}
      </g>

      {/* 01 session bar: title, earlier / All sessions / later, the summary,
          and Add a video. */}
      <g fill="none" stroke="var(--rule-strong)">
        <rect
          x="48"
          y="21"
          width="62"
          height="16"
          fill="var(--ink)"
          stroke="none"
          opacity="0.75"
        />
        <rect x="120" y="20" width="18" height="18" />
        <rect x="142" y="20" width="70" height="18" />
        <rect x="216" y="20" width="18" height="18" />
        <path d="M131 25l-4 4 4 4M223 25l4 4-4 4" />
        <path d="M244 29h170" strokeWidth="3" opacity="0.5" />
        <rect x="540" y="20" width="80" height="18" stroke="var(--signal)" />
        <path d="M548 29h8M552 25v8" stroke="var(--signal)" />
      </g>

      {/* 02 stage: the view toggle and tools, then the photo and its boxes. */}
      <g fill="none" stroke="var(--rule-strong)">
        <rect
          x="48"
          y="64"
          width="46"
          height="16"
          fill="var(--signal)"
          fillOpacity="0.22"
        />
        <rect x="94" y="64" width="24" height="16" />
        <rect x="126" y="64" width="50" height="16" />
        <rect x="180" y="64" width="54" height="16" />
        <rect x="238" y="64" width="40" height="16" />
      </g>
      {photo ? (
        <g>
          <image
            href={photo.src}
            x={MAP_PHOTO.x}
            y={MAP_PHOTO.y}
            width={MAP_PHOTO.w}
            height={MAP_PHOTO.h}
            preserveAspectRatio="xMidYMid slice"
          />
          {photo.boxes.map((box, i) => {
            const x = MAP_PHOTO.x + box.x * MAP_PHOTO.w;
            const y = MAP_PHOTO.y + box.y * MAP_PHOTO.h;
            const w = box.w * MAP_PHOTO.w;
            const h = box.h * MAP_PHOTO.h;
            const putDown = box.className === PUT_DOWN?.className;
            return (
              <g key={`${box.className}-${i}`}>
                {putDown ? (
                  <>
                    <rect
                      x={x - 4}
                      y={y - 4}
                      width={w + 8}
                      height={h + 8}
                      fill="none"
                      stroke="var(--signal)"
                      strokeWidth="5"
                      opacity="0.35"
                    />
                    <text
                      x={x + w / 2}
                      y={y - 9}
                      textAnchor="middle"
                      stroke="var(--halo)"
                      strokeWidth="3"
                      paintOrder="stroke"
                      className="fill-signal font-readout text-[12px] font-semibold"
                    >
                      + {box.className}
                    </text>
                  </>
                ) : null}
                <rect
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                  fill="none"
                  stroke="var(--halo)"
                  strokeWidth="3.5"
                />
                <rect
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                  fill="none"
                  stroke={classColor(box.className)}
                  strokeWidth="1.6"
                  pathLength={100}
                  className="draw-on"
                  style={{ "--draw-delay": `${700 + i * 60}ms` }}
                />
              </g>
            );
          })}
          <rect
            x={MAP_PHOTO.x + MAP_PHOTO.w - 54}
            y={MAP_PHOTO.y + MAP_PHOTO.h - 22}
            width="48"
            height="16"
            fill="var(--sunken)"
            stroke="var(--rule-strong)"
          />
        </g>
      ) : null}

      {/* 03 transport: the slider with a tick at each change, then play and
          its speeds. */}
      <path
        d={`M${MAP_TRACK.x0} ${MAP_TRACK.y}H${MAP_TRACK.x1}`}
        stroke="var(--rule-strong)"
        strokeWidth="2"
      />
      {DEMO_CHANGES.map((change) => (
        <path
          key={`${change.className}-${change.toIndex}`}
          d={`M${trackX(change.toIndex)} ${MAP_TRACK.y - 6}v12`}
          stroke="var(--signal)"
          strokeWidth="2"
        />
      ))}
      <circle cx={trackX(MAP_INDEX)} cy={MAP_TRACK.y} r="5" fill="var(--ink)" />
      <g fill="none" stroke="var(--rule-strong)">
        <rect x="56" y="386" width="40" height="14" />
        <path d="M66 389.5v7l6-3.5z" fill="var(--ink)" stroke="none" />
        {TIMELAPSE_SPEEDS.map((speed, i) => (
          <rect
            key={speed}
            x={102 + i * 24}
            y="386"
            width="20"
            height="14"
            fill={speed === DEFAULT_SPEED ? "var(--ink)" : "none"}
          />
        ))}
        <rect x="336" y="386" width="32" height="14" />
        <rect x="372" y="386" width="32" height="14" />
      </g>

      {/* 04–09 side panel: the open tab (Ask) and its body. */}
      <g fill="none" stroke="var(--rule-strong)">
        <rect
          x="440"
          y="104"
          width="110"
          height="12"
          fill="var(--ink)"
          stroke="none"
          opacity="0.75"
        />
        <path d="M440 128h150M440 137h118" strokeWidth="3" opacity="0.5" />
        <rect x="440" y="152" width="140" height="18" />
        <rect x="440" y="176" width="158" height="18" />
        <rect x="440" y="200" width="104" height="18" />
        <rect x="440" y="336" width="176" height="40" />
        <rect
          x="580"
          y="384"
          width="36"
          height="16"
          fill="var(--rule)"
          stroke="none"
        />
      </g>
    </svg>
  );
}

/* Instrument readouts: small, aria-hidden drawings (the card's sentence says
   the same in words), each from the demo morning's own numbers. */

const CHIP =
  "inline-flex h-8 items-center rounded-[2px] border border-rule-strong bg-sunken/60 px-2.5 font-readout text-[0.72rem] text-ink";

function SessionArt() {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={CHIP}>‹</span>
        <span className={CHIP}>All sessions ▾</span>
        <span className={CHIP}>›</span>
        <span className={cn(CHIP, "border-signal text-signal")}>
          + Add a video
        </span>
      </div>
      <p className="font-readout text-[0.72rem] text-graphite">
        {DEMO_PHOTOS.length} photos · {DEMO_CHANGES.length} changes
      </p>
    </div>
  );
}

function WipeArt() {
  const before = PUT_DOWN ? DEMO_PHOTOS[PUT_DOWN.fromIndex] : undefined;
  const after = PUT_DOWN ? DEMO_PHOTOS[PUT_DOWN.toIndex] : undefined;
  if (!before || !after) return null;
  return (
    <div className="flex items-center gap-4">
      <div className="relative aspect-[4/3] w-32 shrink-0 overflow-hidden border border-rule bg-sunken">
        <Image
          src={after.src}
          alt=""
          fill
          unoptimized
          sizes="8rem"
          className="object-cover"
        />
        <div className="instrument-wipe absolute inset-0">
          <Image
            src={before.src}
            alt=""
            fill
            unoptimized
            sizes="8rem"
            className="object-cover"
          />
        </div>
        <span className="instrument-divider glow-line absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-signal" />
      </div>
      <div className="flex flex-col gap-1 font-readout text-[0.72rem]">
        <span className="text-graphite">before · {before.time}</span>
        <span className="text-signal">after · {after.time}</span>
      </div>
    </div>
  );
}

function TransportArt() {
  const x = (index: number) => 6 + (index / Math.max(1, LAST_INDEX)) * 228;
  return (
    <div className="w-full">
      <svg viewBox="0 0 240 20" className="block w-full max-w-md">
        <path d="M6 10h228" stroke="var(--rule-strong)" strokeWidth="2" />
        {DEMO_PHOTOS.map((photo, i) => (
          <circle
            key={photo.src}
            cx={x(i)}
            cy="10"
            r="1.6"
            fill="var(--rule-strong)"
          />
        ))}
        {DEMO_CHANGES.map((change, i) => (
          <path
            key={`${change.className}-${change.toIndex}`}
            d={`M${x(change.toIndex)} 2v16`}
            stroke="var(--signal)"
            strokeWidth="2"
            pathLength={100}
            className="draw-on"
            style={{ "--draw-delay": `${700 + i * 120}ms` }}
          />
        ))}
        <circle cx={x(MAP_INDEX)} cy="10" r="5" fill="var(--ink)" />
      </svg>
      <div className="mt-3 flex flex-wrap gap-1.5">
        <span className={CHIP}>▶ Play</span>
        {TIMELAPSE_SPEEDS.map((speed) => (
          <span
            key={speed}
            className={cn(
              CHIP,
              speed === DEFAULT_SPEED && "border-ink bg-ink text-stone",
            )}
          >
            {speedText(speed)}
          </span>
        ))}
      </div>
    </div>
  );
}

function AskArt() {
  const from = PUT_DOWN ? DEMO_PHOTOS[PUT_DOWN.fromIndex] : undefined;
  const to = PUT_DOWN ? DEMO_PHOTOS[PUT_DOWN.toIndex] : undefined;
  if (!PUT_DOWN || !from || !to) return null;
  return (
    <div className="flex w-full flex-col gap-2 text-sm">
      <p className="font-readout text-signal">
        › when was the {PUT_DOWN.className} put down?
      </p>
      <p className="border-l-2 border-signal pl-3 text-ink">
        The{" "}
        <span className="underline decoration-signal decoration-dotted decoration-2 underline-offset-4">
          {PUT_DOWN.className}
        </span>{" "}
        was put down {betweenText(from.time, to.time)}.
      </p>
    </div>
  );
}

function LifeStripArt() {
  if (!PUT_DOWN) return null;
  const name = PUT_DOWN.className;
  const there = DEMO_PHOTOS.map(
    (_, i) => (countsAt(DEMO_PHOTOS, DEMO_CHANGES, i).get(name) ?? 0) > 0,
  );
  return (
    <div className="w-full">
      <p className="flex items-center gap-2 text-sm">
        <ClassGlyph name={name} variant="pencil" />
        <span className="font-readout text-ink">{name} · how long here?</span>
      </p>
      <div className="relative mt-2.5">
        <div
          className="grid gap-[3px]"
          style={{
            gridTemplateColumns: `repeat(${DEMO_PHOTOS.length}, minmax(0, 1fr))`,
          }}
        >
          {there.map((present, i) => (
            <span
              key={DEMO_PHOTOS[i]?.src ?? i}
              className={cn("h-4 border", !present && "border-rule bg-sunken")}
              style={
                present
                  ? {
                      backgroundColor: classColor(name),
                      borderColor: classColor(name),
                    }
                  : undefined
              }
            />
          ))}
        </div>
        <span
          className="absolute -top-1 -bottom-1 w-0.5 -translate-x-1/2 bg-signal"
          style={{
            left: `${(PUT_DOWN.toIndex / DEMO_PHOTOS.length) * 100}%`,
          }}
        />
      </div>
      <p className="mt-1.5 flex justify-between font-readout text-[0.68rem] text-graphite">
        <span>{DEMO_PHOTOS[0]?.time}</span>
        <span>{DEMO_PHOTOS[LAST_INDEX]?.time}</span>
      </p>
    </div>
  );
}

function ChangeLogArt() {
  return (
    <ul className="flex w-full flex-col">
      {DEMO_CHANGES.map((change) => {
        const from = DEMO_PHOTOS[change.fromIndex]?.time ?? "";
        const to = DEMO_PHOTOS[change.toIndex]?.time ?? "";
        const added = change.change === "added";
        return (
          <li
            key={`${change.className}-${change.toIndex}`}
            className="flex items-center gap-2.5 border-b border-rule py-1.5 text-sm last:border-b-0"
          >
            <span className="font-readout w-[4.6rem] shrink-0 text-[0.72rem] text-graphite tabular">
              {intervalFigure(from, to).replace(/ (am|pm)$/, "")}
            </span>
            <ClassGlyph name={change.className} variant="pencil" />
            <span className="min-w-0 text-ink">
              <span className={added ? "text-signal" : "text-warn"}>
                {added ? "+" : "−"}
              </span>{" "}
              {change.className} {added ? "put down" : "taken away"}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** A schematic of a move on the photo: the old spot dashed, an arc to the new. */
function MovesArt() {
  return (
    <svg viewBox="0 0 220 96" className="block h-24 w-full max-w-[16rem]">
      <rect
        x="150"
        y="14"
        width="34"
        height="46"
        rx="4"
        fill="none"
        stroke="var(--class-glass)"
        strokeWidth="2"
        strokeDasharray="6 4"
      />
      <path
        d="M167 60 Q 110 92 52 74"
        fill="none"
        stroke="var(--class-glass)"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M58 68 L50 74 L59 79"
        fill="none"
        stroke="var(--class-glass)"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect
        x="30"
        y="28"
        width="34"
        height="46"
        rx="4"
        fill="none"
        stroke="var(--class-glass)"
        strokeWidth="2.5"
      />
      <text x="30" y="20" className="fill-graphite font-readout text-[10px]">
        ↝ glass moved
      </text>
    </svg>
  );
}

function CompareArt() {
  const first = DEMO_PHOTOS[0];
  const last = DEMO_PHOTOS[LAST_INDEX];
  if (!first || !last) return null;
  const start = countsAt(DEMO_PHOTOS, DEMO_CHANGES, 0);
  const end = countsAt(DEMO_PHOTOS, DEMO_CHANGES, LAST_INDEX);
  const diffs = [...new Set([...start.keys(), ...end.keys()])]
    .sort()
    .filter((name) => (start.get(name) ?? 0) !== (end.get(name) ?? 0))
    .map((name) => `${name} ${start.get(name) ?? 0}→${end.get(name) ?? 0}`);
  return (
    <div className="flex w-full flex-col gap-2">
      <div className="flex items-center gap-2">
        {[first, last].map((photo, i) => (
          <Fragment key={photo.src}>
            {i === 1 ? (
              <ArrowIcon className="size-4 shrink-0 text-signal" />
            ) : null}
            <figure className="flex flex-col gap-0.5">
              <div className="relative aspect-[4/3] w-16 overflow-hidden border border-rule bg-sunken">
                <Image
                  src={photo.src}
                  alt=""
                  fill
                  unoptimized
                  sizes="4rem"
                  className="object-cover"
                />
              </div>
              <figcaption className="font-readout text-[0.66rem] text-graphite">
                {photo.time}
              </figcaption>
            </figure>
          </Fragment>
        ))}
      </div>
      <p className="font-readout text-[0.72rem] text-ink">
        {diffs.join(" · ")}
      </p>
    </div>
  );
}

/** Demo photos where the detector's count of some class differs from the kept count. */
function slipPhotoCount(): number {
  return DEMO_PHOTOS.filter((photo, index) => {
    const detected = new Map<string, number>();
    for (const box of photo.boxes) {
      detected.set(box.className, (detected.get(box.className) ?? 0) + 1);
    }
    const kept = countsAt(DEMO_PHOTOS, DEMO_CHANGES, index);
    return [...new Set([...detected.keys(), ...kept.keys()])].some(
      (name) => (detected.get(name) ?? 0) !== (kept.get(name) ?? 0),
    );
  }).length;
}

function DetectorArt() {
  const slips = slipPhotoCount();
  return (
    <div className="flex w-full flex-col gap-2.5">
      <div className="flex items-center gap-4">
        <SlipMark className="w-28 shrink-0" />
        <span className="font-readout text-[0.72rem] text-graphite">
          a slip: the detector’s count struck, the kept one beside it
        </span>
      </div>
      <p className="font-readout text-[0.72rem] text-ink">
        demo morning · {slips === 0 ? "no slips" : `${slips} with a slip`} in{" "}
        {DEMO_PHOTOS.length} photos
      </p>
    </div>
  );
}

const HEAT_COLS = 8;
const HEAT_ROWS = 6;

/** How much of each grid cell one class's boxes covered, summed over the session. */
function heatCells(name: string): number[] {
  const cells = new Array<number>(HEAT_COLS * HEAT_ROWS).fill(0);
  for (const photo of DEMO_PHOTOS) {
    for (const box of photo.boxes) {
      if (box.className !== name) continue;
      for (let row = 0; row < HEAT_ROWS; row++) {
        for (let col = 0; col < HEAT_COLS; col++) {
          const overlapX = Math.max(
            0,
            Math.min(box.x + box.w, (col + 1) / HEAT_COLS) -
              Math.max(box.x, col / HEAT_COLS),
          );
          const overlapY = Math.max(
            0,
            Math.min(box.y + box.h, (row + 1) / HEAT_ROWS) -
              Math.max(box.y, row / HEAT_ROWS),
          );
          cells[row * HEAT_COLS + col] =
            (cells[row * HEAT_COLS + col] ?? 0) + overlapX * overlapY;
        }
      }
    }
  }
  const peak = Math.max(...cells, Number.EPSILON);
  return cells.map((value) => value / peak);
}

function HeatArt() {
  const name = "cup";
  const first = DEMO_PHOTOS[0];
  if (!first) return null;
  const cells = heatCells(name);
  return (
    <div className="flex items-center gap-4">
      <div className="relative aspect-[4/3] w-32 shrink-0 overflow-hidden border border-rule bg-sunken">
        <Image
          src={first.src}
          alt=""
          fill
          unoptimized
          sizes="8rem"
          className="object-cover opacity-45"
        />
        <div
          className="absolute inset-0 grid blur-[3px]"
          style={{
            gridTemplateColumns: `repeat(${HEAT_COLS}, 1fr)`,
            gridTemplateRows: `repeat(${HEAT_ROWS}, 1fr)`,
          }}
        >
          {cells.map((density, i) => (
            <span
              key={i}
              className="bg-cup"
              style={{ opacity: density < 0.03 ? 0 : 0.2 + density * 0.7 }}
            />
          ))}
        </div>
      </div>
      <p className="flex items-center gap-2 text-sm">
        <ClassGlyph name={name} variant="pencil" />
        <span className="font-readout text-ink">
          {classPlural(name)} · {DEMO_PHOTOS.length} photos
        </span>
      </p>
    </div>
  );
}

/* --------------------------------------------------------------- Questions */

export function Questions() {
  const faqs: [string, string][] = [
    [
      "What does it recognise?",
      "Six kinds of tableware: cups, glasses, plates, forks, knives and spoons. Each has its own colour and mark in the app, so you never have to tell them apart by colour alone.",
    ],
    [
      "Why does it give a time window instead of an exact time?",
      "Because that is all the photos can prove. If the spoon is missing at 9:30 and there at 9:36, it was put down somewhere in between, so that is what the console says.",
    ],
    [
      "Does it notice when something is moved but stays on the counter?",
      "Yes, when the two photos can be lined up. If a glass stands somewhere else in the next photo, the console says a glass moved and draws an arrow from where it stood. Like the counts, it says “a glass”, never which one, and across photos it could not line up it does not guess.",
    ],
    [
      "What if the detector makes a mistake?",
      "A count only changes when the new number shows up in two frames in a row, so one bad frame never becomes a change. The app lists every frame where the detector slipped, and estimates how likely each change is to be real.",
    ],
    [
      "Can it tell my two cups apart?",
      "Not yet. It counts each kind of thing, so it says “a cup was taken away”, not “the blue cup”. “How long here?” follows a spot on the counter, not one particular cup.",
    ],
    [
      "Does it send my photos anywhere?",
      "Photos, no: they never leave your computer. Questions, yes: the assistant runs on a hosted language model, so each question you ask is sent over the internet with the text it needs from the history, such as counts and times.",
    ],
  ];
  return (
    <ReadoutPage id="questions" labelledBy="questions-heading">
      <PageColumn page={8} className="py-20 sm:py-28">
        <div className="grid gap-10 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <Kicker>Questions</Kicker>
            <PageHeading id="questions-heading">Questions</PageHeading>
          </div>
          <div className="border-t border-rule-strong lg:col-span-8">
            {faqs.map(([question, answer], i) => (
              <details
                key={question}
                className="group reveal-rise border-b border-rule"
                style={revealDelay(120 + i * 70)}
              >
                <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-6 py-4 text-lg font-semibold text-ink hover:text-signal [&::-webkit-details-marker]:hidden">
                  {question}
                  <svg
                    viewBox="0 0 20 20"
                    aria-hidden="true"
                    className="size-5 shrink-0 text-signal transition-transform duration-200 group-open:rotate-45 motion-reduce:transition-none"
                  >
                    <path
                      d="M10 3v14M3 10h14"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    />
                  </svg>
                </summary>
                <p className="max-w-[62ch] pb-6 text-graphite">{answer}</p>
              </details>
            ))}
          </div>
        </div>
      </PageColumn>
    </ReadoutPage>
  );
}

/* --------------------------------------------------------------- Footer */

export function ConsoleFooter() {
  return (
    <footer className="border-t border-rule bg-sunken">
      <div className="mx-auto flex max-w-[86rem] flex-col gap-12 px-5 py-20 sm:py-24 sm:pl-10 lg:pr-12 lg:pl-[140px]">
        <div className="flex flex-col items-start gap-7">
          <p className="font-display glow-text max-w-[18ch] text-[2.1rem] leading-[1.02] font-extrabold text-balance text-ink sm:text-5xl">
            See a whole morning on the console.
          </p>
          <Link
            href={APP_PATH}
            className={`${PRIMARY_ACTION} min-h-13 px-6 text-base`}
          >
            Open the console
            <ArrowIcon className="size-5" />
          </Link>
        </div>
        <div className="flex flex-col gap-4 border-t border-rule pt-8 text-sm text-graphite sm:flex-row sm:items-center sm:justify-between">
          <Logo markClassName="size-7" />
          <p>Version history for your kitchen counter.</p>
          <p>
            Demo photos are drawn. While your history service runs, “Everything
            on the counter” shows your own latest session instead.
          </p>
        </div>
      </div>
    </footer>
  );
}
