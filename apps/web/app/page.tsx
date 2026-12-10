import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import "./landing.css";
import "./journey.css";
import { BootSequence } from "@/components/console/boot-sequence";
import {
  LatestSessionExplorer,
  LatestSessionLoading,
} from "@/components/landing/latest-session-explorer";
import { AssemblyHero } from "@/components/landing/assembly-hero";
import { VideoSection } from "@/components/landing/video-section";
import {
  ArrowIcon,
  ConsoleHeader,
  PRIMARY_ACTION,
} from "@/components/landing/console-header";
import {
  AskExample,
  ConsoleFooter,
  ConsoleIndex,
  HonestyLegend,
  HowItWorks,
  Kicker,
  PageColumn,
  Questions,
} from "@/components/landing/console-sections";
import { bootLines } from "@/lib/boot";
import { DEMO_PHOTOS } from "@/lib/landing-demo";
import { APP_PATH } from "@/lib/params";

/*
 * The landing page: the console's showcase, read section by section. Routing
 * and composition only; each section lives in components/landing/. It opens
 * as a journey through one Blender scene of the demo counter: the camera
 * descends onto it, the scan locks on, the visitor turns it around in 3D, then
 * scrubs through the morning. Everything but Lock on comes from the exported
 * demo morning and its Blender renders. Lock on reads the newest session from
 * the history service as the page is served, streamed in behind a Suspense
 * fallback, and falls back to the demo (and says so) when the service is not
 * there (components/landing/latest-session-explorer.tsx).
 */

const BOOT_LINES = bootLines(DEMO_PHOTOS);

export const metadata: Metadata = {
  title: { absolute: "Counterlog: version history for your kitchen counter" },
  description:
    "Counterlog reads the photos and videos you take of your kitchen counter and logs what came and went, recording only what the frames prove.",
};

export default function LandingPage() {
  return (
    <div className="console-grid min-h-screen text-ink">
      <BootSequence lines={BOOT_LINES} />
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-sm focus:bg-ink focus:px-4 focus:py-3 focus:text-stone"
      >
        Skip to content
      </a>
      <ConsoleHeader />
      <main id="main">
        <AssemblyHero>
          <div className="flex flex-col gap-4 sm:gap-6">
            <p className="console-label flex items-center gap-2 text-signal">
              <span className="status-dot" aria-hidden="true" />
              Physical version control
            </p>
            <h1
              id="hero-heading"
              className="font-display max-w-[17ch] text-[2.4rem] leading-[1] font-black tracking-[-0.03em] text-balance text-ink sm:text-[3.2rem] lg:text-[3.6rem]"
            >
              Every change on your counter,{" "}
              <span className="glow-text text-signal">on record.</span>
            </h1>
            <p className="max-w-[44ch] text-lg leading-snug text-graphite sm:text-xl">
              A console that watches the photos you take and logs what came and
              went, and only what the frames prove.
            </p>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              <Link
                href={APP_PATH}
                className={`${PRIMARY_ACTION} min-h-13 px-6 text-base`}
              >
                Open the console
                <ArrowIcon className="size-5" />
              </Link>
              {/* On a phone the header's own navigation carries this link. */}
              <a
                href="#how"
                className="console-label inline-flex min-h-11 items-center text-graphite max-sm:hidden underline decoration-rule-strong decoration-1 underline-offset-4 hover:text-signal hover:decoration-signal"
              >
                How it works
              </a>
            </div>
          </div>
        </AssemblyHero>
        <section
          id="scan"
          aria-labelledby="counter-heading"
          className="scroll-mt-20"
        >
          <PageColumn page={2} className="pt-16 pb-20 sm:pt-20 lg:pb-28">
            <div className="mb-8">
              <Kicker>Lock on</Kicker>
            </div>
            {/* The only part read at request time: the newest session from
                the history service, or the demo saying why not. The rest of
                the page streams without waiting for it. */}
            <Suspense fallback={<LatestSessionLoading />}>
              <LatestSessionExplorer />
            </Suspense>
          </PageColumn>
        </section>
        <VideoSection />
        <ConsoleIndex />
        <HowItWorks />
        <HonestyLegend />
        <AskExample />
        <Questions />
      </main>
      <ConsoleFooter />
    </div>
  );
}
