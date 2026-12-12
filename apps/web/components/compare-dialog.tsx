"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { BoxOverlay } from "@/components/box-overlay";
import { ClassGlyph, classColor } from "@/components/class-glyph";
import type { LogEntry } from "@/lib/change-log";
import {
  boxesOfClass,
  describeBox,
  detectorSawAllText,
  detectorSawText,
  loadSnapshot,
  photoAspect,
} from "@/lib/compare";
import { classPlural, formatClock, formatInterval } from "@/lib/format";
import { photoUrl } from "@/lib/params";
import type { PhotoRef, Snapshot } from "@/lib/schemas";
import { cn } from "@/lib/utils";

/*
 * "Compare": a modal before/after view of two photos. `ComparePhotosDialog` is
 * the generic view (any two photos, optionally focused on one class);
 * `CompareChange` uses it for the two photos that bound one change in the
 * log. Side by side shows both photos with their boxes; the fade view stacks
 * them in one frame. Below the photos the boxes are listed in words, so the
 * comparison works without seeing images.
 *
 * The dialog's content mounts only while it is open, keyed by the two photos,
 * so each opening loads fresh and nothing from another pair is ever shown.
 */

type Side = "before" | "after";

export type SideLabels = Record<Side, string>;

const DEFAULT_SIDE_LABELS: SideLabels = { before: "Before", after: "After" };

type LoadState =
  | { status: "loading" }
  | { status: "error"; side: Side; message: string }
  | { status: "ready"; before: Snapshot; after: Snapshot };

const pill =
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[3px] border border-rule-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-sunken";

export function CompareChange({
  entry,
  before,
  onShowAfter,
}: {
  entry: LogEntry;
  /** The photo before the change; entries without one cannot be compared. */
  before: PhotoRef;
  /** Shows the after photo on the page (the change log's `onSelect`). */
  onShowAfter: () => void;
}) {
  const { change } = entry.change;
  const interval = formatInterval(
    change.happened_after?.captured_at ?? null,
    change.happened_by.captured_at,
  );
  return (
    <ComparePhotosDialog
      idPrefix={dialogId(entry)}
      before={before}
      after={entry.after}
      title={entry.title}
      when={interval.replace(/^./, (c) => c.toUpperCase())}
      detail={
        <>
          {" · confirmed "}
          <span className="tabular">
            {change.count_before} → {change.count_after}
          </span>
        </>
      }
      focusClass={change.class_name}
      triggerLabel="Compare"
      // Photo numbers tell apart buttons whose titles repeat.
      triggerDescription={`the photos before and after: ${entry.title}${
        entry.change.afterIndex === null
          ? ""
          : ` (photos ${entry.change.afterIndex + 1} and ${entry.change.byIndex + 1})`
      }`}
      showAfterLabel="Show the after photo"
      onShowAfter={onShowAfter}
    />
  );
}

/**
 * A "Compare" button that opens a modal before/after view of any two photos.
 * With `focusClass`, that class's boxes are drawn at full strength and listed;
 * without it every box is drawn and listed.
 */
