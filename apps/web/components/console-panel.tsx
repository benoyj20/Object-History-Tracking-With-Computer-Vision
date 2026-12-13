"use client";

import { useRef, useState, type KeyboardEvent, type Ref } from "react";
import { PANEL_TABS, tabAfterKey, type PanelTab } from "@/lib/console-panel";

/*
 * The console's side panel: one row of tabs and the chosen tab's content,
 * which scrolls on its own from lg so the photo beside it never moves. The
 * tabs follow the WAI-ARIA tabs pattern (arrows, Home, End; the chosen tab
 * is the one Tab stop). A tab's content is mounted the first time it is
 * chosen and then kept, hidden (every panel element exists, so each tab's
 * aria-controls names one), so the conversation and anything loaded
 * survive switching back and forth, and "Where" asks the service only once
 * someone opens it.
 */

/** A tab's count: shown as `text`, said as `label`. */
export interface TabBadge {
  text: string;
  label: string;
  /** A part of a whole, as "/152" after the text, where the panel has room. */
  total?: string;
  /** The colour of the class the count is for, as a dot before it. */
  color?: string;
}

export function ConsolePanel({
  active,
  onActive,
  badges = {},
  panels,
  scrollRef,
}: {
  active: PanelTab;
  onActive: (tab: PanelTab) => void;
  /** A short count shown on a tab ("7"), with its meaning for screen readers. */
  badges?: Partial<Record<PanelTab, TabBadge>>;
  panels: Record<PanelTab, React.ReactNode>;
  /** The scrolling element, for keeping the current entry in view. */
  scrollRef?: Ref<HTMLDivElement>;
}) {
  const [visited, setVisited] = useState<ReadonlySet<PanelTab>>(
    () => new Set([active]),
  );
  if (!visited.has(active)) setVisited(new Set(visited).add(active));
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = tabAfterKey(event.key, index, PANEL_TABS.length);
    if (next === null) return;
    event.preventDefault();
    onActive(PANEL_TABS[next].id);
    tabRefs.current[next]?.focus();
  }

  return (
    // One framed instrument: the tabs run along its top edge and the chosen
    // tab's content fills the rest, scrolling by itself from lg.
    <div
      id="console-panel"
      // Clear of the sticky site header when scrolled to.
      className="console-frame panel-shell @container flex min-w-0 scroll-mt-20 flex-col bg-surface/80 lg:h-full lg:min-h-0"
    >
      <div
        role="tablist"
        aria-label="Console"
        className="console-tabs grid grid-cols-4 border-b border-rule px-1 @[40rem]:flex"
      >
        {PANEL_TABS.map((tab, index) => {
          const selected = tab.id === active;
          const badge = badges[tab.id];
          return (
            <button
              key={tab.id}
              ref={(element) => {
                tabRefs.current[index] = element;
              }}
              type="button"
              role="tab"
              id={`console-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`console-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => onActive(tab.id)}
              onKeyDown={(event) => onKeyDown(event, index)}
              className="console-tab inline-flex min-h-12 flex-auto flex-wrap content-center items-center justify-center gap-x-1.5 px-1.5 text-sm font-medium whitespace-nowrap"
            >
              {/* On the narrowest phones the badge drops under the label
                  rather than past the tab's edge (flex-wrap). */}
              {tab.label}
              {badge ? (
                <span className="console-tab-badge tabular">
                  <span aria-hidden="true">
                    {badge.color ? (
                      <span
                        className="mr-1 inline-block size-1.5 rounded-full align-middle"
                        style={{ backgroundColor: badge.color }}
                      />
                    ) : null}
                    {badge.text}
                    {badge.total ? (
                      <span className="hidden @[26rem]:inline">
                        {badge.total}
                      </span>
                    ) : null}
                  </span>
                  {/* Its own box, so names read "In photo (7 boxes)": a
                      comma here came out as "In photo , 7 boxes". */}
                  <span className="sr-only">({badge.label})</span>
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <div
        ref={scrollRef}
        className="panel-scroll relative min-h-0 flex-1 p-4 sm:p-5 lg:overflow-y-auto lg:overscroll-contain"
      >
        {PANEL_TABS.map((tab) => (
          <div
            key={tab.id}
            role="tabpanel"
            id={`console-panel-${tab.id}`}
            aria-labelledby={`console-tab-${tab.id}`}
            hidden={tab.id !== active}
            className={tab.id === "ask" ? "lg:h-full" : undefined}
          >
            {visited.has(tab.id) ? panels[tab.id] : null}
          </div>
        ))}
      </div>
    </div>
  );
}
