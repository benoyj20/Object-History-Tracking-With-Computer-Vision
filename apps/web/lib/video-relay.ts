import "server-only";
import { NextResponse } from "next/server";
import type { ServiceResult } from "./service-client";
import type { VideoJob } from "./schemas";

/**
 * The relays' answers: the service's result, its problem (passed through as
 * is), or the relay's own problem when the service could not be asked.
 */

export function relayFailure(
  status: number,
  type: string,
  title: string,
  detail: string,
) {
  return NextResponse.json(
    { type, title, status, detail },
    { status, headers: { "content-type": "application/problem+json" } },
  );
}

export function relayJob(result: ServiceResult<VideoJob>, okStatus = 200) {
  return relayResult(result, okStatus);
}

export function relayResult<T>(result: ServiceResult<T>, okStatus = 200) {
  switch (result.kind) {
    case "ok":
      return NextResponse.json(result.data, { status: okStatus });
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
      return relayFailure(
        502,
        "service-unreachable",
        "History service unreachable",
        result.message,
      );
    case "invalid":
      return relayFailure(
        502,
        "invalid-response",
        "Unexpected reply",
        result.message,
      );
  }
}
