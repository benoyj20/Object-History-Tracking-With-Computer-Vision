import { CounterExplorer } from "@/components/landing/counter-explorer";
import {
  getHealth,
  getSessionEvents,
  getSessions,
  getSnapshot,
} from "@/lib/history-api";
import {
  confirmPhoto,
  explorerData,
  liveExplorer,
  pickLatestSession,
  withDeadline,
  type LockOnResult,
} from "@/lib/landing-live";
import { historyApiUrl } from "@/lib/server-config";
import { getSessionBoxes } from "@/lib/session-boxes";

/*
 * Lock on, live: an async server component that reads the newest session from
 * the history service when the page is served (historyApiUrl() calls
 * connection(), so this never runs at build time), and hands the explorer its
 * photo, boxes and changes. The landing page renders it inside a Suspense
 * boundary, so the rest of the page streams at once and only this section
 * waits. Nothing is written anywhere; the photo itself loads through the
 * app's photo relay. Any failure shows the synthetic demo and says why.
 */

/**
 * How long the page waits for all of Lock on's requests together before it
 * shows the demo instead. They answer from memory in milliseconds; each one is
 * also bounded on its own (READ_TIMEOUT_MS in lib/service-client.ts).
 */
export const LOCK_ON_DEADLINE_MS = 5_000;

async function loadLatestSession(): Promise<LockOnResult> {
  const [health, sessions] = await Promise.all([getHealth(), getSessions()]);
  const picked = pickLatestSession(health, sessions);
  if (picked.kind === "fallback") return picked;
  const sessionId = picked.session.session_id;
  const [boxes, events] = await Promise.all([
    getSessionBoxes(await historyApiUrl(), sessionId, false),
    getSessionEvents(sessionId),
  ]);
  const built = liveExplorer(picked, boxes, events);
  if (built.kind !== "live" || built.data.source.kind !== "live") return built;
  return confirmPhoto(
    built,
    await getSnapshot({ photo: built.data.source.photoId }),
  );
}

export async function LatestSessionExplorer() {
  const result = await withDeadline(
    loadLatestSession(),
    LOCK_ON_DEADLINE_MS,
    (): LockOnResult => ({
      kind: "fallback",
      reason: `the history service did not answer within ${LOCK_ON_DEADLINE_MS / 1000} seconds`,
    }),
  );
  return <CounterExplorer data={explorerData(result)} />;
}

/**
 * Shown while the latest session loads: the section's heading and a print of
 * the same size, so nothing jumps when the explorer arrives.
 */
export function LatestSessionLoading() {
  return (
    <div className="grid grid-cols-1 gap-x-10 gap-y-10 lg:grid-cols-12 lg:gap-y-12">
      <div className="flex max-w-[60ch] min-w-0 flex-col gap-3 lg:col-span-12">
        <h2
          id="counter-heading"
          className="font-display text-[1.9rem] leading-[1.05] font-extrabold tracking-[-0.02em] text-ink sm:text-[2.4rem] lg:text-[2.1rem]"
        >
          Click anything on the counter.
        </h2>
        <p className="text-lg leading-snug text-graphite" role="status">
          Reading your latest session from the history service…
        </p>
      </div>
      <div className="grid grid-cols-1 items-start gap-8 lg:col-span-12 lg:grid-cols-[minmax(0,8fr)_minmax(0,4.6fr)] lg:gap-10">
        <div className="console-frame bg-sunken p-2 sm:p-2.5">
          <div className="aspect-[4/3] bg-sunken" />
        </div>
        <div className="console-frame min-h-64 bg-surface/80" />
      </div>
    </div>
  );
}