export function ComparePhotosDialog({
  idPrefix,
  before,
  after,
  title,
  when,
  detail,
  focusClass = null,
  sideLabels = DEFAULT_SIDE_LABELS,
  triggerLabel,
  triggerDescription,
  triggerClassName,
  showAfterLabel,
  onShowAfter,
}: {
  /** A DOM-safe id prefix, unique within the page. */
  idPrefix: string;
  /** The earlier photo. */
  before: PhotoRef;
  /** The later photo. */
  after: PhotoRef;
  /** The dialog's heading. */
  title: string;
  /** The line under the heading; with the title, it names the dialog. */
  when: string;
  /** Shown after `when` on the same line (not part of the dialog's name). */
  detail?: ReactNode;
  /** Emphasise and list only this class's boxes; null shows every box. */
  focusClass?: string | null;
  /** Names for the two photos, "Before" / "After" by default. */
  sideLabels?: SideLabels;
  /** Visible text of the button that opens the dialog. */
  triggerLabel: string;
  /** Screen-reader-only words after `triggerLabel` saying what is compared. */
  triggerDescription?: string;
  /** Replaces the button's default outlined style. */
  triggerClassName?: string;
  /** Text of the footer button that shows the after photo on the page. */
  showAfterLabel: string;
  /** Shows the after photo on the page; the dialog closes afterwards. */
  onShowAfter: () => void;
}) {
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Whether the current press began on the backdrop. A drag that starts on
  // the fade slider and ends outside the panel also fires a click on the
  // dialog, and must not close it.
  const pressOnBackdrop = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
  }, [open]);

  const close = () => dialogRef.current?.close();

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName ?? pill}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
      >
        {triggerLabel}
        {triggerDescription ? (
          <span className="sr-only"> {triggerDescription}</span>
        ) : null}
      </button>
      <dialog
        ref={dialogRef}
        onClose={() => {
          setOpen(false);
          triggerRef.current?.focus();
        }}
        // A press and release on the dialog element itself (not its content)
        // is a click on the backdrop. Escape and the Close buttons cover
        // keyboard users.
        onPointerDown={(event) => {
          pressOnBackdrop.current = event.target === event.currentTarget;
        }}
        onClick={(event) => {
          if (pressOnBackdrop.current && event.target === event.currentTarget)
            close();
          pressOnBackdrop.current = false;
        }}
        aria-labelledby={`${idPrefix}-title ${idPrefix}-when`}
        className="m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-6xl overflow-y-auto overscroll-contain rounded-[3px] border border-rule bg-surface p-0 text-ink shadow-float backdrop:bg-black/60"
      >
        {open ? (
          <CompareBody
            key={`${before.photo_id}|${after.photo_id}`}
            idPrefix={idPrefix}
            before={before}
            after={after}
            title={title}
            when={when}
            detail={detail}
            focusClass={focusClass}
            sideLabels={sideLabels}
            showAfterLabel={showAfterLabel}
            onShowAfter={() => {
              onShowAfter();
              close();
            }}
            onClose={close}
          />
        ) : null}
      </dialog>
    </>
  );
}

