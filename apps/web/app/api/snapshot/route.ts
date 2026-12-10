import { NextResponse, type NextRequest } from "next/server";
import { getSnapshot } from "@/lib/history-api";
import { isIsoWithOffset, splitPhotoId } from "@/lib/params";

/** One photo's boxes and confirmed counts, for scrubbing without a page reload. */
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const photo = request.nextUrl.searchParams.get("photo");
  const at = request.nextUrl.searchParams.get("at");
  if (
    (photo === null) === (at === null) ||
    (photo !== null && !splitPhotoId(photo)) ||
    (at !== null && !isIsoWithOffset(at))
  ) {
    return NextResponse.json(
      {
        type: "invalid-request",
        title: "Invalid request",
        status: 422,
        detail: "Give one photo ID or one time.",
      },
      { status: 422, headers: { "content-type": "application/problem+json" } },
    );
  }
  const result = await getSnapshot({ photo, at });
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
