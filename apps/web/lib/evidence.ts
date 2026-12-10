import { z } from "zod";
import { countOf, formatInterval, formatMoment, plural } from "./format";
import { isSessionId } from "./params";
import { isoWithOffset, type Evidence } from "./schemas";

/*
 * Describes the assistant's history lookups in plain words. The tool results
 * are the assistant's own JSON (packages/assistant/.../tools.py). Only the few
 * fields shown here are read, each checked with a loose schema; anything else
 * is described generically rather than guessed at.
 */

export interface EvidenceView {
  title: string;
  detail: string | null;
  /**
   * A photo to show in the explorer, when the lookup was about one; with the
   * class a change there was about, so the explorer can point at it.
   */
  jump: { session: string; at: string; className: string | null } | null;
  isError: boolean;
}

const toolPhoto = z.object({ session_id: z.string(), photo_at: isoWithOffset });
const countsResult = z.object({
  as_of_photo: toolPhoto.nullable(),
  counts: z.record(z.string(), z.number()),
});
const photoResult = z.object({
  photo: toolPhoto.nullable(),
  objects: z.array(z.unknown()),
});
const latestResult = z.object({
  session_id: z.string(),
  photo_at: isoWithOffset,
});
const eventsResult = z.object({
  events: z.array(z.unknown()),
  truncated: z.boolean(),
});
const toolChange = z.object({
  session_id: z.string(),
  class_name: z.string(),
  change: z.enum(["added", "removed", "present_at_first_photo"]),
  happened_after: isoWithOffset.nullable(),
  happened_by: isoWithOffset,
});
const sessionsResult = z.object({ sessions: z.array(z.unknown()) });
const errorResult = z.object({ error: z.string() });
const atArgument = z.object({ at: isoWithOffset.nullable() });
const eventArguments = z.object({
  class_name: z.string().nullable(),
  session_id: z.string().nullable(),
});

function jumpTo(
  photo: { session_id: string; photo_at: string } | null,
  className: string | null = null,
) {
  return photo && isSessionId(photo.session_id)
    ? { session: photo.session_id, at: photo.photo_at, className }
    : null;
}

/** The most recent added/removed change among a lookup's events, if any parse. */
function latestChange(events: unknown[]) {
  let latest: z.infer<typeof toolChange> | null = null;
  for (const event of events) {
    const parsed = toolChange.safeParse(event);
    if (!parsed.success || parsed.data.change === "present_at_first_photo")
      continue;
    if (
      latest === null ||
      Date.parse(parsed.data.happened_by) > Date.parse(latest.happened_by)
    )
      latest = parsed.data;
  }
  return latest;
}

function describeCounts(counts: Record<string, number>): string {
  const entries = Object.entries(counts).filter(([, n]) => n > 0);
  return entries.length
    ? entries.map(([name, n]) => countOf(n, name)).join(", ")
    : "nothing counted";
}

