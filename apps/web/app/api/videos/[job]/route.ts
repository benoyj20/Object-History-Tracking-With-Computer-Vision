import { NextResponse } from "next/server";
import { relayJob } from "@/lib/video-relay";
import { getVideoJob } from "@/lib/history-api";
import { JOB_ID_PATTERN } from "@/lib/video-upload";

/** How an uploaded video is getting on (stages, progress, the new session). */
export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: RouteContext<"/api/videos/[job]">,
) {
  const { job } = await context.params;
  if (!JOB_ID_PATTERN.test(job)) {
    return NextResponse.json(
      {
        type: "invalid-request",
        title: "Invalid job",
        status: 422,
        detail: "That is not an upload ID.",
      },
      { status: 422, headers: { "content-type": "application/problem+json" } },
    );
  }
  return relayJob(await getVideoJob(job));
}
