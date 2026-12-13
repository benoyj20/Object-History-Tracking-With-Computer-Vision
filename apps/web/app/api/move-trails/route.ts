import { NextResponse, type NextRequest } from "next/server";
import { getMoveTrails } from "@/lib/moves";
import { isPhotoId } from "@/lib/params";
import { historyApiUrl } from "@/lib/server-config";

/** Where the objects that moved into one photo came from, drawn in that photo. */
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const photo = request.nextUrl.searchParams.get("photo");
  if (!isPhotoId(photo)) {
    return NextResponse.json(
      {
        type: "invalid-request",
        title: "Invalid request",
        status: 422,
        detail: "Give one photo ID.",
      },
      { status: 422, headers: { "content-type": "application/problem+json" } },
    );
  }
  const result = await getMoveTrails(await historyApiUrl(), photo);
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
