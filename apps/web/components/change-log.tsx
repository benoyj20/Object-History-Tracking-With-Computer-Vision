"use client";

import { useMemo, useRef, useState } from "react";
import { ClassRender } from "@/components/class-render";
import { CompareChange } from "@/components/compare-dialog";
import { JumpToCurrent } from "@/components/jump-to-current";
import { ClassFilter, OrderToggle } from "@/components/list-filters";
import { PanelHeading } from "@/components/panel-heading";
import {
  confidenceByChange,
  confidenceKey,
  confidenceLevel,
  confidencePhrase,
  detectorErrorLabel,
  isLikelyDetectorError,
  isNearCertain,
  LIKELY_DETECTOR_ERROR_BELOW,
  leastSureFirst,
  type ChangeConfidenceEntry,
} from "@/lib/change-confidence";
import type { LogEntry } from "@/lib/change-log";
import {
  capitalise,
  clockPair,
  dayAndZone,
  formatClock,
  formatInterval,
  plural,
} from "@/lib/format";
import { photoUrl } from "@/lib/params";
import type { PhotoRef } from "@/lib/schemas";
import { cn } from "@/lib/utils";

/*
 * "What changed": the session's changes as a short log, oldest first. Each
 * entry says what happened in words, the interval it happened in, and shows
 * the photo before and the photo after. The times sit in a readout column,
 * left of a signal rule: a dot for the first photo, a bracket between
 * the two photo times for a change. Choosing an entry shows the photo
 * where the change was first seen; "Compare" opens the two photos side by
 * side. The text is the whole story; the small photos only illustrate it.
 * When the service gave estimates (ADR 0009), each entry also says how likely
 * the change is to be real, in words and as a thin bar (amber when it is more
 * likely a detector error), and labels a likely detector error.
 */

/** The estimate as a bar; the phrase beside it says the same in words. */
function ConfidenceBar({ share, low }: { share: number; low: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="block h-1 w-12 shrink-0 overflow-hidden rounded-full bg-rule"
    >
      <span
        className={cn("block h-full", low ? "bg-warn" : "bg-signal")}
        style={{ width: `${share * 100}%` }}
      />
    </span>
  );
}

function Thumb({ photo, label }: { photo: PhotoRef; label: string }) {
  const [failed, setFailed] = useState(false);
  const src = photoUrl(photo.photo_id, 640);
  return (
    <span className="flex w-24 flex-col gap-1 @sm:w-28 @xl:w-32">
      <span className="block aspect-[4/3] overflow-hidden rounded-[2px] border border-rule bg-rule/40">
        {src && !failed ? (
          // eslint-disable-next-line @next/next/no-img-element -- served by our own relay, already resized
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            className="size-full object-cover"
            onError={() => setFailed(true)}
          />
        ) : null}
      </span>
      {/* The label alone: the margin beside the entry gives both photos'
          times, to the second. */}
      <span className="font-readout text-[0.68rem] text-graphite">{label}</span>
    </span>
  );
}

/** Solid dot: seen in a photo. Hairline bracket: between two photos. */
function MarginMark({ kind }: { kind: "seen" | "between" }) {
  return kind === "seen" ? (
    <svg viewBox="0 0 12 12" aria-hidden="true" className="size-3 text-ink">
      <circle cx="6" cy="6" r="3.5" fill="currentColor" />
    </svg>
  ) : (
    <svg viewBox="0 0 12 20" aria-hidden="true" className="h-5 w-3 text-ink">
      <path
        d="M3 1.5h6M6 1.5v17M3 18.5h6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * The entry's time, written in the page margin: one time with a dot for the
 * first photo, or the two photo times joined by a bracket for a change ("before"
 * when the change has no earlier photo). The
 * entry's text says the same in words, so this column is hidden from screen
 * readers.
 */
/**
 * A clock time in the margin. With seconds ("10:57:36 am") it can be wider
 * than a narrow margin, so "am" or "pm" may drop to a line of its own rather
 * than run past the margin's edge.
 */
function MarginClock({ text }: { text: string }) {
  // formatClock joins the time and "am" with a no-break space.
  const parts = /^(.*)[ \u00a0](\S+)$/.exec(text);
  if (!parts) return <span>{text}</span>;
  return (
    <span className="flex flex-wrap justify-end gap-x-[0.5ch]">
      <span>{parts[1]}</span>
      <span>{parts[2]}</span>
    </span>
  );
}

export function MarginTime({
  after,
  by,
  selected,
  seen = false,
}: {
  after: string | null;
  by: string;
  selected: boolean;
  /** The first photo itself (a dot), not a change (a bracket). */
  seen?: boolean;
}) {
  const [start, end] =
    after === null ? [null, formatClock(by, true)] : clockPair(after, by);
  const startText =
    start !== null && start.slice(-2) === end.slice(-2)
      ? start.slice(0, -3)
      : start;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "font-readout flex flex-col items-end gap-0.5 border-r border-signal/50 py-4 pr-3 text-right text-[0.78rem] leading-tight tabular",
        selected ? "text-ink" : "text-graphite",
      )}
    >
      {seen ? (
        <>
          <MarginMark kind="seen" />
          <MarginClock text={end} />
        </>
      ) : startText === null ? (
        <>
          <span>before</span>
          <MarginMark kind="between" />
          <MarginClock text={end} />
        </>
      ) : (
        <>
          <MarginClock text={startText} />
          <MarginMark kind="between" />
          <MarginClock text={end} />
        </>
      )}
    </span>
  );
}

