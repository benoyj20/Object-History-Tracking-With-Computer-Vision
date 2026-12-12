"use client";

import { useCallback, useId, useState, useSyncExternalStore } from "react";
import { MAX_EVIDENCE_PHOTOS, type EvidencePhoto } from "@/lib/evidence";
import { formatClock, formatDay, formatMoment } from "@/lib/format";
import { photoUrl } from "@/lib/params";
import { snapshotSchema, type PhotoRef } from "@/lib/schemas";
import { cn } from "@/lib/utils";

/*
 * The photos an answer rested on, as small cards that jump the page to each.
 * The lookups report only a session and a capture time, so each card resolves
 * its photo through /api/snapshot?at=…. Lookups are shared by every card and
 * re-render through a module-level store keyed by the time: one request per
 * photo, aborted when no card needs it any more.
 */

/** Bounds one photo lookup; the card then shows its time and caption only. */
const LOOKUP_TIMEOUT_MS = 15_000;

type PhotoLookup =
  | { status: "loading" }
  | { status: "found"; photo: PhotoRef }
  /** No photo at that time, or the lookup failed: show no image. */
  | { status: "none"; failed: boolean };

const LOADING: PhotoLookup = { status: "loading" };

interface LookupEntry {
  state: PhotoLookup;
  listeners: Set<() => void>;
  controller: AbortController;
}

const lookups = new Map<string, LookupEntry>();

async function resolvePhoto(at: string, entry: LookupEntry): Promise<void> {
  const { signal } = entry.controller;
  const timer = window.setTimeout(
    () => entry.controller.abort(),
    LOOKUP_TIMEOUT_MS,
  );
  let next: PhotoLookup;
  try {
    const response = await fetch(`/api/snapshot?at=${encodeURIComponent(at)}`, {
      signal,
    });
    const parsed = snapshotSchema.safeParse(await response.json());
    next =
      response.ok && parsed.success
        ? parsed.data.photo
          ? { status: "found", photo: parsed.data.photo }
          : { status: "none", failed: false }
        : { status: "none", failed: true };
  } catch {
    next = { status: "none", failed: true };
  } finally {
    window.clearTimeout(timer);
  }
  // Dropped because every card unmounted first; a later card starts afresh.
  if (lookups.get(at) !== entry) return;
  entry.state = next;
  for (const listener of entry.listeners) listener();
}

function subscribe(at: string, listener: () => void): () => void {
  let entry = lookups.get(at);
  if (!entry) {
    entry = {
      state: LOADING,
      listeners: new Set(),
      controller: new AbortController(),
    };
    lookups.set(at, entry);
    void resolvePhoto(at, entry);
  }
  const current = entry;
  current.listeners.add(listener);
  return () => {
    current.listeners.delete(listener);
    if (current.listeners.size > 0 || lookups.get(at) !== current) return;
    // Keep found photos and empty answers; retry failures next time.
    if (current.state.status === "loading") current.controller.abort();
    if (
      current.state.status === "loading" ||
      (current.state.status === "none" && current.state.failed)
    )
      lookups.delete(at);
  };
}

function usePhotoLookup(at: string): PhotoLookup {
  // A stable subscribe: a new one each render would resubscribe, aborting and
  // restarting the lookup on every re-render of the conversation.
  const subscribeToAt = useCallback(
    (listener: () => void) => subscribe(at, listener),
    [at],
  );
  return useSyncExternalStore(
    subscribeToAt,
    () => lookups.get(at)?.state ?? LOADING,
    () => LOADING,
  );
}

/**
 * The thumbnail's photo ID, only when the lookup returned exactly the photo
 * the evidence named: same session and same capture instant. Anything else
 * would show a photo the answer did not rest on.
 */
function matchingPhotoId(lookup: PhotoLookup, expected: EvidencePhoto) {
  if (lookup.status !== "found") return null;
  const { photo } = lookup;
  return photo.session_id === expected.session &&
    Date.parse(photo.captured_at) === Date.parse(expected.at)
    ? photo.photo_id
    : null;
}

function Thumbnail({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <span className="block aspect-[4/3] overflow-hidden rounded-[3px] border border-rule bg-rule/40">
      {/* eslint-disable-next-line @next/next/no-img-element -- served by our own relay, already resized */}
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        className="size-full object-cover"
        onError={() => setFailed(true)}
      />
    </span>
  );
}

function PhotoCard({
  photo,
  onJump,
}: {
  photo: EvidencePhoto;
  onJump: (session: string, at: string, className: string | null) => void;
}) {
  const lookup = usePhotoLookup(photo.at);
  const photoId = matchingPhotoId(lookup, photo);
  const src = photoId ? photoUrl(photoId, 640) : null;
  return (
    <button
      type="button"
      onClick={() => onJump(photo.session, photo.at, photo.className)}
      aria-label={`Show the photo at ${formatMoment(photo.at, true)}: ${photo.title}`}
      className="flex size-full min-h-11 min-w-11 flex-col gap-1.5 rounded-[3px] border border-rule bg-sunken p-1.5 text-left hover:border-rule-strong"
    >
      {lookup.status === "loading" ? (
        <span
          aria-hidden="true"
          className="block aspect-[4/3] animate-pulse rounded-[3px] bg-rule/40 motion-reduce:animate-none"
        />
      ) : src ? (
        <Thumbnail key={src} src={src} />
      ) : null}
      <span className="flex flex-col px-0.5 pb-0.5">
        <span className="text-xs font-medium text-ink tabular">
          {formatClock(photo.at, true)} · {formatDay(photo.at)}
        </span>
        <span className="line-clamp-2 text-xs text-graphite break-words">
          {photo.title}
        </span>
      </span>
    </button>
  );
}

export function EvidencePhotos({
  photos,
  limit = MAX_EVIDENCE_PHOTOS,
  onJump,
  className,
}: {
  /** Every photo the answer's lookups were about, in lookup order. */
  photos: EvidencePhoto[];
  /** How many show before "Show more". */
  limit?: number;
  onJump: (session: string, at: string, className: string | null) => void;
  className?: string;
}) {
  const headingId = useId();
  const [all, setAll] = useState(false);
  if (photos.length === 0) return null;
  const shown = all ? photos : photos.slice(0, limit);
  const more = photos.length - shown.length;
  return (
    <section aria-labelledby={headingId} className={cn("min-w-0", className)}>
      <h3 id={headingId} className="mb-1.5 text-sm font-medium text-ink">
        Based on these photos
      </h3>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2">
        {shown.map((photo) => (
          <li key={`${photo.session}|${photo.at}`} className="min-w-0">
            <PhotoCard photo={photo} onJump={onJump} />
          </li>
        ))}
      </ul>
      {photos.length > limit ? (
        <button
          type="button"
          className="mt-1 min-h-11 text-sm font-medium text-ink underline underline-offset-4"
          aria-expanded={all}
          onClick={() => setAll((open) => !open)}
        >
          {all
            ? "Show fewer photos"
            : `Show ${more} more ${more === 1 ? "photo" : "photos"}`}
        </button>
      ) : null}
    </section>
  );
}
