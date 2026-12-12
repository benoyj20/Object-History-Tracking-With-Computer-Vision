"use client";

import { useEffect, useMemo, useState } from "react";
import { MarginTime } from "@/components/change-log";
import { ClassGlyph } from "@/components/class-glyph";
import { ComparePhotosDialog } from "@/components/compare-dialog";
import { OutlinedThumb } from "@/components/outlined-thumb";
import { PanelSubheading } from "@/components/panel-heading";
import { formatInterval } from "@/lib/format";
import { pickups, pickupSpots, type PickupSpots } from "@/lib/pickups";
import type { CountChange, PhotoRef } from "@/lib/schemas";
import { sessionBoxesSchema, sessionBoxesUrl } from "@/lib/session-boxes";
import { cn } from "@/lib/utils";

/*
 * "Lifted, then set down": each confirmed taking away paired with the next
 * putting down of its class (lib/pickups.ts). Filmed from a fixed stand,
 * picking a glass up and putting it down elsewhere is recorded this way,
 * not as a move. The entry never claims it was the same object, and says
 * whether it came back to the same spot only when the session's boxes and
 * the camera alignment settle it; the boxes are fetched once, when this list
 * is first shown.
 */

type Boxes =
  | { state: "loading" }
  | { state: "ready"; spots: (PickupSpots | null)[] }
  | { state: "failed" };

function verdict(spots: PickupSpots | null): string | null {
  if (!spots || spots.sameSpot === null) return null;
  return spots.sameSpot ? "at the same spot" : "at another spot";
}

function capitalise(text: string): string {
  return text.replace(/^./, (c) => c.toUpperCase());
}

