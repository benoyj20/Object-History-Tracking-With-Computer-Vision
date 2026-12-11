import "server-only";
import { getSessionMoves, type SessionMoves } from "./moves";
import type { ThumbnailSize } from "./params";
import { historyApiUrl } from "./server-config";
import {
  ASK_TIMEOUT_MS,
  fetchFromService,
  query,
  type ServiceResult,
} from "./service-client";
import {
  askResponseSchema,
  eventsSchema,
  healthSchema,
  sessionDetectedCountsSchema,
  sessionListSchema,
  sessionPhotosSchema,
  sessionSchema,
  snapshotSchema,
  videoJobSchema,
  type AskRequest,
  type AskResponse,
  type Events,
  type Health,
  type SessionDetectedCounts,
  type SessionList,
  type Session,
  type SessionPhotos,
  type Snapshot,
  type VideoJob,
} from "./schemas";

/** Server-side calls to the history service; the browser never sees its address. */

export async function getHealth(): Promise<ServiceResult<Health>> {
  return fetchFromService(await historyApiUrl(), "/health", healthSchema);
}

export async function getSessions(): Promise<ServiceResult<SessionList>> {
  return fetchFromService(
    await historyApiUrl(),
    "/sessions",
    sessionListSchema,
  );
}

/** Names a session, or clears its name with null; answers with the updated session. */
export async function putSessionName(
  session: string,
  name: string | null,
  signal: AbortSignal,
): Promise<ServiceResult<Session>> {
  return fetchFromService(
    await historyApiUrl(),
    `/sessions/${encodeURIComponent(session)}/name`,
    sessionSchema,
    {
      method: "PUT",
      body: JSON.stringify({ name: name ?? "" }),
      headers: { "content-type": "application/json" },
      signal,
    },
  );
}

export async function getSessionPhotos(
  session: string,
): Promise<ServiceResult<SessionPhotos>> {
  return fetchFromService(
    await historyApiUrl(),
    `/sessions/${encodeURIComponent(session)}/photos`,
    sessionPhotosSchema,
  );
}

export async function getSessionDetectedCounts(
  session: string,
): Promise<ServiceResult<SessionDetectedCounts>> {
  return fetchFromService(
    await historyApiUrl(),
    `/sessions/${encodeURIComponent(session)}/detected-counts`,
    sessionDetectedCountsSchema,
  );
}

/** The session's recorded moves, or `not_recorded` (lib/moves.ts). */
export async function getSessionMoveHistory(
  session: string,
): Promise<ServiceResult<SessionMoves>> {
  return getSessionMoves(await historyApiUrl(), session);
}

export async function getSessionEvents(
  session: string,
): Promise<ServiceResult<Events>> {
  return fetchFromService(
    await historyApiUrl(),
    `/events${query({ session_id: session })}`,
    eventsSchema,
  );
}

export async function getSnapshot(selection: {
  photo?: string | null;
  at?: string | null;
}): Promise<ServiceResult<Snapshot>> {
  const params = selection.photo
    ? { photo_id: selection.photo }
    : { at: selection.at };
  return fetchFromService(
    await historyApiUrl(),
    `/snapshot${query(params)}`,
    snapshotSchema,
  );
}

export async function postAsk(
  body: AskRequest,
  signal: AbortSignal,
): Promise<ServiceResult<AskResponse>> {
  return fetchFromService(await historyApiUrl(), "/ask", askResponseSchema, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    signal,
    timeoutMs: ASK_TIMEOUT_MS,
  });
}

export async function fetchPhoto(
  session: string,
  file: string,
  size: ThumbnailSize,
  headers: Headers,
  signal: AbortSignal,
): Promise<Response> {
  const base = await historyApiUrl();
  const forwarded = new Headers();
  const ifNoneMatch = headers.get("if-none-match");
  if (ifNoneMatch) forwarded.set("if-none-match", ifNoneMatch);
  return fetch(
    `${base}/photos/${encodeURIComponent(session)}/${encodeURIComponent(file)}?size=${size}`,
    {
      headers: forwarded,
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      cache: "no-store",
      redirect: "error",
    },
  );
}

/**
 * Uploads stream from the browser through the relay to the service, which saves them
 * before answering; a few gigabytes over loopback take well under this.
 */
export const VIDEO_UPLOAD_TIMEOUT_MS = 60 * 60_000;

export async function postVideo(
  body: ReadableStream<Uint8Array>,
  headers: { contentType: string; contentLength: string | null },
  params: { filename: string; startedAt: string | null; name: string | null },
  signal: AbortSignal,
): Promise<ServiceResult<VideoJob>> {
  const search = new URLSearchParams({ filename: params.filename });
  if (params.startedAt) search.set("started_at", params.startedAt);
  if (params.name) search.set("name", params.name);
  // `duplex: "half"` lets fetch send a streamed body, so the video is never held in memory.
  const init: RequestInit & { duplex: "half"; timeoutMs: number } = {
    method: "POST",
    body,
    duplex: "half",
    headers: {
      "content-type": headers.contentType,
      ...(headers.contentLength
        ? { "content-length": headers.contentLength }
        : {}),
    },
    signal,
    timeoutMs: VIDEO_UPLOAD_TIMEOUT_MS,
  };
  return fetchFromService(
    await historyApiUrl(),
    `/videos?${search}`,
    videoJobSchema,
    init,
  );
}

export async function getVideoJob(
  jobId: string,
): Promise<ServiceResult<VideoJob>> {
  return fetchFromService(
    await historyApiUrl(),
    `/videos/${encodeURIComponent(jobId)}`,
    videoJobSchema,
  );
}
