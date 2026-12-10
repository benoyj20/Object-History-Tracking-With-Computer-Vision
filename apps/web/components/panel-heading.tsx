/*
 * One heading style for every tab of the console's side panel, so the tabs
 * read as one instrument: a mono context line in signal (what the tab is
 * looking at: "Photo 10 of 10 · 9:54 am"), the title, and a one-line hint.
 * Sections inside a tab use `PanelSubheading`, a mono label over a rule.
 */

export function PanelHeading({
  id,
  context,
  title,
  hint,
  action,
}: {
  /** The h2's id, for the section's aria-labelledby. */
  id: string;
  context?: React.ReactNode;
  title: React.ReactNode;
  hint?: React.ReactNode;
  /** A control beside the title, e.g. "New conversation". */
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        {context ? (
          <p className="console-label text-signal tabular">{context}</p>
        ) : null}
        <h2
          id={id}
          className="mt-1 font-display text-[1.35rem] leading-tight font-bold text-ink"
        >
          {title}
        </h2>
        {hint ? (
          <p className="mt-1 text-sm leading-snug text-graphite">{hint}</p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

export function PanelSubheading({
  id,
  children,
  aside,
}: {
  id?: string;
  children: React.ReactNode;
  /** Right-aligned, e.g. a count. */
  aside?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-rule pt-4">
      <h3 id={id} className="console-label whitespace-nowrap text-graphite">
        {children}
      </h3>
      {aside ? (
        <span className="console-label whitespace-nowrap text-graphite/80 tabular">
          {aside}
        </span>
      ) : null}
    </div>
  );
}
