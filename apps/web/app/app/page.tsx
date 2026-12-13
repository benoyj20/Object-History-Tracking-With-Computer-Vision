import type { Metadata } from "next";
import Link from "next/link";
import { AskColumn } from "@/components/ask-column";
import { CounterWorkbench } from "@/components/counter-workbench";
import { EmptyCounter } from "@/components/empty-counter";
import { NoticePanel } from "@/components/notice-panel";
import { SessionBar } from "@/components/session-bar";
import { SkipLink } from "@/components/skip-link";
import { HistoryDownload } from "@/components/history-download";
import { VideoUpload } from "@/components/video-upload";
import { SiteFooter, SiteHeader } from "@/components/site-header";
import { getSessionChangeConfidence } from "@/lib/change-confidence-api";
import {
  formatClock,
  formatDay,
  formatInterval,
  formatOffset,
  parseLocal,
  plural,
} from "@/lib/format";
import {
  getHealth,
  getSessionDetectedCounts,
  getSessionEvents,
  getSessionMoveHistory,
  getSessionPhotos,
  getSessions,
  getSnapshot,
} from "@/lib/history-api";
import { askSuggestions } from "@/lib/ask-state";
import { readSelection, selectionHref } from "@/lib/params";
import type { Health } from "@/lib/schemas";
import type { ServiceResult } from "@/lib/service-client";
import { timeNotice } from "@/lib/time-notice";
import { cn } from "@/lib/utils";

/*
 * Routing and orchestration only: read the URL, ask the history service, and
 * hand validated data to the components. Every failure becomes a page state
 * that says what happened and what to do.
 */

export const metadata: Metadata = {
  title: "Counter console",
};

function failureText<T>(
  result: Exclude<ServiceResult<T>, { kind: "ok" }>,
): string {
  switch (result.kind) {
    case "problem":
      return result.problem.detail;
    case "unreachable":
    case "invalid":
      return result.message;
  }
}

function Shell({
  health,
  fitScreen = false,
  children,
}: {
  health: Health | null;
  /**
   * The console: from lg the header and main fill exactly one screen (at
   * least 50rem), so the photo and the side panel are all there is to see;
   * the footer is below it. Below 50rem (a 1280x720 laptop) the stage's
   * toolbar, smallest photo, caption and slider would not fit and the
   * caption ran under the slider, so such screens scroll a little instead.
   * Notices and empty states use the ordinary page.
   */
  fitScreen?: boolean;
  children: React.ReactNode;
}) {
  return (
    // The app sits on the same console backdrop as the landing page.
    <div className="console-grid flex min-h-dvh flex-col">
      <div
        className={cn(
          "flex flex-1 flex-col",
          fitScreen && "console-fit lg:h-[max(100dvh,50rem)] lg:flex-none",
        )}
      >
        <SkipLink href="#main" focus="#main">
          Skip to content
        </SkipLink>
        {fitScreen ? (
          // The tabs come after the photo, its controls and the slider
          // (24 Tab presses at 1440 px): this focuses the open tab.
          <SkipLink
            href="#console-panel"
            focus='#console-panel [role="tab"][aria-selected="true"]'
          >
            Skip to the console tabs
          </SkipLink>
        ) : null}
        <SiteHeader health={health} />
        <main
          id="main"
          // Focused by the skip link; not in the Tab order.
          tabIndex={-1}
          className={cn(
            "mx-auto flex w-full max-w-[90rem] flex-1 flex-col px-4 outline-none sm:px-6 lg:px-10",
            fitScreen
              ? "gap-4 pt-4 pb-8 lg:min-h-0 lg:gap-3 lg:pb-4"
              : "gap-8 pt-8 pb-12 lg:pt-10",
          )}
        >
          {children}
        </main>
      </div>
      <SiteFooter health={health} />
    </div>
  );
}

/** "Dec 1, 9:00 am": the session's first photo, as its title. */
/** "Oct 18, 10:55 am (UTC−4)": sessions span more than one zone. */
function sessionTitle(iso: string): string {
  return `${formatDay(iso)}, ${formatClock(iso)} (${formatOffset(parseLocal(iso).offset)})`;
}

