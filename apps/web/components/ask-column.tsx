"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { AskPanel } from "@/components/ask-panel";
import { selectionHref } from "@/lib/params";

/*
 * The question panel, rendered by the page outside the photo explorer so that
 * moving to another photo or session keeps the conversation. "Show this
 * photo" navigates to the photo by its time; the page picks the photo there.
 * A jump about a change also names its class, so the photo points at it.
 * It lives in the console's Ask tab; from lg it fills the side panel.
 */

export function AskColumn({
  configured,
  unconfiguredDetail,
}: {
  configured: boolean;
  unconfiguredDetail: string | null;
}) {
  const router = useRouter();
  const jump = useCallback(
    (session: string, at: string, className: string | null) => {
      router.push(selectionHref({ session, at, focus: className }), {
        scroll: false,
      });
      // On a phone the photo is above the panel; from lg it is already on
      // screen, beside it, so "nearest" leaves the page where it is.
      document
        .getElementById("snapshot-heading")
        ?.closest("section")
        ?.scrollIntoView({ block: "nearest" });
    },
    [router],
  );

  return (
    <AskPanel
      configured={configured}
      unconfiguredDetail={unconfiguredDetail}
      onJump={jump}
      fill
    />
  );
}
