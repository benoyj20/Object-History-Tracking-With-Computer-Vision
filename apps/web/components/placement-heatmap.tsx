"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { ClassGlyph, classColor } from "@/components/class-glyph";
import { PanelHeading } from "@/components/panel-heading";
import {
  classDensity,
  classesIn,
  describeLeftOut,
  describePlacement,
  framePhotos,
  gridFor,
  placementSummary,
  type DensityMode,
} from "@/lib/heatmap";
import { photoUrl } from "@/lib/params";
import { problemSchema, type PhotoRef } from "@/lib/schemas";
import {
  sessionBoxesSchema,
  sessionBoxesUrl,
  type SessionBoxes,
} from "@/lib/session-boxes";
import { cn } from "@/lib/utils";

/*
 * Where each class's boxes sat across the session, as a density drawn over
 * the session's first photo, one class at a time. It is the console's Where
 * tab, which mounts it the first time the tab is opened, so the boxes are
 * fetched only then. "Correct for camera movement" asks the service
 * to map every photo's boxes into the first photo's frame; photos it could
 * not align are left out and said so. The drawing is aria-hidden; the
 * sentence under it says the same in words.
 */

type Loaded =
  { kind: "ok"; data: SessionBoxes } | { kind: "error"; message: string };

/** Cells fainter than this are not drawn, so the photo shows through. */
const MIN_DRAWN_DENSITY = 0.03;
/** The densest cell's opacity; below 1 so the photo stays readable under it. */
const MAX_FILL_OPACITY = 0.8;

const toggleClass =
  "inline-flex min-h-11 items-center gap-2 rounded-[3px] border border-rule bg-surface px-3 text-sm font-medium text-ink hover:border-rule-strong";

export interface PlacementHeatmapProps {
  sessionId: string;
  /** The session's first photo, drawn under the density. */
  firstPhoto: PhotoRef;
  /**
   * Draw the first photo under the density; false (or a photo that fails to
   * load) shows a plain counter-coloured background instead.
   */
  showImage?: boolean;
  /** `areas` accumulates box footprints, `centres` box centres. */
  mode?: DensityMode;
  className?: string;
}

export function PlacementHeatmap({
  sessionId,
  firstPhoto,
  showImage = true,
  mode = "areas",
  className,
}: PlacementHeatmapProps) {
  const [aligned, setAligned] = useState(false);
  const [results, setResults] = useState<ReadonlyMap<string, Loaded>>(
    () => new Map(),
  );
  const [picked, setPicked] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const ids = useId();

  const key = `${sessionId}|${aligned}`;
  const result = results.get(key);
  const needed = result === undefined;

  useEffect(() => {
    if (!needed) return;
    const controller = new AbortController();
    const remember = (loaded: Loaded) =>
      setResults((current) => new Map(current).set(key, loaded));
    fetch(sessionBoxesUrl(sessionId, aligned), { signal: controller.signal })
      .then(async (response) => {
        const body: unknown = await response.json();
        if (controller.signal.aborted) return;
        const parsed = sessionBoxesSchema.safeParse(body);
        if (response.ok && parsed.success) {
          remember({ kind: "ok", data: parsed.data });
          return;
        }
        const problem = problemSchema.safeParse(body);
        remember({
          kind: "error",
          message: problem.success
            ? problem.data.detail
            : "The boxes could not be loaded.",
        });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          remember({
            kind: "error",
            message: "The history service could not be reached.",
          });
      });
    return () => controller.abort();
  }, [needed, key, sessionId, aligned]);

  function retry() {
    setResults((current) => {
      const next = new Map(current);
      next.delete(key);
      return next;
    });
  }

  return (
    <section
      aria-labelledby={`${ids}-heading`}
      className={cn("flex flex-col gap-4", className)}
    >
      <PanelHeading
        id={`${ids}-heading`}
        context={`Across the session · over photo 1`}
        title="Where things sit"
        hint="Where the detector's boxes of one class fell across every photo, drawn over the first photo. Darker means more boxes covered that spot."
      />
      <div className="flex flex-col gap-3">
        <label className="flex min-h-11 items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            className="size-5 accent-[var(--ink)]"
            checked={aligned}
            onChange={(event) => setAligned(event.target.checked)}
          />
          Correct for camera movement
        </label>
        {result === undefined ? (
          <p className="text-sm text-graphite" aria-live="polite">
            Loading boxes…
          </p>
        ) : result.kind === "error" ? (
          <p
            role="alert"
            className="rounded-[3px] border border-danger/50 bg-surface px-4 py-3 text-sm text-ink"
          >
            {result.message}{" "}
            <button
              type="button"
              className="min-h-11 font-medium underline underline-offset-4"
              onClick={retry}
            >
              Try again
            </button>
          </p>
        ) : (
          <HeatmapView
            data={result.data}
            firstPhoto={firstPhoto}
            imageSrc={
              showImage && !imageFailed
                ? photoUrl(firstPhoto.photo_id, 640)
                : null
            }
            onImageError={() => setImageFailed(true)}
            mode={mode}
            picked={picked}
            onPick={setPicked}
            idPrefix={ids}
          />
        )}
      </div>
    </section>
  );
}

