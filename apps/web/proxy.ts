import { NextResponse, type NextRequest } from "next/server";
import { isLocalHost } from "@/lib/params";

/*
 * The page is local only. Refuse requests whose Host is not this machine, so a
 * page on another site that rebinds its domain to 127.0.0.1 cannot reach the
 * relays (and spend the assistant's API credit, or read the history).
 */
export function proxy(request: NextRequest) {
  if (!isLocalHost(request.headers.get("host"))) {
    return new NextResponse(
      "This page only answers on 127.0.0.1 or localhost.",
      {
        status: 421,
        headers: { "content-type": "text/plain; charset=utf-8" },
      },
    );
  }
  return NextResponse.next();
}

/*
 * Everything except the video upload, which streams gigabytes: Next buffers a
 * proxied request body in memory and cuts it at 10 MB
 * (experimental.proxyClientMaxBodySize). That route checks the Host itself.
 */
export const config = {
  matcher: ["/((?!api/video-upload).*)"],
};
