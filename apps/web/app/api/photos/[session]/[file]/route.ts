import type { NextRequest } from "next/server";
import { fetchPhoto } from "@/lib/history-api";
import { isPhotoFile, isSessionId, thumbnailSize } from "@/lib/params";

/**
 * Streams a downscaled photo from the history service, so the browser never
 * talks to the service. Only the image, its type and its cache validators are
 * passed on.
 */
export const runtime = "nodejs";

const PASSED_HEADERS = [
  "content-type",
  "content-length",
  "etag",
  "last-modified",
  "cache-control",
];

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/photos/[session]/[file]">,
) {
  const { session, file } = await ctx.params;
  const size = thumbnailSize(request.nextUrl.searchParams.get("size"));
  if (!isSessionId(session) || !isPhotoFile(file) || size === null) {
    return new Response("Not found", { status: 404 });
  }
  let upstream: Response;
  try {
    upstream = await fetchPhoto(
      session,
      file,
      size,
      request.headers,
      request.signal,
    );
  } catch {
    return new Response("History service unreachable", { status: 502 });
  }
  if (upstream.status === 304) {
    return new Response(null, { status: 304, headers: pick(upstream.headers) });
  }
  if (!upstream.ok || upstream.headers.get("content-type") !== "image/webp") {
    await upstream.body?.cancel();
    return new Response("Photo unavailable", {
      status: upstream.status === 404 ? 404 : 502,
    });
  }
  const headers = pick(upstream.headers);
  headers.set("x-content-type-options", "nosniff");
  return new Response(upstream.body, { status: 200, headers });
}

function pick(source: Headers): Headers {
  const headers = new Headers();
  for (const name of PASSED_HEADERS) {
    const value = source.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}
