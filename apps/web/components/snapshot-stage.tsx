"use client";

import { useState } from "react";
import type { StageMode } from "@/lib/params";
import { BeforeAfter } from "@/components/before-after";
import { BoxOverlay } from "@/components/box-overlay";
import {
  ChangeHolograms,
  overlayCaption,
  useChangeOverlay,
} from "@/components/change-holograms";
import { ClassGlyph, classColor } from "@/components/class-glyph";
import { Counter3D } from "@/components/counter-3d";
import { MoveTrailsOverlay, useMoveTrails } from "@/components/move-trails";
import { ZoomablePhoto } from "@/components/zoomable-photo";
import {
  classPlural,
  clockPair,
  formatClock,
  formatDay,
  formatOffset,
  parseLocal,
  secondsForAll,
} from "@/lib/format";
import { changesAtPhoto } from "@/lib/change-overlay";
import { moveCaption, type Move } from "@/lib/moves";
import { photoUrl } from "@/lib/params";
import type { CountChange, PhotoRef, Snapshot } from "@/lib/schemas";
import type { ZoomView } from "@/lib/zoom";

/*
 * The photo with the detector's boxes drawn over it. The drawing is
 * aria-hidden; its text alternative, the list of boxes, is in the console's
 * "In photo" tab (components/photo-objects), and hovering or focusing an item
 * there highlights its box here through `highlight`. Zoom, the boxes toggle
 * (off, the photo is shown alone, as the phone took it) and the detections /
 * 3D choice live in the workbench, so they carry over from photo to photo. On
 * a photo where the history confirmed a change, holograms mark it
 * (components/change-holograms), and Before / after wipes between the
 * change's two photos: the last with the old count and this one, the first
 * with the new (components/before-after). Where an object moved into this
 * photo, its old spot, an arrow and a tag show the move
 * (components/move-trails), and Before / after wipes between the move's two
 * photos when no count changed here. A class an assistant answer pointed
 * at is picked out, with a way back to every box.
 *
 * From lg the stage fills the console's height: the photo, the wipe or the 3D
 * view sits in `.stage-fit`, which sizes it to the room left (app/renders.css).
 */

export type { StageMode };

