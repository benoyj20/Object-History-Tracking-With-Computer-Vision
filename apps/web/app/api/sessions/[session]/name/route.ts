import type { NextRequest } from "next/server";
import { z } from "zod";
import { putSessionName } from "@/lib/history-api";
import { isSameOriginRequest, isSessionId } from "@/lib/params";
import {
  checkSessionName,
  MAX_SESSION_NAME_INPUT_CHARACTERS,
} from "@/lib/session-name";
import { relayFailure, relayResult } from "@/lib/video-relay";

/**
 * Names a session, or clears its name with an empty one. The history service
 * keeps names in its own file (the history is not changed) and answers with
 * the updated session; its problems are passed through as they are.
 */
export const runtime = "nodejs";

/** A name is at most 60 characters; this leaves room for JSON and spaces. */
const MAX_BODY_BYTES = 4 * 1024;

const renameRequestSchema = z.strictObject({
  name: z.string().max(MAX_SESSION_NAME_INPUT_CHARACTERS),
});

export async function PUT(
  request: NextRequest,
  // Typed by hand rather than with the generated RouteContext, so a fresh
  // checkout type-checks before `next dev` or `next build` has generated it.
  context: { params: Promise<{ session: string }> },
) {
  // Only this site's page may rename: no cross-site requests.
  if (!isSameOriginRequest(request.headers, request.url)) {
    return relayFailure(
      403,
      "invalid-request",
      "Forbidden",
      "Sessions can only be renamed from this page.",
    );
  }
  const { session } = await context.params;
  if (!isSessionId(session)) {
    return relayFailure(
      422,
      "invalid-request",
      "Invalid session",
      "That is not a session ID.",
    );
  }
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return relayFailure(
      415,
      "invalid-request",
      "Unsupported request",
      "Send the name as JSON.",
    );
  }
  let body: unknown;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
      return relayFailure(
        413,
        "invalid-request",
        "Too large",
        "The name is too long.",
      );
    }
    body = JSON.parse(text);
  } catch {
    return relayFailure(
      400,
      "invalid-request",
      "Invalid request",
      "The request body is not JSON.",
    );
  }
  const parsed = renameRequestSchema.safeParse(body);
  if (!parsed.success) {
    return relayFailure(
      422,
      "invalid-request",
      "Invalid session name",
      'Send {"name": "..."} with a name of at most 60 characters.',
    );
  }
  const name = checkSessionName(parsed.data.name);
  if (!name.ok) {
    return relayFailure(
      422,
      "invalid-request",
      "Invalid session name",
      name.message,
    );
  }
  return relayResult(await putSessionName(session, name.name, request.signal));
}
