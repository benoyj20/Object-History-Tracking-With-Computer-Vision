import Link from "next/link";
import { Logo } from "@/components/brand/logo";
import { DEMO_PHOTOS } from "@/lib/landing-demo";
import { APP_PATH } from "@/lib/params";

/*
 * The console's top bar, which is also the site navigation: the name, the
 * sections as links, the demo archive's status, and the way into the console.
 */

const CONTENTS = [
  { href: "#tools", label: "Instruments" },
  { href: "#how", label: "How it works" },
  { href: "#honest", label: "What it logs" },
  { href: "#questions", label: "Questions" },
] as const;

/** The primary action's look: a lit ice panel with navy text. */
export const PRIMARY_ACTION =
  "console-button font-legend inline-flex items-center gap-2.5 rounded-[2px] bg-ink text-stone outline-offset-[3px] hover:bg-signal";

export function ConsoleHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-rule bg-stone/85 backdrop-blur-md">
      <div className="relative mx-auto flex max-w-[86rem] flex-wrap items-center gap-x-4 gap-y-0 py-2 pr-4 pl-5 sm:gap-x-6 sm:pr-5 sm:pl-10 lg:pr-12 lg:pl-[140px]">
        <Link
          href="/"
          className="flex min-h-11 items-center rounded-sm"
          aria-label="Counterlog home"
        >
          <Logo />
        </Link>
        <nav
          aria-label="Contents"
          className="order-3 -mx-1.5 w-full overflow-x-auto [scrollbar-width:none] xl:order-none xl:mx-0 xl:w-auto xl:flex-1 [&::-webkit-scrollbar]:hidden"
        >
          <ul className="flex justify-between sm:justify-start sm:gap-1 xl:gap-2">
            {CONTENTS.map((item) => (
              <li key={item.href} className="shrink-0">
                <a
                  href={item.href}
                  className="console-label flex min-h-11 items-center rounded-sm px-1 text-graphite hover:text-signal max-sm:text-[0.64rem] max-sm:tracking-[0.02em] sm:px-2"
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <p className="console-label hidden items-center gap-2 text-graphite xl:flex">
          <span className="status-dot" aria-hidden="true" />
          Demo archive · {DEMO_PHOTOS.length} frames
        </p>
        <Link
          href={APP_PATH}
          aria-label="Open the demo console"
          className={`${PRIMARY_ACTION} ml-auto min-h-11 px-4 text-[0.85rem] xl:ml-0`}
        >
          <span className="sm:hidden">Demo</span>
          <span className="hidden sm:inline">Open the console</span>
          <ArrowIcon />
        </Link>
      </div>
    </header>
  );
}

export function ArrowIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      className={className ?? "size-4"}
    >
      <path
        d="M4 10h11M11 5.5 15.5 10 11 14.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
