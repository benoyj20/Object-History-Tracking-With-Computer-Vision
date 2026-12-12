"use client";

import Link from "next/link";
import { useEffect } from "react";
import { ArrowIcon, PRIMARY_ACTION } from "@/components/landing/console-header";
import { APP_PATH } from "@/lib/params";

/*
 * A page that failed while drawing (Next's default was a bare line of text
 * with no way back). An unreachable history service is not this page: the
 * console reports that itself. The web app only reads the history, so a
 * failure here cannot have changed it, and the message says so.
 */
export default function RouteError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="console-grid flex min-h-screen flex-col text-ink">
      <title>Something went wrong · Counterlog</title>
      <main
        id="main"
        className="mx-auto flex w-full max-w-[40rem] flex-1 flex-col justify-center gap-5 px-6 py-16"
      >
        <p className="console-label text-signal">Error · page stopped</p>
        <h1 className="font-display text-[2.2rem] leading-tight font-black tracking-[-0.02em] text-balance sm:text-[2.8rem]">
          This page stopped working.
        </h1>
        <p className="text-lg leading-snug text-graphite">
          Something went wrong while drawing it. The history itself is
          unchanged: this site only reads it. Trying again often works; if it
          does not, reload the page.
        </p>
        {error.digest ? (
          <p className="text-sm text-graphite">
            Reference for the server log:{" "}
            <code className="font-mono break-all text-ink">{error.digest}</code>
          </p>
        ) : null}
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => retry()}
            className={`${PRIMARY_ACTION} min-h-12 px-5`}
          >
            Try again
            <ArrowIcon className="size-5" />
          </button>
          <Link
            href={APP_PATH}
            className="inline-flex min-h-12 items-center rounded-[2px] border border-rule-strong px-5 font-medium text-ink hover:bg-sunken"
          >
            Open the console
          </Link>
          <Link
            href="/"
            className="inline-flex min-h-12 items-center rounded-[2px] border border-rule-strong px-5 font-medium text-ink hover:bg-sunken"
          >
            Back to the start
          </Link>
        </div>
      </main>
    </div>
  );
}