export function PickupLog({
  sessionId,
  changes,
  photos,
  index,
  onSelect,
}: {
  sessionId: string;
  changes: CountChange[];
  photos: PhotoRef[];
  index: number;
  onSelect: (index: number) => void;
}) {
  const pairs = useMemo(() => pickups(changes), [changes]);
  const photoIndex = useMemo(
    () => new Map(photos.map((photo, i) => [photo.photo_id, i] as const)),
    [photos],
  );
  const [boxes, setBoxes] = useState<Boxes>({ state: "loading" });

  useEffect(() => {
    if (pairs.length === 0) return;
    const controller = new AbortController();
    fetch(sessionBoxesUrl(sessionId, true), { signal: controller.signal })
      .then(async (response) => {
        const parsed = sessionBoxesSchema.safeParse(await response.json());
        if (controller.signal.aborted) return;
        setBoxes(
          response.ok && parsed.success
            ? {
                state: "ready",
                spots: pairs.map((pair) => pickupSpots(pair, parsed.data)),
              }
            : { state: "failed" },
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) setBoxes({ state: "failed" });
      });
    return () => controller.abort();
  }, [pairs, sessionId]);

  if (pairs.length === 0) return null;

  return (
    <section aria-labelledby="pickups-heading" className="flex flex-col gap-3">
      <PanelSubheading id="pickups-heading" aside={pairs.length}>
        Taken away, then put down
      </PanelSubheading>
      <p className="text-sm text-graphite">
        Each time something was taken away, paired with the next time one of its
        class was put down. The history does not say it was the same object.
        {boxes.state === "failed"
          ? " The boxes could not be loaded, so where each stood is not shown."
          : ""}
      </p>
      <ol className="-mx-1 flex flex-col border-t border-rule">
        {pairs.map((pair, i) => {
          const spots = boxes.state === "ready" ? boxes.spots[i] : null;
          const setDownIndex =
            photoIndex.get(pair.setDown.happened_by.photo_id) ?? null;
          const selected = setDownIndex === index;
          const start =
            pair.lifted.happened_after?.captured_at ??
            pair.lifted.happened_by.captured_at;
          const end = pair.setDown.happened_by.captured_at;
          const where = verdict(spots);
          const fromPhoto = pair.lifted.happened_after;
          const fromIndex = fromPhoto
            ? (photoIndex.get(fromPhoto.photo_id) ?? null)
            : null;
          const title = `${capitalise(pair.className)} taken away, later one put down`;
          return (
            <li
              key={`${pair.className}-${pair.lifted.happened_by.photo_id}-${pair.setDown.happened_by.photo_id}`}
              className={cn(
                "grid grid-cols-[5.25rem_minmax(0,1fr)] border-b border-rule @xl:grid-cols-[6.5rem_minmax(0,1fr)]",
                selected ? "bg-sunken" : "has-[button:hover]:bg-sunken/60",
              )}
            >
              <MarginTime after={start} by={end} selected={selected} />
              {/* The select button and the Compare button are siblings
                  (buttons cannot nest). */}
              <div className="flex min-w-0 flex-col">
                <button
                  type="button"
                  disabled={setDownIndex === null}
                  onClick={() =>
                    setDownIndex !== null && onSelect(setDownIndex)
                  }
                  aria-current={selected ? "true" : undefined}
                  className="flex min-h-11 w-full flex-col gap-3 rounded-[2px] py-4 pr-2 pl-4 text-left @xl:flex-row @xl:items-center @xl:justify-between"
                >
                  <span className="flex min-w-0 flex-col gap-1.5 @xl:flex-1">
                    <span className="flex items-center gap-2 font-medium text-ink">
                      <ClassGlyph name={pair.className} />
                      {title}
                      {where ? ` ${where}` : ""}
                    </span>
                    <span className="text-sm text-graphite">
                      Taken away{" "}
                      {formatInterval(
                        pair.lifted.happened_after?.captured_at ?? null,
                        pair.lifted.happened_by.captured_at,
                      )}
                      .
                    </span>
                    <span className="text-sm text-graphite">
                      Put down{" "}
                      {formatInterval(
                        pair.setDown.happened_after?.captured_at ?? null,
                        pair.setDown.happened_by.captured_at,
                      )}
                      .
                    </span>
                  </span>
                  <span
                    aria-hidden="true"
                    className="flex shrink-0 items-center gap-2"
                  >
                    {fromPhoto ? (
                      <>
                        <OutlinedThumb
                          photoId={fromPhoto.photo_id}
                          capturedAt={fromPhoto.captured_at}
                          label="Before"
                          outlines={
                            spots?.from
                              ? [
                                  {
                                    className: pair.className,
                                    box: spots.from.box,
                                    dashed: true,
                                  },
                                ]
                              : []
                          }
                        />
                        <span className="text-graphite">→</span>
                      </>
                    ) : null}
                    <OutlinedThumb
                      photoId={pair.setDown.happened_by.photo_id}
                      capturedAt={pair.setDown.happened_by.captured_at}
                      label="After"
                      outlines={
                        spots?.to
                          ? [{ className: pair.className, box: spots.to.box }]
                          : []
                      }
                    />
                  </span>
                </button>
                {fromPhoto && setDownIndex !== null ? (
                  <div className="-mt-1 flex pr-2 pb-4 pl-4">
                    <ComparePhotosDialog
                      idPrefix={`compare-pickup-${i}`}
                      before={fromPhoto}
                      after={pair.setDown.happened_by}
                      title={title}
                      when={capitalise(formatInterval(start, end))}
                      detail={where ? ` · ${where}` : undefined}
                      focusClass={pair.className}
                      sideLabels={{
                        before: "Before it was taken away",
                        after: "After one was put down",
                      }}
                      triggerLabel="Compare"
                      triggerDescription={`the photos before and after: ${title}${
                        fromIndex === null
                          ? ""
                          : ` (photos ${fromIndex + 1} and ${setDownIndex + 1})`
                      }`}
                      showAfterLabel="Show the after photo"
                      onShowAfter={() => onSelect(setDownIndex)}
                    />
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
