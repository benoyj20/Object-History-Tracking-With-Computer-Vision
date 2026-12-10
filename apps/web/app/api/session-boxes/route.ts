import { NextResponse, type NextRequest } from "next/server";
import { isSessionId } from "@/lib/params";
import { historyApiUrl } from "@/lib/server-config";
import { getSessionBoxes } from "@/lib/session-boxes";

/** Every photo's boxes in one session, for the placement heatmap. */
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const session = request.nextUrl.searchParams.get("session");
  const aligned = request.nextUrl.searchParams.get("aligned") ?? "false";
  if (!isSessionId(session) || (aligned !== "true" && aligned !== "false")) {
    return NextResponse.json(
      {
        type: "invalid-request",
        title: "Invalid request",
        status: 422,
        detail: "Give one session ID and aligned=true or aligned=false.",
      },
      { status: 422, headers: { "content-type": "application/problem+json" } },
    );
  }
  const result = await getSessionBoxes(
    await historyApiUrl(),
    session,
    aligned === "true",
  );
  switch (result.kind) {
    case "ok":
      return NextResponse.json(result.data, {
        headers: { "cache-control": "no-store" },
      });
    case "problem":
      return NextResponse.json(result.problem, {
        status: result.problem.status,
        headers: { "content-type": "application/problem+json" },
      });
    default:
      return NextResponse.json(
        {
          type:
            result.kind === "unreachable"
              ? "service-unreachable"
              : "invalid-response",
          title: "History service unavailable",
          status: 502,
          detail: result.message,
        },
        {
          status: 502,
          headers: { "content-type": "application/problem+json" },
        },
      );
  }
}
