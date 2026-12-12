"use client";

import { historyCsv } from "@/lib/history-csv";
import type { SessionMoves } from "@/lib/moves";
import type { CountChange, PhotoRef } from "@/lib/schemas";

/*
 * Downloads the open session's history as CSV (lib/history-csv.ts), from the
 * data the page already has: no request to the service. It sits in the
 * session bar, beside the session it saves, rather than inside a tab, and
 * shrinks to its icon where that bar is tight.
 */

/** Saves text as a file through a temporary link. */
function saveFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // The download has started from the link; the URL is no longer needed.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function HistoryDownload({
  sessionId,
  photos,
  changes,
  changesTruncated,
  moves,
}: {
  sessionId: string;
  photos: PhotoRef[];
  changes: CountChange[];
  /** The service listed only the first changes. */
  changesTruncated: boolean;
  /** Null when the page could not load the moves. */
  moves: SessionMoves | null;
}) {
  return (
    <button
      type="button"
      className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-[3px] border border-rule-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-sunken lg:px-3"
      title="Download this session as CSV: every change and move, each with the two photos it happened between"
      onClick={() =>
        saveFile(
          `${sessionId}-history.csv`,
          historyCsv(sessionId, changes, moves, photos, { changesTruncated }),
          "text/csv;charset=utf-8",
        )
      }
    >
      <svg viewBox="0 0 20 20" aria-hidden="true" className="size-4">
        <path
          d="M10 3v10m-4-4 4 4 4-4M4 16h12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {/* Where the session bar is one row (from lg) it is shortened to
          "CSV", leaving the session's summary its room; the name stays. */}
      <span>
        <span className="lg:sr-only">Download </span>CSV
      </span>
    </button>
  );
}
