/**
 * Text labels over a strip of photos, such as the landing page's per-object strip,
 * where each change ("taken away", "put down") is labelled over its bracket. A label
 * is centred on its mark, or starts or ends there near either end of the strip so it
 * stays inside. Two changes a photo or two apart would print over each other on one
 * line, so a label that would run into one already placed moves a row further out.
 */

export type LabelAnchor = "start" | "middle" | "end";

export interface StripLabel {
  /** The mark the label belongs to, in strip units. */
  x: number;
  text: string;
}

export interface StripBounds {
  /** The strip's first and last mark, in strip units. */
  left: number;
  right: number;
  /** The labels' font size, in strip units. */
  fontSize: number;
}

/**
 * Average glyph advance as a share of the font size. "taken away" measures 56 units
 * at font size 11 (0.51 em per glyph) in the site's font; rounded up so an estimate
 * errs wide and two labels never touch.
 */
const GLYPH_ADVANCE_EM = 0.56;
/** Clear space kept between two labels on one row, in strip units. */
const LABEL_GAP = 6;
/** A mark this close to either end of the strip gets a label that starts or ends at it. */
const EDGE_ZONE = 30;

/** Keeps a label inside the strip when its mark sits near either end. */
export function anchorAt(x: number, left: number, right: number): LabelAnchor {
  if (x < left + EDGE_ZONE) return "start";
  if (x > right - EDGE_ZONE) return "end";
  return "middle";
}

/** The horizontal span a label covers, estimated from its length. */
export function labelSpan(
  label: StripLabel,
  bounds: StripBounds,
): [number, number] {
  const width = label.text.length * bounds.fontSize * GLYPH_ADVANCE_EM;
  switch (anchorAt(label.x, bounds.left, bounds.right)) {
    case "start":
      return [label.x, label.x + width];
    case "end":
      return [label.x - width, label.x];
    case "middle":
      return [label.x - width / 2, label.x + width / 2];
  }
}

/**
 * The row of each label, in input order: 0 is the row nearest the strip, and a label
 * goes on the lowest row where it clears every label already there. Placing labels
 * from left to right this way uses as few rows as any arrangement can.
 */
export function labelRows(
  labels: readonly StripLabel[],
  bounds: StripBounds,
): number[] {
  const spans = labels.map((label) => labelSpan(label, bounds));
  const order = spans
    .map((_, i) => i)
    .sort((a, b) => (spans[a]?.[0] ?? 0) - (spans[b]?.[0] ?? 0));
  /** Where each row's rightmost label ends. */
  const rowEnds: number[] = [];
  const rows = new Array<number>(labels.length).fill(0);
  for (const i of order) {
    const [start, end] = spans[i] ?? [0, 0];
    let row = rowEnds.findIndex((rowEnd) => start >= rowEnd + LABEL_GAP);
    if (row === -1) row = rowEnds.length;
    rowEnds[row] = end;
    rows[i] = row;
  }
  return rows;
}
