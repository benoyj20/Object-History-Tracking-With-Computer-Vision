import Link from "next/link";
import { Logo } from "@/components/brand/logo";
import { formatMoment } from "@/lib/format";
import type { Health } from "@/lib/schemas";

/*
 * The console's top bar: the name (back to the site), and whether the
 * history and the assistant are ready.
 */
export function SiteHeader({ health }: { health: Health | null }) {
  // `short` is what a phone shows when all is well, so the sticky bar stays
  // one line; a problem always shows its full label.
  const items: { label: string; short: string; detail: string; ok: boolean }[] =
    health
      ? [
          {
            label: health.history.available ? "History loaded" : "No history",
            short: "History",
            detail: health.history.available
              ? `${health.history.session_count} sessions, ${health.history.photo_count} photos`
              : (health.history.detail ?? "The history could not be read."),
            ok: health.history.available,
          },
          {
            label: health.assistant.configured
              ? "Assistant ready"
              : "Assistant not set up",
            short: "Assistant",
            detail: health.assistant.configured
              ? `Model ${health.assistant.model}`
              : (health.assistant.detail ?? "No API key on the service."),
            ok: health.assistant.configured,
          },
        ]
      : [
          {
            label: "Service not reachable",
            short: "Service not reachable",
            detail: "The console cannot read the history service.",
            ok: false,
          },
        ];

  return (
    <header className="sticky top-0 z-40 border-b border-rule bg-stone/85 backdrop-blur-md">
      <div className="mx-auto flex w-full max-w-[90rem] flex-wrap items-center gap-x-3 gap-y-2 sm:gap-x-5 px-4 py-2 sm:px-6 lg:px-10">
        <Link
          href="/"
          className="flex min-h-11 items-center rounded-sm"
          aria-label="Counterlog home"
        >
          <Logo markClassName="size-7" />
        </Link>
        <span
          aria-hidden="true"
          className="hidden h-6 w-px bg-rule-strong md:block"
        />
        <span className="console-label hidden text-graphite md:block">
          Counter console
        </span>
        <ul
          className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 sm:gap-x-4"
          aria-label="Service status"
        >
          {items.map((item) => (
            <li
              key={item.label}
              title={item.detail}
              className="flex min-h-9 items-center gap-1.5 text-[0.8125rem] text-ink sm:gap-2 sm:text-sm"
            >
              <StatusMark ok={item.ok} />
              {item.ok ? (
                <>
                  <span aria-hidden="true" className="sm:hidden">
                    {item.short}
                  </span>
                  <span className="max-sm:sr-only">{item.label}</span>
                </>
              ) : (
                item.label
              )}
              <span className="sr-only">: {item.detail}</span>
            </li>
          ))}
        </ul>
      </div>
    </header>
  );
}

/** Ready is a filled dot; a problem is a ring with a bar, not only a colour. */
function StatusMark({ ok }: { ok: boolean }) {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" className="size-3 shrink-0">
      {ok ? (
        <circle cx="6" cy="6" r="4.5" className="fill-plate" />
      ) : (
        <>
          <circle
            cx="6"
            cy="6"
            r="4.5"
            fill="none"
            className="stroke-danger"
            strokeWidth="1.6"
          />
          <path d="M3 9 9 3" className="stroke-danger" strokeWidth="1.6" />
        </>
      )}
    </svg>
  );
}

/** Where the page's numbers come from, at the foot of the page. */
export function SiteFooter({ health }: { health: Health | null }) {
  const data = health?.history.data;
  return (
    <footer className="mx-auto w-full max-w-[90rem] px-4 pt-4 pb-10 sm:px-6 lg:px-10">
      <div className="flex flex-col gap-1 border-t border-rule-strong pt-4 text-xs text-graphite sm:flex-row sm:items-center sm:justify-between">
        {data ? (
          // Each part wraps as a whole; only a part wider than the line (a long
          // version id) breaks inside itself.
          <p className="flex flex-wrap gap-x-1.5">
            {[
              data.description || data.preset,
              `detector ${data.detector_version}`,
              `tracker ${data.tracker_version}`,
              health?.history.loaded_at
                ? `read ${formatMoment(health.history.loaded_at)}`
                : null,
            ]
              .filter((part): part is string => Boolean(part))
              .map((part, i) => (
                <span
                  key={part}
                  className="max-w-full [overflow-wrap:anywhere]"
                >
                  {i > 0 ? (
                    <span aria-hidden="true" className="mr-1.5">
                      ·
                    </span>
                  ) : null}
                  {part}
                </span>
              ))}
          </p>
        ) : (
          <p>No history is loaded.</p>
        )}
        <Link
          href="/"
          className="inline-flex min-h-11 items-center underline underline-offset-4"
        >
          About Counterlog
        </Link>
      </div>
    </footer>
  );
}
