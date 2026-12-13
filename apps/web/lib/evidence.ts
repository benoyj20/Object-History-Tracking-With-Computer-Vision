import { z } from "zod";
import {
  countOf,
  formatInterval,
  formatMoment,
  joinAnd,
  plural,
  regionLabel,
} from "./format";
import { isSessionId } from "./params";
import { isoWithOffset, type AnswerCheck, type Evidence } from "./schemas";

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
// The assistant's class_neighbours result: per other class, the photos in
// which its box was nearest the asked-about class's box.
const neighbourPhoto = z.object({
  session_id: z.string(),
  photo_at: isoWithOffset,
});
const neighboursResult = z.object({
  class_name: z.string(),
  photos_checked: z.number(),
  photos_with_class: z.number(),
  nearest_neighbours: z.array(
    z.object({
      class_name: z.string(),
      nearest_in_photos: z.number(),
      first_photo: neighbourPhoto,
      last_photo: neighbourPhoto,
    }),
  ),
});
// The assistant's class_durations result: how long things were gone or on
// the counter, each span with the changes that began and ended it.
const durationsResult = z.object({
  spans: z.array(
    z.object({
      session_id: z.string(),
      class_name: z.string(),
      kind: z.enum(["gone", "on_counter"]),
      started: z.unknown(),
      ended: z.unknown(),
      could_be_longest: z.boolean(),
      still_at_last_photo_at: isoWithOffset.optional(),
    }),
  ),
});
// The assistant's session_summary result.
const summaryResult = z.object({
  photo_count: z.number(),
  first_photo: neighbourPhoto,
  last_photo: neighbourPhoto,
  changes: z.number(),
  moves_recorded: z.boolean(),
  moves: z.number().nullable(),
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
// The assistant's class_moves result (objhist_assistant.tools): when no
// session asked about has its moves recorded, moves_recorded is false and
// nothing is listed; otherwise sessions_without_moves names those that do not.
const movesResult = z.object({
  moves_recorded: z.boolean(),
  moves: z.array(z.unknown()),
  truncated: z.boolean().default(false),
  moved_counts: z.record(z.string(), z.number()).default({}),
  sessions_without_moves: z.array(z.string()).default([]),
});
const toolMove = z.object({
  session_id: z.string(),
  class_name: z.string(),
  from_region: z.string(),
  to_region: z.string(),
  happened_after: isoWithOffset,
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

/** Every move a moves lookup listed that parses, newest first. */
function parsedMoves(moves: unknown[]) {
  return moves
    .map((move) => toolMove.safeParse(move))
    .flatMap((parsed) => (parsed.success ? [parsed.data] : []))
    .sort((a, b) => Date.parse(b.happened_by) - Date.parse(a.happened_by));
}

/** "glass, top left → bottom right, between 9:12 and 9:18 am" */
function describeMove(move: z.infer<typeof toolMove>): string {
  return `${move.class_name}, ${regionLabel(move.from_region)} → ${regionLabel(move.to_region)}, ${formatInterval(move.happened_after, move.happened_by)}`;
}

/** The class and session filters a lookup was made with, in words. */
function lookupScope(args: unknown): string {
  const parsed = eventArguments.safeParse(args);
  return parsed.success
    ? [
        parsed.data.class_name,
        parsed.data.session_id && `session ${parsed.data.session_id}`,
      ]
        .filter(Boolean)
        .join(", ")
    : "";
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
        title: "Where things were in one photo",
        detail: result.data.photo
          ? `${plural(result.data.objects.length, "box", "boxes")} in the photo at ${formatMoment(result.data.photo.photo_at, true)}`
          : "No photo at or before that time.",
        jump: jumpTo(result.data.photo),
        isError: false,
      };
    }
    case "class_neighbours": {
      const result = neighboursResult.safeParse(item.result);
      if (!result.success) break;
      const { class_name: subject, photos_with_class: seen } = result.data;
      const ranked = result.data.nearest_neighbours
        .slice(0, 3)
        .map((n) => `${n.class_name} in ${n.nearest_in_photos}`);
      return {
        title: `What was nearest the ${subject} (${plural(result.data.photos_checked, "photo")})`,
        detail:
          seen === 0
            ? `No ${subject} in these photos.`
            : ranked.length === 0
              ? `Nothing else in the ${plural(seen, "photo")} with the ${subject}.`
              : `Of ${plural(seen, "photo")} with the ${subject}, nearest: ${joinAnd(ranked)}.`,
        jump: null,
        isError: false,
      };
    }
    case "class_durations": {
      const result = durationsResult.safeParse(item.result);
      if (!result.success) break;
      const scope = lookupScope(item.arguments);
      const { spans } = result.data;
      const gone = spans.filter((span) => span.kind === "gone");
      const kept = spans.length - gone.length;
      const longest = [
        ...new Set(
          gone.filter((span) => span.could_be_longest).map((s) => s.class_name),
        ),
      ];
      const parts = [
        gone.length ? `Gone ${plural(gone.length, "time")}` : null,
        kept
          ? `${gone.length ? "on" : "On"} the counter ${plural(kept, "time")}`
          : null,
      ].filter(Boolean);
      return {
        title: scope
          ? `How long things lasted (${scope})`
          : "How long things lasted",
        detail:
          spans.length === 0
            ? "Nothing matched."
            : `${parts.join("; ")}.${longest.length ? ` Gone longest could be: ${joinAnd(longest)}.` : ""}`,
        jump: null,
        isError: false,
      };
    }
    case "session_summary": {
      const result = summaryResult.safeParse(item.result);
      if (!result.success) break;
      const { first_photo: first, last_photo: last } = result.data;
      const moves = result.data.moves_recorded
        ? plural(result.data.moves ?? 0, "move")
        : "moves not recorded";
      return {
        title: "Session summary",
        detail: `${plural(result.data.photo_count, "photo")} from ${formatMoment(first.photo_at, true)} to ${formatMoment(last.photo_at, true)}; ${plural(result.data.changes, "change")}; ${moves}.`,
        jump: jumpTo(last),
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
      const result = eventsResult.safeParse(item.result);
      if (!result.success) break;
      const scope = lookupScope(item.arguments);
      const latest = latestChange(result.data.events);
      const found = `${plural(result.data.events.length, "change")} found${result.data.truncated ? " (more not shown)" : ""}`;
      return {
        title: scope ? `Changes (${scope})` : "Changes",
        detail: latest
          ? `${found}; latest: ${latest.class_name} ${latest.change === "added" ? "put down" : "taken away"} ${formatInterval(latest.happened_after, latest.happened_by)}`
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
    case "class_moves": {
      const result = movesResult.safeParse(item.result);
      if (!result.success) break;
      const scope = lookupScope(item.arguments);
      const total = Object.values(result.data.moved_counts).reduce(
        (sum, n) => sum + n,
        0,
      );
      const [latest] = parsedMoves(result.data.moves);
      const listed = result.data.truncated
        ? `; oldest ${result.data.moves.length} listed${latest ? `, the newest of them: ${describeMove(latest)}` : ""}`
        : latest
          ? `; latest: ${describeMove(latest)}`
          : "";
      // Unrecorded moves are unknown, not none (ADR 0012).
      const unrecorded = result.data.sessions_without_moves.length;
      const found = !result.data.moves_recorded
        ? "Moves were not recorded here, so whether anything moved is unknown."
        : [
            total === 0
              ? "No move recorded."
              : `${plural(total, "move")} found${listed}.`,
            unrecorded > 0
              ? `Moves were not recorded for ${plural(unrecorded, "session")}, so whether anything moved in ${unrecorded === 1 ? "it" : "them"} is unknown.`
              : "",
          ]
            .filter(Boolean)
            .join(" ");
      return {
        title: scope ? `Moves (${scope})` : "Moves",
        detail: found,
        jump: latest
          ? jumpTo(
              { session_id: latest.session_id, photo_at: latest.happened_by },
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
  cited: Cited | null = null,
): { photos: EvidencePhoto[]; more: number } {
  const seen = new Map<string, number>();
  const cards: {
    photo: EvidencePhoto;
    titles: string[];
    classes: Set<string | null>;
  }[] = [];
  for (const photo of lookupPhotos(evidence, cited)) {
    const key = `${photo.session}|${Date.parse(photo.at)}`;
    const at = seen.get(key);
    if (at === undefined) {
      seen.set(key, cards.length);
      cards.push({
        photo,
        titles: [photo.title],
        classes: new Set([photo.className]),
      });
    } else {
      if (!cards[at].titles.includes(photo.title))
        cards[at].titles.push(photo.title);
      cards[at].classes.add(photo.className);
    }
  }
  // One card per photo, naming everything the lookups found there, not only
  // the first ("glass and spoon moved").
  // A card about several classes opens its photo without singling one out.
  const photos = cards.map(({ photo, titles, classes }) => ({
    ...photo,
    title: mergeTitles(titles),
    className: classes.size === 1 ? photo.className : null,
  }));
  return {
    photos: photos.slice(0, Math.max(0, limit)),
    more: Math.max(0, photos.length - Math.max(0, limit)),
  };
}

/** What a photo's titles end in when they name a class and what it did. */
const TITLE_VERBS = [" moved", " put down", " taken away"] as const;

/**
 * Several titles for one photo as one: those that share a verb are joined
 * ("glass and spoon moved"), the groups in the order first named and set
 * apart by semicolons; any other title is kept as it is.
 */
function mergeTitles(titles: readonly string[]): string {
  const groups = new Map<string, string[]>();
  for (const title of titles) {
    const verb = TITLE_VERBS.find((v) => title.endsWith(v));
    const key = verb ?? title;
    const subject = verb ? title.slice(0, -verb.length) : null;
    const group = groups.get(key) ?? [];
    if (subject !== null) group.push(subject);
    groups.set(key, group);
  }
  return [...groups]
    .map(([key, subjects]) =>
      subjects.length === 0 ? key : `${joinAnd(subjects)}${key}`,
    )
    .join("; ");
}

/**
 * For each class the lookups found a change or move of, the first photo
 * showing one, so a word in the answer naming the class can point at it.
 * Read before photos are de-duplicated: a photo where a glass and a spoon both
 * arrived is listed once, as whichever came first, but serves both classes.
 */
export function classPhotos(
  evidence: readonly Evidence[],
  cited: Cited | null = null,
): Map<string, EvidencePhoto> {
  const pointers = new Map<string, EvidencePhoto>();
  for (const photo of lookupPhotos(evidence, cited)) {
    if (photo.className && !pointers.has(photo.className))
      pointers.set(photo.className, photo);
  }
  return pointers;
}

/** What an answer's matched statements rest on. */
export interface Cited {
  /** Capture instants (ms since the epoch) of the photos they name. */
  instants: Set<number>;
  /** Classes they count or describe a change of. */
  classes: Set<string>;
}

/** A per-class count in a lookup ("result.counts.cup"); its last key is the class. */
const COUNT_FIELD =
  /\.(?:counts|confirmed_counts|detected_in_this_photo|moved_counts|added_counts|removed_counts)\.([^.[\]]+)$/;

/**
 * The photos and classes an answer's matched statements rest on, read from
 * where the answer check found each one: an interval gives both of its photos,
 * a time its own, and a count the photo it was counted in. Null when the check
 * matched nothing, so there is nothing to narrow the lookups' photos to.
 */
export function citedEvidence(
  evidence: readonly Evidence[],
  check: AnswerCheck,
): Cited | null {
  const instants = new Set<number>();
  const classes = new Set<string>();
  let matched = false;
  for (const claim of check.claims) {
    if (claim.status !== "supported" || claim.evidence_index === null) continue;
    const item = evidence[claim.evidence_index];
    if (!item || claim.field === null) continue;
    const chain = walkPath(
      { result: item.result, arguments: item.arguments },
      claim.field,
    );
    if (chain === null) continue;
    matched = true;
    const counted = COUNT_FIELD.exec(claim.field)?.[1];
    if (counted) classes.add(counted.toLowerCase());
    for (const node of chain) {
      if (isRecord(node) && typeof node.class_name === "string")
        classes.add(node.class_name.toLowerCase());
    }
    const value = chain[chain.length - 1];
    const time = instantOf(value);
    if (time !== null) {
      instants.add(time);
    } else if (claim.kind === "interval" && isRecord(value)) {
      for (const end of intervalEnds(value)) instants.add(end);
    } else {
      // A count: the photo of the nearest enclosing change, photo or lookup.
      const anchor = chain
        .slice(0, -1)
        .reverse()
        .map(anchorOf)
        .find((found) => found !== null);
      if (anchor != null) instants.add(anchor);
    }
  }
  return matched ? { instants, classes } : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function instantOf(value: unknown): number | null {
  return isoWithOffset.safeParse(value).success
    ? Date.parse(value as string)
    : null;
}

/** The values along a check field such as `result.events[1].count_after`,
 * from the root down; null when the path is not in the lookup. */
function walkPath(root: unknown, path: string): unknown[] | null {
  const chain: unknown[] = [root];
  let node: unknown = root;
  for (const [, key, index] of path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) {
    if (index !== undefined) {
      if (!Array.isArray(node)) return null;
      node = node[Number(index)];
    } else {
      if (!isRecord(node) || !(key in node)) return null;
      node = node[key];
    }
    chain.push(node);
  }
  return chain;
}

/** Both photos of an interval the check matched: a change's or a session's,
 * a lookup's photo and the next one, or the first and last photo in which a
 * class's box was nearest. */
function intervalEnds(node: Record<string, unknown>): number[] {
  const nested = (key: string) =>
    isRecord(node[key])
      ? (node[key] as Record<string, unknown>).photo_at
      : null;
  return [
    node.happened_after,
    node.happened_by,
    node.first_photo_at,
    node.last_photo_at,
    nested("as_of_photo"),
    nested("photo"),
    node.next_photo_at,
    nested("first_photo"),
    nested("last_photo"),
  ]
    .map(instantOf)
    .filter((time): time is number => time !== null);
}

/** The photo a count inside `node` was read from, if `node` names one. */
function anchorOf(node: unknown): number | null {
  if (!isRecord(node)) return null;
  const nested = (key: string) =>
    isRecord(node[key])
      ? (node[key] as Record<string, unknown>).photo_at
      : null;
  for (const value of [
    node.happened_by,
    node.photo_at,
    nested("as_of_photo"),
    nested("photo"),
  ]) {
    const time = instantOf(value);
    if (time !== null) return time;
  }
  return null;
}

/**
 * Every photo the lookups were about, in lookup order, repeats included.
 * Rejected lookups are skipped. With `cited`, only the photos the answer rests
 * on, including those a lookup names without being about them: a change in
 * progress of a class the answer is about, and the next photo.
 */
function lookupPhotos(
  evidence: readonly Evidence[],
  cited: Cited | null = null,
): EvidencePhoto[] {
  if (cited === null) return allLookupPhotos(evidence);
  const isCited = (photo: EvidencePhoto) =>
    cited.instants.has(Date.parse(photo.at));
  const photos = [
    ...allLookupPhotos(evidence),
    ...linkedChangePhotos(evidence, cited.classes),
    ...neighbourPhotos(evidence),
    ...durationPhotos(evidence, cited.classes),
  ].filter(isCited);
  const shown = new Set(photos.map((photo) => Date.parse(photo.at)));
  for (const photo of nextPhotos(evidence).filter(isCited)) {
    if (shown.has(Date.parse(photo.at))) continue;
    shown.add(Date.parse(photo.at));
    photos.push(photo);
  }
  return photos;
}

const inProgress = z.object({ changes_in_progress: z.array(z.unknown()) });
const nextPhoto = z.object({
  as_of_photo: z.object({ session_id: z.string() }),
  next_photo_at: isoWithOffset,
});

/** The changes a counts lookup found under way at its time, for `classes`,
 * at the photo that confirmed each ("cup put down"). */
function linkedChangePhotos(
  evidence: readonly Evidence[],
  classes: ReadonlySet<string>,
): EvidencePhoto[] {
  return evidence.flatMap((item) => {
    const parsed = inProgress.safeParse(item.result);
    if (item.is_error || !parsed.success) return [];
    return parsed.data.changes_in_progress.flatMap((entry) => {
      const change = toolChange.safeParse(entry);
      if (
        !change.success ||
        change.data.change === "present_at_first_photo" ||
        !classes.has(change.data.class_name.toLowerCase())
      )
        return [];
      const jump = jumpTo(
        {
          session_id: change.data.session_id,
          photo_at: change.data.happened_by,
        },
        change.data.class_name,
      );
      const verb = change.data.change === "added" ? "put down" : "taken away";
      return jump
        ? [{ ...jump, title: `${change.data.class_name} ${verb}` }]
        : [];
    });
  });
}

/** The first and last photo in which each class was nearest, from a
 * neighbours lookup ("plate nearest the knife"). */
function neighbourPhotos(evidence: readonly Evidence[]): EvidencePhoto[] {
  return evidence.flatMap((item) => {
    const parsed = neighboursResult.safeParse(item.result);
    if (item.is_error || item.tool !== "class_neighbours" || !parsed.success)
      return [];
    const subject = parsed.data.class_name;
    return parsed.data.nearest_neighbours.flatMap((n) =>
      [n.first_photo, n.last_photo].flatMap((photo) => {
        const jump = jumpTo(photo, subject);
        return jump
          ? [
              {
                ...jump,
                title: `${n.class_name} nearest the ${subject}`,
              },
            ]
          : [];
      }),
    );
  });
}

/** The photos that began and ended each span of a durations lookup, titled
 * with the change ("cup taken away"), and the last photo of unended ones;
 * only of `classes` when the answer names any, since other things may have
 * changed between the same photos. */
function durationPhotos(
  evidence: readonly Evidence[],
  classes: ReadonlySet<string>,
): EvidencePhoto[] {
  return evidence.flatMap((item) => {
    const parsed = durationsResult.safeParse(item.result);
    if (item.is_error || item.tool !== "class_durations" || !parsed.success)
      return [];
    return parsed.data.spans.flatMap((span) => {
      if (classes.size > 0 && !classes.has(span.class_name.toLowerCase()))
        return [];
      const ends = [span.started, span.ended].flatMap((entry) => {
        const change = toolChange.safeParse(entry);
        if (!change.success) return [];
        const jump = jumpTo(
          {
            session_id: change.data.session_id,
            photo_at: change.data.happened_by,
          },
          change.data.class_name,
        );
        const title =
          change.data.change === "present_at_first_photo"
            ? `${change.data.class_name} already there`
            : `${change.data.class_name} ${change.data.change === "added" ? "put down" : "taken away"}`;
        return jump ? [{ ...jump, title }] : [];
      });
      const last = span.still_at_last_photo_at
        ? jumpTo(
            {
              session_id: span.session_id,
              photo_at: span.still_at_last_photo_at,
            },
            span.class_name,
          )
        : null;
      return last ? [...ends, { ...last, title: "Last photo" }] : ends;
    });
  });
}

/** A session summary's first and last photo. */
function summaryPhotos(evidence: readonly Evidence[]): EvidencePhoto[] {
  return evidence.flatMap((item) => {
    const parsed = summaryResult.safeParse(item.result);
    if (item.is_error || item.tool !== "session_summary" || !parsed.success)
      return [];
    return (
      [
        [parsed.data.first_photo, "First photo"],
        [parsed.data.last_photo, "Last photo"],
      ] as const
    ).flatMap(([photo, title]) => {
      const jump = jumpTo(photo);
      return jump ? [{ ...jump, title }] : [];
    });
  });
}

/** The photo after each counts lookup's photo, in the same session. */
function nextPhotos(evidence: readonly Evidence[]): EvidencePhoto[] {
  return evidence.flatMap((item) => {
    const parsed = nextPhoto.safeParse(item.result);
    if (item.is_error || !parsed.success) return [];
    const jump = jumpTo({
      session_id: parsed.data.as_of_photo.session_id,
      photo_at: parsed.data.next_photo_at,
    });
    return jump ? [{ ...jump, title: "Next photo" }] : [];
  });
}

function allLookupPhotos(evidence: readonly Evidence[]): EvidencePhoto[] {
  return evidence.flatMap((item) => {
    const view = describeEvidence(item);
    if (view.isError) return [];
    // A changes or moves lookup can return many; each is its own photo, so
    // the row never shows only the newest one when the answer is about another.
    // A session summary is about its first and last photo.
    const listed =
      item.tool === "class_events"
        ? changePhotos(item.result)
        : item.tool === "class_moves"
          ? movePhotos(item.result)
          : item.tool === "session_summary"
            ? summaryPhotos([item])
            : [];
    if (listed.length > 0) return listed;
    return view.jump ? [{ ...view.jump, title: view.title }] : [];
  });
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

/** Every move in a moves lookup, newest first, at the photo where it was
 * first seen at its new spot, titled "glass moved". */
function movePhotos(result: unknown): EvidencePhoto[] {
  const parsed = movesResult.safeParse(result);
  if (!parsed.success) return [];
  return parsedMoves(parsed.data.moves).flatMap((move) => {
    const jump = jumpTo(
      { session_id: move.session_id, photo_at: move.happened_by },
      move.class_name,
    );
    return jump ? [{ ...jump, title: `${move.class_name} moved` }] : [];
  });
}