export default async function AppPage(props: PageProps<"/app">) {
  const selection = readSelection(await props.searchParams);
  const health = await getHealth();

  if (health.kind !== "ok") {
    return (
      <Shell health={null}>
        <NoticePanel
          title={
            health.kind === "unreachable"
              ? "No answer from the history service"
              : "The history service gave an unexpected reply"
          }
          tone="problem"
        >
          <p>{failureText(health)}</p>
          <p>
            Start it from the repository root with <code>make service</code> (or{" "}
            <code>
              uv run uvicorn --factory objhist_service.main:create_app --host
              127.0.0.1 --port 8000
            </code>
            ), then choose Try again.
          </p>
          <Link
            href={selectionHref(selection)}
            className="inline-flex min-h-11 items-center rounded-[3px] bg-ink px-5 font-medium text-stone"
          >
            Try again
          </Link>
        </NoticePanel>
      </Shell>
    );
  }

  const status = health.data;
  if (!status.history.available) {
    return (
      <Shell health={status}>
        <NoticePanel title="No history to show yet" tone="problem">
          <p>{status.history.detail}</p>
          <p>
            Build one with <code>python -m objhist_detection.detect</code>, then{" "}
            <code>python -m objhist_tracking.import_detections</code> and{" "}
            <code>python -m objhist_tracking.count_session</code>, and restart
            the service. To try the page without real photos,{" "}
            <code>uv run python -m objhist_service.demo &lt;folder&gt;</code>{" "}
            makes a synthetic history.
          </p>
        </NoticePanel>
        <EmptyCounter />
      </Shell>
    );
  }

  const sessions = await getSessions();
  if (sessions.kind !== "ok") {
    return (
      <Shell health={status}>
        <NoticePanel title="The sessions could not be loaded" tone="problem">
          <p>{failureText(sessions)}</p>
        </NoticePanel>
      </Shell>
    );
  }
  const sessionList = sessions.data.sessions;
  if (sessionList.length === 0) {
    return (
      <Shell health={status}>
        <NoticePanel title="The history has no sessions">
          <p>
            Add a video below, or import and count a photo session and restart
            the service.
          </p>
        </NoticePanel>
        <VideoUpload defaultOpen />
        <EmptyCounter />
      </Shell>
    );
  }

  // Which session and photo to show: an explicit photo, a time, a session, or the latest.
  let sessionId =
    (selection.session &&
      sessionList.some((s) => s.session_id === selection.session) &&
      selection.session) ||
    (selection.photo && selection.photo.split("/")[0]) ||
    null;
  let snapshotResult = null;
  let notice: string | null = null;
  if (selection.at) {
    snapshotResult = await getSnapshot({ at: selection.at });
    notice = timeNotice(
      selection.at,
      snapshotResult.kind === "ok" ? snapshotResult.data : null,
    );
    if (snapshotResult.kind === "ok" && snapshotResult.data.photo) {
      sessionId = snapshotResult.data.photo.session_id;
    }
  }
  if (!sessionId || !sessionList.some((s) => s.session_id === sessionId)) {
    sessionId = sessionList[sessionList.length - 1].session_id;
  }
  // The session the link named, when another is shown: said on the page, and
  // the address gives way to the one shown (lib/params.ts addressWithView).
  const namedSession =
    selection.session ?? selection.photo?.split("/")[0] ?? null;
  const replacedSession =
    namedSession !== null && namedSession !== sessionId ? namedSession : null;
  if (
    notice === null &&
    namedSession !== null &&
    !sessionList.some((s) => s.session_id === namedSession)
  ) {
    notice = `The link names a session the history does not have (${namedSession}), so the latest session is shown.`;
  }
  const [photos, events, detected, confidence, moves] = await Promise.all([
    getSessionPhotos(sessionId),
    getSessionEvents(sessionId),
    getSessionDetectedCounts(sessionId),
    getSessionChangeConfidence(sessionId),
    getSessionMoveHistory(sessionId),
  ]);
  if (photos.kind !== "ok" || events.kind !== "ok") {
    return (
      <Shell health={status}>
        <NoticePanel title="This session could not be loaded" tone="problem">
          <p>
            {photos.kind !== "ok"
              ? failureText(photos)
              : events.kind !== "ok"
                ? failureText(events)
                : null}
          </p>
        </NoticePanel>
      </Shell>
    );
  }
  const sessionPhotos = photos.data.photos;
  const wanted =
    selection.photo && sessionPhotos.some((p) => p.photo_id === selection.photo)
      ? selection.photo
      : null;
  if (notice === null && selection.photo && !wanted && !selection.at) {
    notice =
      "The photo in the link is not in this session, so its last photo is shown.";
  }
  if (
    !snapshotResult ||
    snapshotResult.kind !== "ok" ||
    snapshotResult.data.photo?.session_id !== sessionId
  ) {
    snapshotResult = await getSnapshot({
      photo: wanted ?? sessionPhotos[sessionPhotos.length - 1].photo_id,
    });
  }
  if (snapshotResult.kind !== "ok") {
    return (
      <Shell health={status}>
        <NoticePanel title="This photo could not be loaded" tone="problem">
          <p>{failureText(snapshotResult)}</p>
        </NoticePanel>
      </Shell>
    );
  }

  const current =
    sessionList.find((s) => s.session_id === sessionId) ?? sessionList[0];
  const latestChange = events.data.events
    .filter((e) => e.change !== "present_at_first_photo")
    .at(-1);

  const moveCount =
    moves.kind === "ok" && moves.data.status === "recorded"
      ? ` · ${plural(moves.data.moves.length, "move")}`
      : "";
  // A session where things only moved must not read as "0 changes".
  const changeText =
    current.change_count === 0
      ? "nothing put down or taken away after the first photo"
      : plural(current.change_count, "change");
  const summary = `${plural(current.photo_count, "photo")} · ${changeText}${moveCount}${
    latestChange
      ? ` · latest: ${latestChange.class_name} ${latestChange.change === "added" ? "put down" : "taken away"}, ${formatInterval(latestChange.happened_after?.captured_at ?? null, latestChange.happened_by.captured_at)}`
      : ""
  }`;

  return (
    <Shell health={status} fitScreen>
      <SessionBar
        sessions={sessionList.map((session) => ({
          id: session.session_id,
          title: sessionTitle(session.first_photo.captured_at),
          // The zone with the day, so the menu's groups say it once each.
          day: `${formatDay(session.first_photo.captured_at)} (${formatOffset(parseLocal(session.first_photo.captured_at).offset)})`,
          time: formatClock(session.first_photo.captured_at),
          name: session.name,
          photos: plural(session.photo_count, "photo"),
          changes: plural(session.change_count, "change"),
          moves:
            session.move_count === null
              ? null
              : plural(session.move_count, "move"),
        }))}
        currentId={current.session_id}
        summary={summary}
        notCounted={sessions.data.sessions_without_run}
        actions={
          <div className="flex flex-wrap justify-end gap-2">
            <HistoryDownload
              sessionId={sessionId}
              photos={sessionPhotos}
              changes={events.data.events}
              changesTruncated={events.data.truncated}
              moves={moves.kind === "ok" ? moves.data : null}
            />
            <VideoUpload variant="dialog" />
          </div>
        }
      />

      {notice ? (
        <p
          role="status"
          className="rounded-[3px] border border-rule-strong bg-surface px-4 py-3 text-sm break-words text-ink"
        >
          {notice}
        </p>
      ) : null}
      {events.data.truncated ? (
        <p
          role="status"
          className="rounded-[3px] border border-rule-strong bg-surface px-4 py-3 text-sm text-ink"
        >
          This session has more changes than one request returns; only the first{" "}
          {events.data.events.length} are listed, so the list stops there.
        </p>
      ) : null}

      <div className="min-w-0 lg:min-h-0 lg:flex-1">
        <CounterWorkbench
          sessionId={sessionId}
          photos={sessionPhotos}
          changes={events.data.events}
          // Optional: without it the strip still shows the confirmed counts.
          detected={detected.kind === "ok" ? detected.data.photos : null}
          initialSnapshot={snapshotResult.data}
          // From an assistant answer: the class to point at in this photo.
          focusClass={selection.focus}
          initialTab={selection.tab}
          initialMoveClass={selection.moveClass}
          initialCompare={selection.compare}
          initialStage={selection.stage}
          replacedSession={replacedSession}
          // Optional: without it the change log shows no estimates.
          confidence={confidence.kind === "ok" ? confidence.data.changes : null}
          // Optional: without it the Moves tab says the moves could not be loaded.
          moves={moves.kind === "ok" ? moves.data : null}
          // Rendered here, outside the workbench's key, so the conversation
          // survives moving between photos; it is about this session alone.
          aside={
            <AskColumn
              sessionId={sessionId}
              suggestions={askSuggestions(
                events.data.events,
                moves.kind === "ok" && moves.data.status === "recorded"
                  ? moves.data.moves.length
                  : 0,
              )}
              configured={status.assistant.configured}
              unconfiguredDetail={status.assistant.detail ?? null}
            />
          }
        />
      </div>
    </Shell>
  );
}