export function SnapshotStage({
  snapshot,
  changes,
  photos = null,
  onSelectPhoto,
  loading,
  showBoxes,
  onToggleBoxes,
  mode,
  onMode,
  view,
  onView,
  focusClass = null,
  onClearFocus = () => {},
  highlight = null,
  moves = null,
  moveClass = null,
  onSwipe,
}: {
  snapshot: Snapshot;
  /** The session's confirmed changes, for the holograms on this photo. */
  changes: CountChange[];
  /** The session's photos, for the 3D view's history layers (what was taken away, the replay). */
  photos?: PhotoRef[] | null;
  /** Opens one of the session's photos by index; the 3D view's taken-away objects open where they were last seen. */
  onSelectPhoto?: (index: number) => void;
  loading: boolean;
  showBoxes: boolean;
  onToggleBoxes: () => void;
  mode: StageMode;
  onMode: (mode: StageMode) => void;
  view: ZoomView;
  onView: (update: (view: ZoomView) => ZoomView) => void;
  /** A class an assistant answer pointed at ("cup"): its boxes are picked out. */
  focusClass?: string | null;
  onClearFocus?: () => void;
  /** The box the "In photo" list is pointing at, highlighted in the drawing. */
  highlight?: number | null;
  /** The session's recorded moves; null when not recorded or not loaded. */
  moves?: readonly Move[] | null;
  /**
   * The class chosen in the Moves or Where tab: only its moves are drawn, and
   * the caption counts the rest. Null draws every move.
   */
  moveClass?: string | null;
  /**
   * A sideways touch swipe on the photo (1: next, -1: previous), so a phone
   * need not scroll down to the arrows under it for each photo.
   */
  onSwipe?: (step: 1 | -1) => void;
}) {
  // Per photo: the stage remounts for each, so a wipe never outlives its change.
  const [comparing, setComparing] = useState(false);
  const overlay = useChangeOverlay(changes, snapshot);
  const moved = useMoveTrails(moves, snapshot.photo?.photo_id ?? null);
  const arrived =
    moveClass === null
      ? moved.arrived
      : moved.arrived.filter((move) => move.class_name === moveClass);
  const trails =
    moved.trails === null || moveClass === null
      ? moved.trails
      : moved.trails.filter((trail) => trail.move.class_name === moveClass);
  const otherMoves = moved.arrived.length - arrived.length;
  const photo = snapshot.photo;
  const image = snapshot.image;

  if (photo === null || image === null) {
    return null;
  }

  const src = photoUrl(photo.photo_id, 1280);
  const fullSrc = photoUrl(photo.photo_id, "full");
  const aspect =
    image.width_px > 0 && image.height_px > 0
      ? `${image.width_px} / ${image.height_px}`
      : "4 / 3";
  // Width over height, for fitting the photo to the console's height.
  const ratio =
    image.width_px > 0 && image.height_px > 0
      ? image.width_px / image.height_px
      : 4 / 3;
  const offset = formatOffset(parseLocal(photo.captured_at).offset);
  // The photo before a change confirmed here: the last with the old count;
  // or, with no change here, the last photo before a move into this one.
  const changedFrom =
    changesAtPhoto(changes, photo.photo_id).find((c) => c.happened_after)
      ?.happened_after ?? null;
  const before =
    changedFrom ?? (arrived[0] ?? moved.arrived[0])?.before.photo ?? null;
  // The moves whose old spot is in the photo the wipe shows.
  const wipedMoves = arrived.filter(
    (move) => move.before.photo.photo_id === before?.photo_id,
  );
  const chosenText =
    mode === "detections"
      ? moveCaption(arrived, trails, moved.ready, null, snapshot.objects)
      : mode === "3d"
        ? moveCaption(
            arrived,
            trails,
            moved.ready,
            snapshot.objects,
            snapshot.objects,
          )
        : null;
  // Moves of other classes are left out of the drawing, never unmentioned.
  const othersText =
    otherMoves > 0 && (mode === "detections" || mode === "3d")
      ? `${otherMoves === 1 ? "A move" : `${otherMoves} moves`} of other classes ${otherMoves === 1 ? "arrives" : "arrive"} here too, not drawn while ${moveClass} moves are chosen.`
      : null;
  const movesText =
    [chosenText, othersText].filter((text) => text !== null).join(" ") || null;
  const beforeSrc = before ? photoUrl(before.photo_id, 1280) : null;
  const canCompare =
    mode === "detections" && image.available && beforeSrc !== null;
  const wiping = canCompare && comparing;
  // A class a link pointed at (an answer's photo link or the landing
  // page's): its boxes here, or the amber mark where one
  // taken away had stood, or neither (said so, rather than pointing at nothing).
  const pointed = focusClass;
  // The boxes whose number badges BoxOverlay draws (a pointed-at class fades
  // the rest and drops their badges); the "moved" tags keep clear of them.
  const badgeCorners = snapshot.objects
    .filter((item) => pointed === null || item.class_name === pointed)
    .map((item) => ({ left: item.box.left, top: item.box.top }));
  const marks = overlay?.marks ?? [];
  const tookMarks = marks.filter((mark) => mark.kind === "took");
  const putMarks = marks.filter((mark) => mark.kind === "put");
  const pointedText =
    pointed === null
      ? null
      : snapshot.objects.some((item) => item.class_name === pointed)
        ? `Picked out: the ${classPlural(pointed)} here.`
        : overlay?.marks.some(
              (mark) => mark.kind === "took" && mark.className === pointed,
            )
          ? `Picked out: amber marks where the ${pointed} taken away had stood.`
          : `Picked out: the ${pointed}, but none was detected in this photo.`;

  return (
    <section
      aria-labelledby="snapshot-heading"
      className="flex min-w-0 scroll-mt-20 flex-col gap-3 lg:min-h-0 lg:flex-1"
    >
      {/* The tools get their own row, starting with the Detections/3D switch,
          so the switch stays put when 3D hides the buttons after it. */}
      <div className="flex flex-col items-start gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <h2 id="snapshot-heading" className="sr-only">
            Photo
          </h2>
          {/* The heading above already says "Photo" to screen readers. */}
          <p aria-hidden="true" className="console-label text-graphite">
            Photo
          </p>
          <p className="font-display text-3xl leading-none font-extrabold text-ink tabular">
            {formatClock(
              photo.captured_at,
              // As on every photo of the session, so stepping to a photo on
              // the whole minute never drops the seconds.
              photos ? secondsForAll(photos.map((p) => p.captured_at)) : true,
            )}
          </p>
          <p className="text-sm text-graphite">
            {formatDay(photo.captured_at)} · {offset} · photo{" "}
            <span className="tabular">
              {(snapshot.photo_index ?? 0) + 1} of{" "}
              {snapshot.session_photo_count ?? "?"}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Show as"
            className="inline-flex rounded-[3px] border border-rule-strong bg-surface p-0.5"
          >
            {(
              [
                ["detections", "Detections"],
                ["3d", "3D"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                onClick={() => onMode(value)}
                className="stage-mode inline-flex min-h-11 min-w-12 items-center justify-center rounded-[2px] px-3 text-sm font-medium"
              >
                {label}
              </button>
            ))}
          </div>
          {canCompare ? (
            <button
              type="button"
              aria-pressed={comparing}
              onClick={() => setComparing((on) => !on)}
              className="stage-compare inline-flex min-h-11 items-center gap-1.5 rounded-[3px] border border-rule-strong bg-surface px-3 text-sm font-medium text-ink hover:bg-sunken"
            >
              <span aria-hidden="true">◧</span> Before / after
            </button>
          ) : null}
          {mode === "detections" ? (
            <button
              type="button"
              onClick={onToggleBoxes}
              className="inline-flex min-h-11 items-center rounded-[3px] border border-rule-strong bg-surface px-3 text-sm font-medium text-ink hover:bg-sunken"
            >
              {showBoxes ? "Remove boxes" : "Show boxes"}
            </button>
          ) : null}
          {image.available && fullSrc !== null ? (
            <a
              href={fullSrc}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-[3px] border border-rule-strong bg-surface px-3 text-sm font-medium text-ink hover:bg-sunken"
            >
              <span className="sr-only">Open the </span>
              Original
              <span aria-hidden="true">↗</span>
              <span className="sr-only">
                photo (full size, opens in a new tab)
              </span>
            </a>
          ) : null}
          {/* Below lg the tabs come after the photo and its transport, a
              screen or more down; this goes straight to them. */}
          <a
            href="#console-panel"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-[3px] border border-rule-strong bg-surface px-3 text-sm font-medium text-ink hover:bg-sunken lg:hidden"
          >
            Ask &amp; tabs
            <span aria-hidden="true">↓</span>
          </a>
          <p className="text-sm text-graphite" aria-live="polite">
            {loading ? "Loading photo…" : null}
          </p>
        </div>
      </div>

      {pointed ? (
        <p
          role="status"
          className="stage-pointed flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[3px] px-3 py-1.5 text-sm text-ink"
        >
          <ClassGlyph variant="pencil" name={pointed} />
          <span className="min-w-0">{pointedText}</span>
          <button
            type="button"
            onClick={onClearFocus}
            className="ml-auto min-h-11 font-medium underline underline-offset-4"
          >
            Show every box
          </button>
        </p>
      ) : null}
      <div className="stage-fit" style={{ "--stage-ratio": ratio }}>
        {mode === "3d" ? (
          <Counter3D
            objects={snapshot.objects}
            image={{ width: image.width_px || 4, height: image.height_px || 3 }}
            focusClass={pointed}
            history={
              photos && onSelectPhoto
                ? {
                    photos,
                    changes,
                    photoId: photo.photo_id,
                    onSelectPhoto,
                    trails: moved.ready ? trails : null,
                  }
                : null
            }
          />
        ) : wiping && before && beforeSrc && src ? (
          <BeforeAfter
            aspect={aspect}
            beforeSrc={beforeSrc}
            afterSrc={src}
            beforeLabel={`Before · ${clockPair(before.captured_at, photo.captured_at)[0]}`}
            afterLabel={`After · ${clockPair(before.captured_at, photo.captured_at)[1]}`}
            beforeLayer={
              showBoxes ? (
                <>
                  {tookMarks.length > 0 ? (
                    <ChangeHolograms marks={tookMarks} />
                  ) : null}
                  <MovedBoxes moves={wipedMoves} side="before" />
                </>
              ) : null
            }
            afterLayer={
              showBoxes ? (
                <>
                  {putMarks.length > 0 ? (
                    <ChangeHolograms marks={putMarks} />
                  ) : null}
                  <MovedBoxes moves={wipedMoves} side="after" />
                </>
              ) : null
            }
          />
        ) : (
          <ZoomablePhoto
            aspect={aspect}
            src={image.available ? src : null}
            fullSrc={image.available ? fullSrc : null}
            width={image.width_px}
            height={image.height_px}
            view={view}
            onView={onView}
            dimmed={loading}
            plain={!showBoxes}
            onSwipe={onSwipe}
            fallback={
              image.available
                ? "The photo could not be loaded. The boxes below are still from the history."
                : "This photo is not on this machine. The detector's boxes are still shown."
            }
            overlay={(badgeScale) =>
              // With the boxes removed, the photo is shown alone.
              showBoxes ? (
                <>
                  <BoxOverlay
                    objects={snapshot.objects}
                    highlight={highlight}
                    focusClass={pointed}
                    badgeScale={badgeScale}
                  />
                  {marks.length > 0 ? (
                    <ChangeHolograms
                      key={photo.photo_id}
                      marks={marks}
                      badgeScale={badgeScale}
                    />
                  ) : null}
                  {arrived.length > 0 ? (
                    <MoveTrailsOverlay
                      // Remounted when the trails arrive, so the arrow draws in then.
                      key={`${photo.photo_id}-${trails ? "trails" : "tags"}`}
                      arrived={arrived}
                      trails={trails}
                      width={image.width_px}
                      height={image.height_px}
                      badgeScale={badgeScale}
                      badgeCorners={badgeCorners}
                    />
                  ) : null}
                </>
              ) : null
            }
          />
        )}
      </div>
      {/* Touch screens only, right where the gesture is made. */}
      {onSwipe && mode === "detections" && !wiping ? (
        <p className="-mt-2 hidden text-xs text-graphite pointer-coarse:block">
          Swipe the photo sideways for the next or previous one.
        </p>
      ) : null}
      {wiping && before ? (
        <p className="-mt-2 text-xs text-graphite">
          Drag across the photo, or use the divider&apos;s arrow keys. Left: the
          photo at {formatClock(before.captured_at, true)},{" "}
          {changedFrom
            ? "the last with the old count. Right: this photo, the first with the new one. The change happened between the two."
            : "the last with the object at its old spot (dashed). Right: this photo, the first with it at the new one. It moved between the two."}
        </p>
      ) : null}
      {overlay && mode === "detections" ? (
        <p className="-mt-2 text-xs text-graphite">
          {overlayCaption(overlay)}
          {marks.length > 0 && !showBoxes ? " Show boxes to see them." : ""}
        </p>
      ) : null}
      {movesText ? (
        <p className="-mt-2 text-xs text-graphite">
          {movesText}
          {mode === "detections" && !showBoxes
            ? " Show boxes to see where it came from."
            : ""}
        </p>
      ) : null}
    </section>
  );
}

/** The moved boxes in one of a move's two photos: dashed where it stood, solid where it went. */
function MovedBoxes({
  moves,
  side,
}: {
  moves: readonly Move[];
  side: "before" | "after";
}) {
  if (moves.length === 0) return null;
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 size-full"
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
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
            fill={classColor(move.class_name)}
            fillOpacity={0.12}
            stroke={classColor(move.class_name)}
            strokeWidth={3}
            strokeDasharray={side === "before" ? "8 6" : undefined}
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
    </svg>
  );
}