/** A DOM-safe id prefix, unique per entry within the page. */
function dialogId(entry: LogEntry): string {
  return `compare-${entry.change.byIndex}-${entry.change.change.class_name.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

function CompareBody({
  idPrefix,
  before,
  after,
  title,
  when,
  detail,
  focusClass,
  sideLabels,
  showAfterLabel,
  onShowAfter,
  onClose,
}: {
  idPrefix: string;
  before: PhotoRef;
  after: PhotoRef;
  title: string;
  when: string;
  detail: ReactNode;
  focusClass: string | null;
  sideLabels: SideLabels;
  showAfterLabel: string;
  onShowAfter: () => void;
  onClose: () => void;
}) {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState<"side" | "fade">("side");
  const [fadePercent, setFadePercent] = useState(50);
  // Boxes can cover what changed; B toggles them here as on the main photo.
  const [showBoxes, setShowBoxes] = useState(true);
  const [failedSrcs, setFailedSrcs] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const fadeId = useId();

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      loadSnapshot(before.photo_id, controller.signal),
      loadSnapshot(after.photo_id, controller.signal),
    ])
      .then(([b, a]) => {
        if (controller.signal.aborted) return;
        if (!b.ok)
          setLoad({ status: "error", side: "before", message: b.message });
        else if (!a.ok)
          setLoad({ status: "error", side: "after", message: a.message });
        else
          setLoad({ status: "ready", before: b.snapshot, after: a.snapshot });
      })
      .catch(() => {
        // Only an abort reaches here (loadSnapshot reports other failures),
        // and an aborted load belongs to a closed or replaced dialog.
      });
    return () => controller.abort();
  }, [before.photo_id, after.photo_id, attempt]);

  const retry = () => {
    setLoad({ status: "loading" });
    setAttempt((n) => n + 1);
  };

  const markFailed = (src: string) =>
    setFailedSrcs((prev) => new Set(prev).add(src));

  return (
    <div
      className="flex flex-col gap-5 p-4 sm:p-6"
      onKeyDown={(event) => {
        if (
          (event.key === "b" || event.key === "B") &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          mode === "side"
        ) {
          event.preventDefault();
          setShowBoxes((shown) => !shown);
        }
      }}
    >
      <header className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          {focusClass !== null ? (
            <ClassGlyph variant="pencil" name={focusClass} className="mt-1" />
          ) : null}
          <div className="min-w-0">
            <h2
              id={`${idPrefix}-title`}
              className="font-display text-2xl font-bold text-ink"
            >
              {title}
            </h2>
            <p className="text-sm text-graphite">
              <span id={`${idPrefix}-when`}>{when}</span>
              {detail}
            </p>
          </div>
        </div>
        <button
          type="button"
          className={cn(pill, "shrink-0")}
          onClick={onClose}
        >
          Close
        </button>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <div
          role="group"
          aria-label="Comparison view"
          className="inline-flex w-fit flex-wrap gap-1 rounded-[3px] border border-rule bg-sunken p-1"
        >
          {(
            [
              ["side", "Side by side"],
              ["fade", "Overlay / fade"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
              className={cn(
                "inline-flex min-h-11 items-center rounded-[3px] px-4 text-sm font-medium",
                mode === value
                  ? "bg-ink text-stone"
                  : "text-ink hover:bg-surface",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {/* The fade view never draws boxes, so the toggle is for side by side. */}
        {mode === "side" ? (
          <button
            type="button"
            aria-pressed={showBoxes}
            title="Show boxes (B)"
            onClick={() => setShowBoxes((shown) => !shown)}
            className={cn(pill, showBoxes && "border-ink bg-sunken")}
          >
            Boxes
            <kbd className="text-xs text-graphite" aria-hidden="true">
              B
            </kbd>
          </button>
        ) : null}
      </div>

      <div aria-live="polite" className="text-sm text-graphite">
        {load.status === "loading" ? (
          <p className="appear-later">Loading both photos…</p>
        ) : null}
      </div>

      {load.status === "error" ? (
        <div
          role="alert"
          className="flex flex-col items-start gap-3 rounded-[3px] border border-rule bg-sunken p-4 text-sm"
        >
          <p className="text-ink">
            The photos could not be compared. {sideLabels[load.side]} photo:{" "}
            {load.message}
          </p>
          <button type="button" className={pill} onClick={retry}>
            Try again
          </button>
        </div>
      ) : null}

      {load.status === "ready" ? (
        <>
          {mode === "side" ? (
            <div className="grid gap-4 md:grid-cols-2">
              <ComparePhoto
                label={sideLabels.before}
                snapshot={load.before}
                showBoxes={showBoxes}
                focusClass={focusClass}
                failedSrcs={failedSrcs}
                onFailed={markFailed}
              />
              <ComparePhoto
                label={sideLabels.after}
                snapshot={load.after}
                showBoxes={showBoxes}
                focusClass={focusClass}
                failedSrcs={failedSrcs}
                onFailed={markFailed}
              />
            </div>
          ) : (
            <FadeView
              fadeId={fadeId}
              before={load.before}
              after={load.after}
              sideLabels={sideLabels}
              fadePercent={fadePercent}
              onFade={setFadePercent}
              failedSrcs={failedSrcs}
              onFailed={markFailed}
            />
          )}
          <BoxList
            idPrefix={idPrefix}
            before={load.before}
            after={load.after}
            focusClass={focusClass}
            sideLabels={sideLabels}
          />
        </>
      ) : null}

      <footer className="flex flex-wrap justify-end gap-2 border-t border-rule pt-4">
        <button type="button" className={pill} onClick={onClose}>
          Close
        </button>
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-[3px] bg-ink px-4 text-sm font-medium text-stone hover:opacity-90"
          onClick={onShowAfter}
        >
          {showAfterLabel}
        </button>
      </footer>
    </div>
  );
}

/** The 1280 px photo URL, or null when it is not on this machine or failed. */
function shownSrc(
  snapshot: Snapshot,
  failedSrcs: ReadonlySet<string>,
): string | null {
  const photo = snapshot.photo;
  if (!photo || !snapshot.image?.available) return null;
  const src = photoUrl(photo.photo_id, 1280);
  return src !== null && !failedSrcs.has(src) ? src : null;
}

function unavailableText(snapshot: Snapshot): string {
  return snapshot.image?.available
    ? "The photo could not be loaded."
    : "This photo is not on this machine.";
}

function OpenOriginal({ snapshot }: { snapshot: Snapshot }) {
  const href = snapshot.photo
    ? photoUrl(snapshot.photo.photo_id, "full")
    : null;
  if (href === null || !snapshot.image?.available) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(pill, "px-3")}
    >
      Open original
      <span aria-hidden="true">↗</span>
      <span className="sr-only">(full size, opens in a new tab)</span>
    </a>
  );
}

function ComparePhoto({
  label,
  snapshot,
  showBoxes,
  focusClass,
  failedSrcs,
  onFailed,
}: {
  label: string;
  snapshot: Snapshot;
  showBoxes: boolean;
  focusClass: string | null;
  failedSrcs: ReadonlySet<string>;
  onFailed: (src: string) => void;
}) {
  const src = shownSrc(snapshot, failedSrcs);
  const seenText =
    focusClass === null
      ? detectorSawAllText(snapshot.objects)
      : detectorSawText(
          boxesOfClass(snapshot.objects, focusClass).length,
          focusClass,
        );
  return (
    <figure className="flex min-w-0 flex-col gap-2">
      <div
        className="relative w-full overflow-hidden rounded-[3px] border border-rule bg-sunken"
        style={{ aspectRatio: photoAspect(snapshot.image) }}
      >
        {src !== null ? (
          // eslint-disable-next-line @next/next/no-img-element -- served by our own relay, already resized
          <img
            src={src}
            width={snapshot.image?.width_px}
            height={snapshot.image?.height_px}
            alt=""
            decoding="async"
            className="absolute inset-0 size-full object-cover"
            onError={() => onFailed(src)}
          />
        ) : (
          <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-graphite">
            {unavailableText(snapshot)} Its boxes are still listed below.
          </p>
        )}
        {showBoxes ? (
          <BoxOverlay objects={snapshot.objects} focusClass={focusClass} />
        ) : null}
      </div>
      <figcaption className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-col">
          <span className="font-medium text-ink">
            {label}
            {snapshot.photo ? (
              <span className="tabular">
                {" · "}
                {formatClock(snapshot.photo.captured_at, true)}
              </span>
            ) : null}
          </span>
          <span className="text-sm text-graphite">{seenText}</span>
        </span>
        <OpenOriginal snapshot={snapshot} />
      </figcaption>
    </figure>
  );
}

function FadeView({
  fadeId,
  before,
  after,
  sideLabels,
  fadePercent,
  onFade,
  failedSrcs,
  onFailed,
}: {
  fadeId: string;
  before: Snapshot;
  after: Snapshot;
  sideLabels: SideLabels;
  fadePercent: number;
  onFade: (percent: number) => void;
  failedSrcs: ReadonlySet<string>;
  onFailed: (src: string) => void;
}) {
  const beforeSrc = shownSrc(before, failedSrcs);
  const afterSrc = shownSrc(after, failedSrcs);
  const missing = [
    beforeSrc === null
      ? `${sideLabels.before}: ${unavailableText(before)}`
      : null,
    afterSrc === null ? `${sideLabels.after}: ${unavailableText(after)}` : null,
  ].filter((text) => text !== null);
  return (
    <div className="flex flex-col gap-3">
      <div
        className="relative mx-auto w-full overflow-hidden rounded-[3px] border border-rule bg-sunken"
        style={{
          aspectRatio: photoAspect(before.image),
          // No taller than 60% of the screen, so the slider below stays in
          // view while the photos fade.
          maxWidth: `calc(60dvh * ${photoAspect(before.image)})`,
        }}
      >
        {beforeSrc !== null ? (
          // eslint-disable-next-line @next/next/no-img-element -- served by our own relay, already resized
          <img
            src={beforeSrc}
            alt=""
            decoding="async"
            className="absolute inset-0 size-full object-cover"
            onError={() => onFailed(beforeSrc)}
          />
        ) : null}
        {afterSrc !== null ? (
          // eslint-disable-next-line @next/next/no-img-element -- served by our own relay, already resized
          <img
            src={afterSrc}
            alt=""
            decoding="async"
            className="absolute inset-0 size-full object-cover"
            style={{ opacity: fadePercent / 100 }}
            onError={() => onFailed(afterSrc)}
          />
        ) : null}
        {missing.length > 0 ? (
          <p className="absolute inset-x-0 bottom-0 bg-surface/90 p-3 text-center text-sm text-ink">
            {missing.join(" ")}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={fadeId} className="text-sm font-medium text-ink">
          {sideLabels.before} ↔ {sideLabels.after}
        </label>
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="text-sm text-graphite">
            {sideLabels.before}
          </span>
          <input
            id={fadeId}
            type="range"
            min={0}
            max={100}
            step={1}
            value={fadePercent}
            onChange={(event) => onFade(Number(event.target.value))}
            aria-valuetext={`${fadePercent}% ${sideLabels.after.toLowerCase()} photo`}
            className="min-h-11 min-w-0 flex-1 accent-focus"
          />
          <span aria-hidden="true" className="text-sm text-graphite">
            {sideLabels.after}
          </span>
        </div>
        <p className="text-xs text-graphite">
          Boxes are hidden in this view. Handheld photos may not line up
          exactly, so an object that stayed put can still appear to shift.
        </p>
      </div>
    </div>
  );
}

function BoxList({
  idPrefix,
  before,
  after,
  focusClass,
  sideLabels,
}: {
  idPrefix: string;
  before: Snapshot;
  after: Snapshot;
  focusClass: string | null;
  sideLabels: SideLabels;
}) {
  const sides: [Side, Snapshot][] = [
    ["before", before],
    ["after", after],
  ];
  const firstObject = before.objects[0] ?? after.objects[0];
  const exampleClass = focusClass ?? firstObject?.class_name ?? null;
  return (
    <div className="grid gap-4 rounded-[3px] border border-rule bg-sunken/50 p-4 md:grid-cols-2">
      {sides.map(([side, snapshot]) => {
        const boxes =
          focusClass === null
            ? snapshot.objects.map((object, index) => ({ index, object }))
            : boxesOfClass(snapshot.objects, focusClass);
        const headingId = `${idPrefix}-${side}-boxes`;
        return (
          <section key={side} aria-labelledby={headingId} className="min-w-0">
            <h3 id={headingId} className="text-sm font-semibold text-ink">
              {sideLabels[side]}
              {snapshot.photo ? (
                <span className="tabular">
                  {" · "}
                  {formatClock(snapshot.photo.captured_at, true)}
                </span>
              ) : null}
            </h3>
            {boxes.length === 0 ? (
              <p className="mt-2 text-sm text-graphite">
                {focusClass === null
                  ? "The detector found nothing in this photo."
                  : `No ${classPlural(focusClass)} detected in this photo.`}
              </p>
            ) : (
              <ul className="mt-2 flex flex-col gap-1.5">
                {boxes.map(({ index, object }) => (
                  <li
                    key={`${object.label}-${index}`}
                    className="flex items-center gap-2 text-sm text-ink"
                  >
                    <span
                      aria-hidden="true"
                      className="flex h-6 min-w-6 items-center justify-center rounded-full text-xs font-semibold text-white tabular"
                      style={{ backgroundColor: classColor(object.class_name) }}
                    >
                      {index + 1}
                    </span>
                    <span className="min-w-0 break-words">
                      {describeBox(object)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {exampleClass !== null ? (
        <p className="text-xs text-graphite md:col-span-2">
          Labels like “{exampleClass} 1” count the boxes in one photo only; they
          are not identities across photos.
        </p>
      ) : null}
    </div>
  );
}
