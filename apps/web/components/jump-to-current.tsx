"use client";

import type { RefObject } from "react";

/*
 * A list of entries gives each entry a Tab stop or two, so reaching the one
 * for the photo on screen from the top can take dozens of presses. This
 * button, just before the list, moves focus straight to that entry (the one
 * marked aria-current). Arrow keys keep stepping photos, as everywhere else
 * in the console.
 */
export function JumpToCurrent({
  list,
  children,
}: {
  list: RefObject<HTMLElement | null>;
  /** "Find photo 18’s move in the list". */
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className="min-h-11 self-start text-sm font-medium text-ink underline underline-offset-4"
      onClick={() =>
        list.current
          ?.querySelector<HTMLElement>('[aria-current="true"]')
          ?.focus()
      }
    >
      {children}
    </button>
  );
}