function HeatmapView({
  data,
  firstPhoto,
  imageSrc,
  onImageError,
  mode,
  picked,
  onPick,
  idPrefix,
}: {
  data: SessionBoxes;
  firstPhoto: PhotoRef;
  imageSrc: string | null;
  onImageError: () => void;
  mode: DensityMode;
  picked: string | null;
  onPick: (className: string) => void;
  idPrefix: string;
}) {
  const framing = useMemo(() => framePhotos(data), [data]);
  const classes = useMemo(() => classesIn(framing), [framing]);
  const first = data.photos[0];
  const aspect =
    first.width_px > 0 && first.height_px > 0
      ? first.width_px / first.height_px
      : 4 / 3;
  const grid = useMemo(() => gridFor(aspect), [aspect]);
  const shown =
    picked !== null && classes.includes(picked) ? picked : classes[0];
  const density = useMemo(
    () =>
      shown === undefined ? null : classDensity(framing, shown, grid, mode),
    [framing, shown, grid, mode],
  );
  const leftOut = describeLeftOut(framing);
  const filterId = `${idPrefix}-blur`;
  const pickerLabel = `${idPrefix}-classes`;

  return (
    <div className="flex flex-col gap-3">
      {classes.length > 0 ? (
        <div
          role="group"
          aria-labelledby={pickerLabel}
          className="flex flex-wrap items-center gap-2"
        >
          <span id={pickerLabel} className="text-sm text-graphite">
            Class:
          </span>
          {classes.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === shown}
              className={cn(
                toggleClass,
                name === shown && "border-ink bg-sunken font-semibold",
              )}
              onClick={() => onPick(name)}
            >
              <ClassGlyph variant="pencil" name={name} />
              {name}
            </button>
          ))}
        </div>
      ) : null}

      <div
        aria-hidden="true"
        className="relative w-full overflow-hidden rounded-[3px] border border-rule bg-sunken"
        style={{ aspectRatio: `${aspect}` }}
      >
        {imageSrc !== null ? (
          // eslint-disable-next-line @next/next/no-img-element -- served by our own relay, already resized
          <img
            src={imageSrc}
            alt=""
            className="absolute inset-0 size-full object-cover opacity-55 grayscale"
            onError={onImageError}
          />
        ) : null}
        {density !== null && shown !== undefined ? (
          <svg
            className="absolute inset-0 size-full"
            viewBox={`0 0 ${grid.columns} ${grid.rows}`}
            preserveAspectRatio="none"
          >
            <defs>
              <filter id={filterId} x="-5%" y="-5%" width="110%" height="110%">
                <feGaussianBlur stdDeviation="0.5" />
              </filter>
            </defs>
            <g filter={`url(#${filterId})`} fill={classColor(shown)}>
              {density.values.map((value, cell) =>
                value < MIN_DRAWN_DENSITY ? null : (
                  <rect
                    key={cell}
                    x={cell % grid.columns}
                    y={Math.floor(cell / grid.columns)}
                    width={1.02}
                    height={1.02}
                    fillOpacity={value * MAX_FILL_OPACITY}
                  />
                ),
              )}
            </g>
          </svg>
        ) : null}
      </div>

      <div className="flex flex-col gap-1 text-sm text-ink" aria-live="polite">
        {shown !== undefined ? (
          <p>{describePlacement(placementSummary(framing, shown))}</p>
        ) : (
          <p>
            {framing.photos.length === 0
              ? "No photo could be placed in the first photo's frame."
              : "The detector found no objects in these photos."}
          </p>
        )}
        {leftOut.map((note) => (
          <p key={note} className="text-graphite">
            {note}
          </p>
        ))}
        <p className="text-xs text-graphite">
          {data.aligned
            ? `Positions are in the frame of the first photo (${firstPhoto.photo_id}), after correcting each photo for camera movement estimated from its boxes.`
            : "Positions are where each photo saw them; if the camera moved between photos, the same spot on the counter can appear in different places."}{" "}
          Regions are thirds of the image across and down, in image directions.
        </p>
      </div>
    </div>
  );
}
