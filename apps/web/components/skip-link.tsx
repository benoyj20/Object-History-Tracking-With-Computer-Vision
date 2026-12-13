"use client";

import type { MouseEvent, ReactNode } from "react";

/*
 * A skip link for the console. It moves focus itself instead of following
 * its `#` address: a fragment navigation adds a history entry Next's router
 * does not own, and the console then cannot write its view into the address
 * (components/use-console-address.ts). Without JavaScript the `href` still
 * works.
 */
export function SkipLink({
  href,
  focus,
  children,
}: {
  /** The section skipped to, for the address and for no JavaScript. */
  href: `#${string}`;
  /** The element to focus, as a selector; it must be focusable. */
  focus: string;
  children: ReactNode;
}) {
  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    const target = document.querySelector<HTMLElement>(focus);
    if (!target) return;
    event.preventDefault();
    target.focus();
  }
  return (
    <a
      href={href}
      onClick={onClick}
      className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-50 focus:rounded-[3px] focus:bg-ink focus:px-4 focus:py-3 focus:text-stone"
    >
      {children}
    </a>
  );
}