export function ChangeLog({
  entries,
  start,
  startCounts,
  index,
  onSelect,
  confidence = null,
}: {
  entries: LogEntry[];
  start: PhotoRef;
  startCounts: string;
  index: number;
  onSelect: (index: number) => void;
  /** Estimates per change; null when the service could not give them. */
  confidence?: ChangeConfidenceEntry[] | null;
}) {
  const estimates = useMemo(
    () => (confidence ? confidenceByChange(confidence) : null),
    [confidence],
  );
  // Which class to list and which end first, as the Moves tab offers; kept
  // to this tab, so a choice here never filters another tab unseen.
  const [only, setOnly] = useState<string | null>(null);
  const [newestFirst, setNewestFirst] = useState(false);
  // A third order where some change is worded (under 99%): the doubtful
  // ones first, so they need no scrolling to find.
  const [leastSure, setLeastSure] = useState(false);
  const classes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      const name = entry.change.change.class_name;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts]
      .map(([className, count]) => ({ className, count }))
      .sort((a, b) => a.className.localeCompare(b.className));
  }, [entries]);
  // Said once in the hint for such changes, rather than on every entry.
  const anyNearCertain =
    estimates !== null &&
    entries.some((entry) => {
      const estimate = estimates.get(confidenceKey(entry.change.change));
      return estimate !== undefined && isNearCertain(estimate);
    });
  const filtered =
    only === null
      ? entries
      : entries.filter((entry) => entry.change.change.class_name === only);
  const anyWorded =
    estimates !== null &&
    entries.some((entry) => {
      const estimate = estimates.get(confidenceKey(entry.change.change));
      return estimate !== undefined && !isNearCertain(estimate);
    });
  const bySureness = leastSure && anyWorded && estimates !== null;
  // Where some change carries the detector-error label, say where its line is.
  const anyLabelled =
    estimates !== null &&
    entries.some((entry) => {
      const estimate = estimates.get(confidenceKey(entry.change.change));
      return estimate !== undefined && isLikelyDetectorError(estimate);
    });
  const shown = bySureness
    ? leastSureFirst(filtered, (entry) =>
        estimates.get(confidenceKey(entry.change.change)),
      )
    : newestFirst
      ? [...filtered].reverse()
      : filtered;
  // One line of the log: the time in its readout column, the entry beside it.
  const line = (selected: boolean) =>
    cn(
      "grid grid-cols-[5.25rem_minmax(0,1fr)] border-b border-rule @xl:grid-cols-[6.5rem_minmax(0,1fr)]",
      selected ? "bg-sunken" : "has-[button:hover]:bg-sunken/60",
    );
  const list = useRef<HTMLOListElement>(null);
  const entryButton =
    "flex w-full min-h-11 flex-col gap-3 rounded-[2px] py-4 pr-2 pl-4 text-left @xl:flex-row @xl:items-center @xl:justify-between";

  // The first photo, at the earliest end of the list.
  const startRow = (
    <li className={line(index === 0)}>
      <MarginTime
        after={null}
        by={start.captured_at}
        selected={index === 0}
        seen
      />
      <button
        type="button"
        className={entryButton}
        onClick={() => onSelect(0)}
        aria-current={index === 0 ? "true" : undefined}
      >
        <span className="flex flex-col gap-1">
          <span className="font-medium text-ink">
            At the start
            <span className="sr-only">, {formatClock(start.captured_at)}</span>
          </span>
          <span className="text-sm text-graphite">{startCounts}</span>
        </span>
      </button>
    </li>
  );
  return (
    <section
      aria-labelledby="log-heading"
      // Laid out by its own width, not the window's: it sits in the side panel.
      className="@container flex flex-col gap-4"
    >
      <PanelHeading
        id="log-heading"
        context={[
          only === null
            ? plural(entries.length, "change")
            : `${filtered.length} of ${plural(entries.length, "change")}`,
          ...(only === null ? [] : [only]),
          bySureness
            ? "least sure first"
            : `${newestFirst ? "newest" : "oldest"} first`,
        ].join(" · ")}
        title="What changed"
        hint={
          entries.length > 0
            ? `Choose one to see the first photo that shows it.${
                anyNearCertain
                  ? " Unless a change says otherwise, the service estimates it is about 99% likely or more to have really happened."
                  : ""
              }${
                anyLabelled
                  ? ` Under ${Math.round(LIKELY_DETECTOR_ERROR_BELOW * 100)}%, a change is more likely a detector mistake than real, and is labelled so.`
                  : ""
              }`
            : undefined
        }
      />
      {/* Worth it only with a list to sort through. */}
      {entries.length > 3 ? (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          {classes.length > 1 ? (
            <ClassFilter
              label="Show changes of"
              total={entries.length}
              classes={classes}
              only={only}
              onOnly={setOnly}
            />
          ) : null}
          <OrderToggle
            newestFirst={newestFirst}
            onChange={(newest) => {
              setNewestFirst(newest);
              setLeastSure(false);
            }}
            extra={
              anyWorded
                ? {
                    label: "Least sure first",
                    pressed: bySureness,
                    onPress: () => setLeastSure(true),
                  }
                : undefined
            }
          />
        </div>
      ) : null}
      {/* The start is the first entry anyway. */}
      {index > 0 && shown.some((entry) => entry.change.byIndex === index) ? (
        <JumpToCurrent list={list}>
          Find photo {index + 1}’s change in the list
        </JumpToCurrent>
      ) : null}
      <ol ref={list} className="-mx-1 flex flex-col border-t border-rule">
        {newestFirst || bySureness ? null : startRow}
        {shown.map((entry) => {
          const { change } = entry.change;
          const selected = entry.change.byIndex === index;
          const estimate = estimates?.get(confidenceKey(change)) ?? null;
          const level = confidenceLevel(estimate);
          const after = change.happened_after?.captured_at ?? null;
          const by = change.happened_by.captured_at;
          return (
            <li
              key={`${change.class_name}-${change.change}-${entry.change.byIndex}`}
              className={line(selected)}
            >
              <MarginTime after={after} by={by} selected={selected} />
              {/* The select button and the Compare button are siblings
                  (buttons cannot nest). */}
              <div className="flex min-w-0 flex-col">
                <button
                  type="button"
                  className={entryButton}
                  onClick={() => onSelect(entry.change.byIndex)}
                  aria-current={selected ? "true" : undefined}
                >
                  <span className="flex min-w-0 items-start gap-3 @xl:flex-1">
                    <ClassRender name={change.class_name} />
                    <span className="flex flex-col gap-1">
                      <span className="font-medium text-ink">
                        {entry.title}
                      </span>
                      <span className="text-sm text-graphite">
                        <span className="sr-only">
                          {capitalise(formatInterval(after, by))}.{" "}
                        </span>
                        <span aria-hidden="true">
                          {dayAndZone(after, by)} ·{" "}
                        </span>
                        <span className="tabular">
                          count {change.count_before} → {change.count_after}
                        </span>
                      </span>
                      {estimate && level && !isNearCertain(estimate) ? (
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-graphite">
                          {isLikelyDetectorError(estimate) ? (
                            <span className="rounded-[2px] border border-warn/70 px-1.5 py-0.5 text-xs font-medium text-warn">
                              {detectorErrorLabel(estimate)}
                            </span>
                          ) : null}
                          <span className="inline-flex items-center gap-2 rounded-[2px] border border-rule bg-sunken/60 px-1.5 py-0.5 text-xs font-medium text-ink">
                            <ConfidenceBar {...level} />
                            {confidencePhrase(estimate)}
                          </span>
                        </span>
                      ) : null}
                    </span>
                  </span>
                  <span
                    aria-hidden="true"
                    className="flex shrink-0 items-center gap-2"
                  >
                    {entry.before ? (
                      <>
                        <Thumb photo={entry.before} label="Before" />
                        <span className="text-graphite">→</span>
                      </>
                    ) : null}
                    <Thumb photo={entry.after} label="After" />
                  </span>
                </button>
                {entry.before ? (
                  <div className="-mt-1 flex pr-2 pb-4 pl-4">
                    <CompareChange
                      entry={entry}
                      before={entry.before}
                      onShowAfter={() => onSelect(entry.change.byIndex)}
                    />
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
        {/* Least sure first keeps the start too, after the changes. */}
        {newestFirst || bySureness ? startRow : null}
      </ol>
      {entries.length === 0 ? (
        <p className="text-sm text-graphite">
          No confirmed count changed after the first photo.
        </p>
      ) : null}
    </section>
  );
}
