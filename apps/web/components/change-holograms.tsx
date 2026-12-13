"use client";

import { useEffect, useMemo, useState } from "react";
import {
  changeOverlay,
  changesAtPhoto,
  type OverlayMark,
  type OverlayPlan,
} from "@/lib/change-overlay";
import { CHANGE_OVERLAYS } from "@/lib/console-renders";
import { classPlural } from "@/lib/format";
import { snapshotSchema, type CountChange, type Snapshot } from "@/lib/schemas";

/*
 * Marks over the photo where the history confirmed a change: a cyan tag on
 * what was put down (no hologram: it is in the photo already), and an amber
 * hologram and tag where something taken away had stood, its box from the
 * photo before (fetched only when a change here needs it). The rule for
 * when a mark is drawn at all is in lib/change-overlay.ts. Decorative: the
 * caption under the photo says the same in words.
 */

type Loaded =
  | { photoId: string; before: Snapshot["objects"] | null; ready: true }
  | { photoId: string; ready: false };

export function useChangeOverlay(
  changes: CountChange[],
  snapshot: Snapshot,
): OverlayPlan | null {
  const photoId = snapshot.photo?.photo_id ?? null;
  const here = useMemo(
    () => (photoId ? changesAtPhoto(changes, photoId) : []),
    [changes, photoId],
  );
  const beforeId = here.find((c) => c.happened_after)?.happened_after?.photo_id;
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    if (!photoId || !beforeId) return;
    const controller = new AbortController();
    fetch(`/api/snapshot?photo=${encodeURIComponent(beforeId)}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const parsed = snapshotSchema.safeParse(await response.json());
        setLoaded({
          photoId,
          before: response.ok && parsed.success ? parsed.data.objects : null,
          ready: true,
        });
      })
      .catch(() => {
        // Without the photo before, only changes it is not needed for are drawn.
        if (!controller.signal.aborted)
          setLoaded({ photoId, before: null, ready: true });
      });
    return () => controller.abort();
  }, [photoId, beforeId]);

  if (!photoId || here.length === 0 || !snapshot.image) return null;
  const before =
    loaded?.ready && loaded.photoId === photoId ? loaded.before : null;
  if (beforeId && !(loaded?.ready && loaded.photoId === photoId)) return null;
  return changeOverlay(here, photoId, snapshot.objects, before, {
    width: snapshot.image.width_px,
    height: snapshot.image.height_px,
  });
}

/** A box this near the photo's top (as a share of its height) gets its tag below. */
const TAG_BELOW_FROM_TOP = 0.08;

function spriteFor(mark: OverlayMark): string | null {
  const sprites = CHANGE_OVERLAYS[mark.className];
  if (!sprites) return null;
  return sprites[mark.orientation][mark.kind];
}

export function ChangeHolograms({
  marks,
  badgeScale = 1,
}: {
  marks: OverlayMark[];
  badgeScale?: number;
}) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      {marks.map((mark, index) => {
        // Put down: only its cyan tag. Taken away: the hologram of what stood there.
        const src = mark.kind === "took" ? spriteFor(mark) : null;
        const { left, top, right, bottom } = mark.box;
        return (
          <div
            key={`${mark.kind}-${mark.className}-${index}`}
            className="holo-mark absolute"
            data-kind={mark.kind}
            style={{
              left: `${left * 100}%`,
              top: `${top * 100}%`,
              width: `${(right - left) * 100}%`,
              height: `${(bottom - top) * 100}%`,
              "--order": index,
            }}
          >
            {src ? (
              // eslint-disable-next-line @next/next/no-img-element -- a small static sprite inside the zoom layer; next/image's wrapper would break its absolute layout
              <img
                src={src}
                alt=""
                className="holo-mark-sprite size-full object-contain object-bottom"
              />
            ) : null}
            <span
              className={
                // Above the box, or below it where the box meets the photo's
                // top edge (above, it would be cut off).
                top < TAG_BELOW_FROM_TOP
                  ? "holo-mark-tag console-label absolute top-full left-0 mt-1 origin-top-left whitespace-nowrap"
                  : "holo-mark-tag console-label absolute bottom-full left-0 mb-1 origin-bottom-left whitespace-nowrap"
              }
              style={{ scale: badgeScale }}
            >
              {mark.kind === "put" ? "+ " : "− "}
              {mark.className}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** The marks in words, for the caption under the photo. */
export function overlayCaption(plan: OverlayPlan): string | null {
  const parts: string[] = [];
  const put = plan.marks.filter((m) => m.kind === "put");
  const took = plan.marks.filter((m) => m.kind === "took");
  const names = (marks: OverlayMark[]) =>
    [...new Set(marks.map((m) => m.className))].join(" and ");
  if (put.length) parts.push(`cyan shows the ${names(put)} put down`);
  if (took.length)
    parts.push(`amber shows where the ${names(took)} taken away stood`);
  for (const u of plan.unplaced) {
    parts.push(
      `${u.count} ${u.count === 1 ? u.className : classPlural(u.className)} ${
        u.kind === "put" ? "put down" : "taken away"
      } here, but the boxes do not say which, so ${u.count === 1 ? "it is" : "they are"} not drawn`,
    );
  }
  if (parts.length === 0) return null;
  const text = parts.join("; ");
  return `Changed here: ${text}.`;
}
