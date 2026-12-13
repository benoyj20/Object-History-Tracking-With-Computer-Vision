import { z } from "zod";
import { capitalise } from "./format";
import { photoRefSchema, type CountChange } from "./schemas";

/*
 * How likely each recorded change is to be real, from the history service's
 * `GET /sessions/{id}/change-confidence` (ADR 0009). The numbers are a model's
 * estimates, not measurements, and the wording always says so. The schema
 * mirrors packages/service/src/objhist_service/routes_confidence.py; the
 * recorded fixture `change-confidence.json` is parsed by tests/schemas.test.ts.
 * Plain module (no `server-only`) so the change log and the tests can import
 * it; the server fetch is in lib/change-confidence-api.ts.
 */

const probability = z.number().min(0).max(1);
const rateSource = z.enum(["session", "default"]);

export const changeConfidenceEntrySchema = z.strictObject({
  session_id: z.string(),
  class_name: z.string(),
  change: z.enum(["added", "removed"]),
  count_before: z.number().int().nonnegative(),
  count_after: z.number().int().nonnegative(),
  happened_after: photoRefSchema,
  happened_by: photoRefSchema,
  probability_real: probability,
  gaps: z.array(
    z.strictObject({
      after: photoRefSchema,
      by: photoRefSchema,
      probability,
    }),
  ),
});
export type ChangeConfidenceEntry = z.infer<typeof changeConfidenceEntrySchema>;

export const changeConfidenceSchema = z.strictObject({
  session_id: z.string(),
  model: z.strictObject({
    version: z.string(),
    gap_prior: z.enum(["time", "motion"]),
    change_rate_per_hour: z.number().nonnegative(),
    miss_persistence: probability,
    double_persistence: probability,
    change_confirmation_frames: z.number().int().positive(),
  }),
  rates: z.strictObject({
    miss_rate: probability,
    double_rate: probability,
    miss_rate_source: rateSource,
    double_rate_source: rateSource,
    single_photo_misses: z.number().int().nonnegative(),
    miss_opportunities: z.number().int().nonnegative(),
    single_photo_doubles: z.number().int().nonnegative(),
    double_opportunities: z.number().int().nonnegative(),
  }),
  changes: z.array(changeConfidenceEntrySchema),
});
export type ChangeConfidence = z.infer<typeof changeConfidenceSchema>;

/**
 * Below this estimate a change is more likely a detector error than real, and
 * the change log labels it so.
 */
export const LIKELY_DETECTOR_ERROR_BELOW = 0.5;

type ChangeIdentity = Pick<
  CountChange,
  "class_name" | "change" | "happened_after" | "happened_by"
>;

/** Matches a change from `/events` to its estimate. */
export function confidenceKey(change: ChangeIdentity): string {
  return [
    change.class_name,
    change.change,
    change.happened_after?.photo_id ?? "",
    change.happened_by.photo_id,
  ].join("|");
}

export function confidenceByChange(
  entries: ChangeConfidenceEntry[],
): Map<string, ChangeConfidenceEntry> {
  return new Map(entries.map((entry) => [confidenceKey(entry), entry]));
}

/** Above this an estimate reads "over 99%". */
const OVER_99_ABOVE = 0.99;

/** "about 97%", never 0% or 100%: the model is never certain. */
export function percentText(value: number): string {
  if (value > OVER_99_ABOVE) return "over 99%";
  if (value < 0.01) return "under 1%";
  return `about ${Math.round(value * 100)}%`;
}

/**
 * An estimate that reads "about 99%" or "over 99%". The change log says that
 * once for the list ("99% or more") rather than on every such entry, and words
 * only the others, which then read 98% or less and so stand apart from it.
 */
export function isNearCertain(entry: ChangeConfidenceEntry): boolean {
  return Math.round(entry.probability_real * 100) >= 99;
}

export function isLikelyDetectorError(entry: ChangeConfidenceEntry): boolean {
  return entry.probability_real < LIKELY_DETECTOR_ERROR_BELOW;
}

/**
 * The change log's confidence bar: the estimate as a share of the bar, kept
 * within 1-99% (like `percentText`, never drawn as certain), and whether it is
 * below the detector-error line. Null when there is no estimate, so no bar.
 */
export function confidenceLevel(
  entry: ChangeConfidenceEntry | null,
): { share: number; low: boolean } | null {
  if (entry === null) return null;
  const share = Math.min(0.99, Math.max(0.01, entry.probability_real));
  return {
    share: Math.round(share * 100) / 100,
    low: isLikelyDetectorError(entry),
  };
}

/**
 * The visible label for a change that is more likely a detector error. A
 * removal is the detector missing an item; an addition can also be an item
 * missed before, or one counted twice.
 */
export function detectorErrorLabel(entry: ChangeConfidenceEntry): string {
  return entry.change === "removed"
    ? "Possibly a missed detection"
    : "Possibly a missed or doubled detection";
}

/**
 * One short phrase for the change log, worded as an estimate, the same way
 * at every level so entries compare at a glance. A likely detector error
 * also gets `detectorErrorLabel`, shown beside this.
 */
export function confidencePhrase(entry: ChangeConfidenceEntry): string {
  const percent = capitalise(percentText(entry.probability_real));
  return `${percent} likely it really happened (estimate)`;
}

/**
 * The changes with the lowest estimate first, for "Least sure first"; equal
 * estimates keep their order (by time), and a change with no estimate goes
 * last, since nothing is known about it.
 */
export function leastSureFirst<T>(
  items: readonly T[],
  estimateOf: (item: T) => ChangeConfidenceEntry | undefined,
): T[] {
  const rank = (item: T) => estimateOf(item)?.probability_real ?? Infinity;
  return items
    .map((item, order) => ({ item, order, p: rank(item) }))
    .sort((a, b) => a.p - b.p || a.order - b.order)
    .map(({ item }) => item);
}
