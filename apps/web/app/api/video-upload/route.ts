import { NextResponse, type NextRequest } from "next/server";
import { postVideo } from "@/lib/history-api";
import { isLocalHost, isSameOriginRequest } from "@/lib/params";
import { checkSessionName } from "@/lib/session-name";
import { relayJob } from "@/lib/video-relay";
import { MAX_FILENAME_CHARACTERS, MAX_VIDEO_BYTES } from "@/lib/video-upload";

/*
 * Streams an uploaded video to the history service, which saves it and turns
 * it into a session. The proxy (proxy.ts) skips this route: it would buffer the
 * body in memory and cut it at 10 MB, so this route makes the same local-host
 * check itself.
 */
export const runtime = "nodejs";
export const maxDuration = 3600;

const VIDEO_MEDIA_TYPES = new Set(["video/mp4", "video/quicktime"]);

function failure(status: number, type: string, title: string, detail: string) {
  return NextResponse.json(
    { type, title, status, detail },
    { status, headers: { "content-type": "application/problem+json" } },
  );
}

export async function POST(request: NextRequest) {
  if (!isLocalHost(request.headers.get("host"))) {
    return new NextResponse(
      "This page only answers on 127.0.0.1 or localhost.",
      {
        status: 421,
        headers: { "content-type": "text/plain; charset=utf-8" },
      },
    );
  }
  // Only this site's page may write to the history: no cross-site posts.
  if (!isSameOriginRequest(request.headers, request.url)) {
    return failure(
      403,
      "invalid-request",
      "Forbidden",
      "Videos can only be added from this page.",
    );
  }
  const contentType = (request.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!VIDEO_MEDIA_TYPES.has(contentType)) {
    return failure(
      415,
      "video-invalid",
      "Not a video",
      "Send an MP4 or MOV video from the phone.",
    );
  }
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > MAX_VIDEO_BYTES) {
    return failure(
      413,
      "video-invalid",
      "Video too large",
      "Videos can be at most 4 GB; record a shorter one.",
    );
  }
  const params = request.nextUrl.searchParams;
  const filename = params.get("filename") ?? "";
  const startedAt = params.get("started_at");
  const name = checkSessionName(params.get("name") ?? "");
  if (filename.length === 0 || filename.length > MAX_FILENAME_CHARACTERS) {
    return failure(
      422,
      "invalid-request",
      "Invalid file name",
      "The video needs a file name of at most 200 characters.",
    );
  }
  if (
    startedAt !== null &&
    (Number.isNaN(Date.parse(startedAt)) ||
      !/(Z|[+-]\d{2}:\d{2})$/.test(startedAt))
  ) {
    return failure(
      422,
      "invalid-request",
      "Invalid start time",
      "The start time needs a date, a time and a UTC offset.",
    );
  }
  if (!name.ok) {
    return failure(
      422,
      "invalid-request",
      "Invalid session name",
      name.message,
    );
  }
  if (request.body === null) {
    return failure(422, "video-invalid", "Empty upload", "No video was sent.");
  }
  const result = await postVideo(
    request.body,
    { contentType, contentLength },
    { filename, startedAt, name: name.name },
    request.signal,
  );
  return relayJob(result, 202);
}
