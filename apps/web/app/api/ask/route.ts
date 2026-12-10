import { NextResponse, type NextRequest } from "next/server";
import { postAsk } from "@/lib/history-api";
import { isSameOriginRequest } from "@/lib/params";
import { askRequestSchema } from "@/lib/schemas";

/** Relays a question to the history service, which holds the Claude key. */
export const runtime = "nodejs";
export const maxDuration = 300;

/** The service refuses bodies over 16 KiB too; a question is at most 2,000 characters. */
const MAX_BODY_BYTES = 16 * 1024;

function failure(status: number, type: string, title: string, detail: string) {
  return NextResponse.json(
    { type, title, status, detail },
    { status, headers: { "content-type": "application/problem+json" } },
  );
}

export async function POST(request: NextRequest) {
  // Only this site's page may spend Claude credits: no cross-site form posts.
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return failure(
      415,
      "invalid-request",
      "Unsupported request",
      "Send the question as JSON.",
    );
  }
  if (!isSameOriginRequest(request.headers, request.url)) {
    return failure(
      403,
      "invalid-request",
      "Forbidden",
      "Questions can only come from this page.",
    );
  }
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) {
    return failure(
      413,
      "invalid-request",
      "Too large",
      "The question is too long.",
    );
  }
  let body: unknown;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
      return failure(
        413,
        "invalid-request",
        "Too large",
        "The question is too long.",
      );
    }
    body = JSON.parse(text);
  } catch {
    return failure(
      400,
      "invalid-request",
      "Invalid request",
      "The request body is not JSON.",
    );
  }
  const parsed = askRequestSchema.safeParse(body);
  if (!parsed.success) {
    return failure(
      422,
      "invalid-request",
      "Invalid question",
      "Ask a question of 1 to 2,000 characters.",
    );
  }
  const result = await postAsk(parsed.data, request.signal);
  switch (result.kind) {
    case "ok":
      return NextResponse.json(result.data);
    case "problem":
      return NextResponse.json(result.problem, {
        status: result.problem.status,
        headers: {
          "content-type": "application/problem+json",
          ...(result.problem.retry_after_seconds
            ? { "retry-after": String(result.problem.retry_after_seconds) }
            : {}),
        },
      });
    case "unreachable":
      return failure(
        502,
        "service-unreachable",
        "History service unreachable",
        result.message,
      );
    case "invalid":
      return failure(
        502,
        "invalid-response",
        "Unexpected reply",
        result.message,
      );
  }
}
