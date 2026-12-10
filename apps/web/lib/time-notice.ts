import { formatMoment } from "./format";
import type { Snapshot } from "./schemas";

/*
 * When the link asks for a time ("?at="), the page shows the last photo at or
 * before it. This says plainly when that photo is not at the time asked for,
 * so a fallback never passes for an exact match.
 */

export function timeNotice(
  at: string,
  snapshot: Snapshot | null,
): string | null {
  const asked = formatMoment(at);
  if (snapshot === null) {
    return `The time in the link (${asked}) could not be looked up, so the latest photo is shown.`;
  }
  const photo = snapshot.photo;
  if (photo === null) {
    return `No photo was taken at or before ${asked}, so nothing is known about it. The latest session is shown.`;
  }
  if (snapshot.status === "after_session_end") {
    const next = snapshot.confirmed.next_photo;
    return `${asked} is after this session's last photo, taken at ${formatMoment(photo.captured_at)}. Nothing was observed between that photo and ${next ? `the next one, at ${formatMoment(next.captured_at)}` : "now"}.`;
  }
  if (Date.parse(photo.captured_at) !== Date.parse(at)) {
    return `No photo was taken at ${asked}; this is the last photo before it, taken at ${formatMoment(photo.captured_at)}.`;
  }
  return null;
}
