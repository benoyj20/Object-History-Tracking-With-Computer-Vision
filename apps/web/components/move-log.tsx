"use client";

import { useMemo, useState } from "react";
import { dayAndZone, MarginTime } from "@/components/change-log";
import { ClassGlyph, classColor } from "@/components/class-glyph";
import { PanelHeading } from "@/components/panel-heading";
import { formatClock, formatInterval, plural } from "@/lib/format";
import {
  movePath,
  moveShare,
  moveSteps,
  movesPerClass,
  type Move,
  type MoveEnd,
  type SessionMoves,
} from "@/lib/moves";
import { photoUrl } from "@/lib/params";
import { cn } from "@/lib/utils";

/*
 * "What moved": the session's recorded moves as a log, oldest first, one
 * entry per step between two photos. Each entry says which classes moved,
 * from where to where in each photo (in words: "top right → middle left"),
 * how far, and the interval it happened in, with the two photos and the
 * moved boxes outlined on them. Choosing an entry shows the photo where the
 * new spot was first seen; the stage draws where it came from there.
 *
 * Moves are per class, like the counts: "a glass moved" means a glass left
 * one spot and a glass is at another. Shifts shorter than the run's threshold
 * are not moves, and an object lifted out of view and put down elsewhere is a
 * count change (taken away, then put down), so it is in Changes instead.
 * When the history has no moves run for the session, the tab says so rather
 * than "nothing moved".
 */