export function describeEvidence(item: Evidence): EvidenceView {
  if (item.is_error) {
    const error = errorResult.safeParse(item.result);
    return {
      title: `Rejected lookup: ${item.tool}`,
      detail: error.success
        ? error.data.error
        : "The service refused this lookup.",
      jump: null,
      isError: true,
    };
  }
  switch (item.tool) {
    case "counts_at": {
      const args = atArgument.safeParse(item.arguments);
      const result = countsResult.safeParse(item.result);
      const when =
        args.success && args.data.at
          ? formatMoment(args.data.at)
          : "the latest photo";
      if (!result.success) break;
      return {
        title: `Counts at ${when}`,
        detail: result.data.as_of_photo
          ? `${describeCounts(result.data.counts)}, as of the photo at ${formatMoment(result.data.as_of_photo.photo_at, true)}`
          : "No photo at or before that time.",
        jump: jumpTo(result.data.as_of_photo),
        isError: false,
      };
    }
    case "photo_detections": {
      const result = photoResult.safeParse(item.result);
      if (!result.success) break;
      return {
        title: "Positions in one photo",
        detail: result.data.photo
          ? `${plural(result.data.objects.length, "box", "boxes")} in the photo at ${formatMoment(result.data.photo.photo_at, true)}`
          : "No photo at or before that time.",
        jump: jumpTo(result.data.photo),
        isError: false,
      };
    }
    case "latest_snapshot": {
      const result = latestResult.safeParse(item.result);
      if (!result.success) break;
      return {
        title: "Latest photo",
        detail: `Taken at ${formatMoment(result.data.photo_at, true)}`,
        jump: jumpTo(result.data),
        isError: false,
      };
    }
    case "class_events": {
      const args = eventArguments.safeParse(item.arguments);
      const result = eventsResult.safeParse(item.result);
      if (!result.success) break;
      const scope = args.success
        ? [
            args.data.class_name,
            args.data.session_id && `session ${args.data.session_id}`,
          ]
            .filter(Boolean)
            .join(", ")
        : "";
      const latest = latestChange(result.data.events);
      const found = `${plural(result.data.events.length, "change")} found${result.data.truncated ? " (more not shown)" : ""}`;
      return {
        title: scope ? `Changes (${scope})` : "Changes",
        detail: latest
          ? `${found}; latest: ${latest.class_name} ${latest.change} ${formatInterval(latest.happened_after, latest.happened_by)}`
          : found,
        jump: latest
          ? jumpTo(
              {
                session_id: latest.session_id,
                photo_at: latest.happened_by,
              },
              latest.class_name,
            )
          : null,
        isError: false,
      };
    }
    case "list_sessions": {
      const result = sessionsResult.safeParse(item.result);
      if (!result.success) break;
      return {
        title: "Sessions",
        detail: plural(result.data.sessions.length, "session"),
        jump: null,
        isError: false,
      };
    }
  }
  return {
    title: `Lookup: ${item.tool}`,
    detail: null,
    jump: null,
    isError: false,
  };
}

/** A photo an answer's lookups rested on, for the "Based on these photos" row. */
export interface EvidencePhoto {
  session: string;
  /** The photo's exact capture time, as the lookup reported it. */
  at: string;
  /** The first lookup's title for this photo. */
  title: string;
  /** The class a change at this photo was about, when the lookup said. */
  className: string | null;
}

/** Enough to show at a glance; the full list stays in the lookup details. */
export const MAX_EVIDENCE_PHOTOS = 4;

/**
 * The distinct photos an answer's lookups were about, in the order the lookups
 * were made, at most `limit` of them; `more` counts the distinct photos left
 * out. Rejected lookups are skipped. Two lookups name the same photo when they
 * share the session and the instant (offsets may be written differently).
 */
export function evidencePhotos(
  evidence: readonly Evidence[],
  limit: number = MAX_EVIDENCE_PHOTOS,
): { photos: EvidencePhoto[]; more: number } {
  const seen = new Set<string>();
  const photos: EvidencePhoto[] = [];
  const add = (photo: EvidencePhoto) => {
    const key = `${photo.session}|${Date.parse(photo.at)}`;
    if (seen.has(key)) return;
    seen.add(key);
    photos.push(photo);
  };
  for (const item of evidence) {
    const view = describeEvidence(item);
    if (view.isError) continue;
    // A changes lookup can return many changes; each is its own photo, so the
    // row never shows only the newest one when the answer is about another.
    const changes =
      item.tool === "class_events" ? changePhotos(item.result) : [];
    if (changes.length > 0) changes.forEach(add);
    else if (view.jump) add({ ...view.jump, title: view.title });
  }
  return {
    photos: photos.slice(0, Math.max(0, limit)),
    more: Math.max(0, photos.length - Math.max(0, limit)),
  };
}

/** Every added/removed change in a changes lookup, newest first, at the photo
 * that confirmed it, titled with what happened ("cup taken away"). */
function changePhotos(result: unknown): EvidencePhoto[] {
  const parsed = eventsResult.safeParse(result);
  if (!parsed.success) return [];
  const photos: { photo: EvidencePhoto; time: number }[] = [];
  for (const event of parsed.data.events) {
    const change = toolChange.safeParse(event);
    if (!change.success || change.data.change === "present_at_first_photo")
      continue;
    const jump = jumpTo(
      {
        session_id: change.data.session_id,
        photo_at: change.data.happened_by,
      },
      change.data.class_name,
    );
    if (!jump) continue;
    const verb = change.data.change === "added" ? "put down" : "taken away";
    photos.push({
      photo: { ...jump, title: `${change.data.class_name} ${verb}` },
      time: Date.parse(change.data.happened_by),
    });
  }
  return photos.sort((a, b) => b.time - a.time).map((entry) => entry.photo);
}
