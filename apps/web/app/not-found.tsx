import type { Metadata } from "next";
import Link from "next/link";
import { ArrowIcon, PRIMARY_ACTION } from "@/components/landing/console-header";
import { APP_PATH } from "@/lib/params";

/*
 * Any address the site does not have (Next's default page had no way back).
 * Its own plain layout: the landing header's section links would lead
 * nowhere from here.
 */

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <div className="console-grid flex min-h-screen flex-col text-ink">
      <main
        id="main"
        className="mx-auto flex w-full max-w-[40rem] flex-1 flex-col justify-center gap-5 px-6 py-16"
      >
        <p className="console-label text-signal">404 · not on record</p>
        <h1 className="font-display text-[2.2rem] leading-tight font-black tracking-[-0.02em] text-balance sm:text-[2.8rem]">
          Nothing is logged at this address.
        </h1>
        <p className="text-lg leading-snug text-graphite">
          The page you asked for is not part of Counterlog. The console and the
          start page are where they were.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link href={APP_PATH} className={`${PRIMARY_ACTION} min-h-12 px-5`}>
            Open the console
            <ArrowIcon className="size-5" />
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
