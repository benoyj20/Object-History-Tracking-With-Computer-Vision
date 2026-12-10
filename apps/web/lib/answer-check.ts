import { plural } from "./format";
import type { AnswerCheck } from "./schemas";

/*
 * One line under an answer saying whether its times and counts were found in
 * the history lookups. The service's check only annotates: the answer is shown
 * as written either way. Quoted claims are model output, rendered as text.
 */

export interface AnswerCheckView {
  /** Drawn as a check or an attention mark beside the text, never instead of it. */
  verified: boolean;
  text: string;
}

/** Null when the answer states no time or count the check could read. */
export function describeAnswerCheck(
  check: AnswerCheck,
): AnswerCheckView | null {
  const unmatched = check.claims.filter(
    (claim) => claim.status === "unsupported",
  );
  if (check.status === "no_claims" && unmatched.length === 0) return null;
  if (unmatched.length === 0) {
    return {
      verified: true,
      text: "Every time and count matches the history",
    };
  }
  const quoted = unmatched.map((claim) => `“${claim.text}”`).join(", ");
  return {
    verified: false,
    text: `${plural(unmatched.length, "statement")} could not be matched to the history: ${quoted}`,
  };
}
