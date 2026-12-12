import { ClassGlyph } from "@/components/class-glyph";

/*
 * The controls above a panel's list (Moves, Changes): which class to show
 * and which end to start from. Pressed buttons rather than a menu, so every
 * choice and its count is in view.
 */

const FILTER_BUTTON =
  "move-filter inline-flex min-h-11 items-center gap-1.5 rounded-[3px] border border-rule px-3 text-sm font-medium";

/** "All 22", then one button per class with its count; a second press shows all again. */
export function ClassFilter({
  label,
  total,
  classes,
  only,
  onOnly,
}: {
  /** The group's name, as "Show moves of". */
  label: string;
  total: number;
  classes: readonly { className: string; count: number }[];
  only: string | null;
  onOnly: (className: string | null) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      <button
        type="button"
        aria-pressed={only === null}
        onClick={() => onOnly(null)}
        className={FILTER_BUTTON}
      >
        All <span className="tabular text-graphite">{total}</span>
      </button>
      {classes.map(({ className, count }) => (
        <button
          key={className}
          type="button"
          aria-pressed={only === className}
          onClick={() => onOnly(only === className ? null : className)}
          className={FILTER_BUTTON}
        >
          <ClassGlyph name={className} />
          {className}
          <span className="tabular text-graphite">{count}</span>
        </button>
      ))}
    </div>
  );
}

export function OrderToggle({
  newestFirst,
  onChange,
  extra,
}: {
  newestFirst: boolean;
  onChange: (newestFirst: boolean) => void;
  /** A third order beside the two by time; while pressed, neither of them is. */
  extra?: { label: string; pressed: boolean; onPress: () => void };
}) {
  const byTime = !extra?.pressed;
  return (
    <div role="group" aria-label="Order" className="flex flex-wrap gap-1.5">
      <button
        type="button"
        aria-pressed={byTime && !newestFirst}
        onClick={() => onChange(false)}
        className={FILTER_BUTTON}
      >
        Oldest first
      </button>
      <button
        type="button"
        aria-pressed={byTime && newestFirst}
        onClick={() => onChange(true)}
        className={FILTER_BUTTON}
      >
        Newest first
      </button>
      {extra ? (
        <button
          type="button"
          aria-pressed={extra.pressed}
          onClick={extra.onPress}
          className={FILTER_BUTTON}
        >
          {extra.label}
        </button>
      ) : null}
    </div>
  );
}