/** A photo with the moved boxes outlined; decorative, the text says the same. */
function MoveThumb({
  end,
  moves,
  label,
}: {
  end: MoveEnd;
  moves: Move[];
  label: string;
}) {
  const [failed, setFailed] = useState(false);
  const src = photoUrl(end.photo.photo_id, 640);
  const side = label === "Before" ? "before" : "after";
  return (
    <span className="flex w-28 flex-col gap-1 @xl:w-32">
      <span className="relative block overflow-hidden rounded-[2px] border border-rule bg-rule/40">
        {src && !failed ? (
          // eslint-disable-next-line @next/next/no-img-element -- served by our own relay, already resized
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            className="block h-auto w-full"
            onError={() => setFailed(true)}
          />
        ) : (
          <span className="block aspect-[4/3]" />
        )}
        <svg
          className="absolute inset-0 size-full"
          viewBox="0 0 1 1"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {moves.map((move, index) => {
            const box = move[side].position;
            return (
              <rect
                key={`${move.class_name}-${index}`}
                x={box.left}
                y={box.top}
                width={box.right - box.left}
                height={box.bottom - box.top}
                fill="none"
                stroke={classColor(move.class_name)}
                strokeWidth={2.5}
                strokeDasharray={side === "before" ? "3 2" : undefined}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </svg>
      </span>
      <span className="font-readout text-[0.68rem] whitespace-nowrap text-graphite tabular">
        {label} · {formatClock(end.photo.captured_at)}
      </span>
    </span>
  );
}

/** How far it moved, as a thin bar of the photo's long side. */
function DistanceBar({ distance }: { distance: number }) {
  return (
    <span
      aria-hidden="true"
      className="block h-1 w-16 overflow-hidden rounded-full bg-rule"
    >
      <span
        className="move-distance block h-full"
        style={{ width: `${Math.min(1, distance) * 100}%` }}
      />
    </span>
  );
}

function stepTitle(moves: Move[]): string {
  if (moves.length === 1) return `${capitalise(moves[0].class_name)} moved`;
  const names = [...new Set(moves.map((m) => m.class_name))];
  return `${moves.length} objects moved: ${names.join(", ")}`;
}

function capitalise(text: string): string {
  return text.replace(/^./, (c) => c.toUpperCase());
}

export function MoveLog({
  moves,
  index,
  onSelect,
}: {
  /** Null when the service could not give the moves. */
  moves: SessionMoves | null;
  /** The photo on screen. */
  index: number;
  onSelect: (index: number) => void;
}) {
  const [only, setOnly] = useState<string | null>(null);
  const recorded = useMemo(
    () => (moves?.status === "recorded" ? moves.moves : []),
    [moves],
  );
  const classes = useMemo(() => movesPerClass(recorded), [recorded]);
  const steps = useMemo(
    () =>
      moveSteps(
        only === null
          ? recorded
          : recorded.filter((m) => m.class_name === only),
      ),
    [recorded, only],
  );
  const threshold =
    moves?.min_move_distance != null
      ? moveShare(moves.min_move_distance)
      : null;

  const line = (selected: boolean) =>
    cn(
      "grid grid-cols-[5.25rem_minmax(0,1fr)] border-b border-rule @xl:grid-cols-[6.5rem_minmax(0,1fr)]",
      selected ? "bg-sunken" : "has-[button:hover]:bg-sunken/60",
    );

  return (
    <section
      aria-labelledby="moves-heading"
      className="@container flex flex-col gap-4"
    >
      <PanelHeading
        id="moves-heading"
        context={
          moves?.status === "recorded"
            ? `${plural(recorded.length, "move")} · oldest first`
            : "Moves"
        }
        title="What moved"
        hint={
          recorded.length > 0
            ? "Choose one to see where it went; the photo shows where it came from."
            : undefined
        }
      />

      {moves === null ? (
        <p role="status" className="text-sm text-ink">
          The moves could not be loaded from the history service. The rest of
          the session is still shown; reload the page to try again.
        </p>
      ) : moves.status === "not_recorded" ? (
        <div className="flex flex-col gap-2 text-sm text-graphite">
          <p className="text-ink">
            Moves were not recorded for this session, so the history cannot say
            whether anything moved.
          </p>
          <p>
            Record them with{" "}
            <code className="break-all">
              uv run python -m objhist_tracking.count_session {moves.session_id}{" "}
              --moves
            </code>{" "}
            and restart the service. Videos added from this page record them
            automatically.
          </p>
        </div>
      ) : (
        <>
          <p className="text-sm text-graphite">
            Moves are by class, like the counts: &ldquo;glass moved&rdquo; means
            a glass left one spot and a glass stands at another
            {threshold ? `, at least ${threshold} of the photo away` : ""}. An
            object lifted out of view and put down elsewhere shows in Changes
            instead, as taken away and put down. The threshold is provisional:
            it has not yet been checked against labelled moves.
          </p>
          {classes.length > 1 ? (
            <div
              role="group"
              aria-label="Show moves of"
              className="flex flex-wrap gap-1.5"
            >
              <button
                type="button"
                aria-pressed={only === null}
                onClick={() => setOnly(null)}
                className="move-filter inline-flex min-h-11 items-center gap-1.5 rounded-[3px] border border-rule px-3 text-sm font-medium"
              >
                All{" "}
                <span className="tabular text-graphite">{recorded.length}</span>
              </button>
              {classes.map(({ className, count }) => (
                <button
                  key={className}
                  type="button"
                  aria-pressed={only === className}
                  onClick={() =>
                    setOnly((current) =>
                      current === className ? null : className,
                    )
                  }
                  className="move-filter inline-flex min-h-11 items-center gap-1.5 rounded-[3px] border border-rule px-3 text-sm font-medium"
                >
                  <ClassGlyph name={className} />
                  {className}
                  <span className="tabular text-graphite">{count}</span>
                </button>
              ))}
            </div>
          ) : null}
          {steps.length > 0 ? (
            <ol className="-mx-1 flex flex-col border-t border-rule">
              {steps.map((step) => {
                const selected = step.afterIndex === index;
                const after = step.before.captured_at;
                const by = step.after.captured_at;
                return (
                  <li key={step.key} className={line(selected)}>
                    <MarginTime after={after} by={by} selected={selected} />
                    <button
                      type="button"
                      className="flex min-h-11 w-full flex-col gap-3 rounded-[2px] py-4 pr-2 pl-4 text-left @xl:flex-row @xl:items-center @xl:justify-between"
                      onClick={() => onSelect(step.afterIndex)}
                      aria-current={selected ? "true" : undefined}
                    >
                      <span className="flex min-w-0 flex-col gap-1.5 @xl:flex-1">
                        <span className="font-medium text-ink">
                          {stepTitle(step.moves)}
                        </span>
                        <span className="text-sm text-graphite">
                          <span className="sr-only">
                            {capitalise(formatInterval(after, by))}, between
                            photo {step.beforeIndex + 1} and photo{" "}
                            {step.afterIndex + 1}.{" "}
                          </span>
                          <span aria-hidden="true">
                            {dayAndZone(after, by)} · photo{" "}
                            <span className="tabular">
                              {step.beforeIndex + 1} → {step.afterIndex + 1}
                            </span>
                          </span>
                        </span>
                        <ul className="flex flex-col gap-1">
                          {step.moves.map((move, i) => (
                            <li
                              key={`${move.class_name}-${move.after.box}-${i}`}
                              className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-graphite"
                            >
                              <ClassGlyph name={move.class_name} />
                              <span className="text-ink">
                                {move.class_name}
                              </span>
                              <span>{movePath(move)}</span>
                              <DistanceBar
                                distance={move.distance_long_sides}
                              />
                              <span className="tabular">
                                {moveShare(move.distance_long_sides)}
                                <span className="sr-only">
                                  {" "}
                                  of the photo&apos;s long side
                                </span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      </span>
                      <span
                        aria-hidden="true"
                        className="flex shrink-0 items-center gap-2"
                      >
                        <MoveThumb
                          end={step.moves[0].before}
                          moves={step.moves}
                          label="Before"
                        />
                        <span className="text-graphite">→</span>
                        <MoveThumb
                          end={step.moves[0].after}
                          moves={step.moves}
                          label="After"
                        />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="text-sm text-graphite">
              No object shifted
              {threshold ? ` ${threshold} of the photo or more` : ""} between
              photos in this session.
            </p>
          )}
        </>
      )}
    </section>
  );
}
