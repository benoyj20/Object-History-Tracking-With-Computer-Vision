import { classPlural } from "./format";

/*
 * The assistant writes light Markdown: paragraphs, "-" or "*" bullet lists and
 * **bold**. This turns that subset into plain data for React to render as
 * text. Nothing here produces HTML, so model output can never inject markup;
 * anything outside the subset (headings, links, code) stays as literal text.
 */

export interface TextRun {
  text: string;
  strong: boolean;
}

export type AnswerBlock =
  { kind: "paragraph"; runs: TextRun[] } | { kind: "list"; items: TextRun[][] };

const BULLET = /^\s*[-*]\s+/;

/** Splits "**bold**" spans out of a line; an unpaired "**" stays literal. */
export function parseRuns(line: string): TextRun[] {
  const runs: TextRun[] = [];
  const pattern = /\*\*(.+?)\*\*/g;
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    if (match.index > last)
      runs.push({ text: line.slice(last, match.index), strong: false });
    runs.push({ text: match[1], strong: true });
    last = match.index + match[0].length;
  }
  if (last < line.length) runs.push({ text: line.slice(last), strong: false });
  return runs;
}

export function parseAnswer(text: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  let paragraph: string[] = [];
  let items: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length)
      blocks.push({ kind: "paragraph", runs: parseRuns(paragraph.join("\n")) });
    paragraph = [];
  };
  const flushList = () => {
    if (items.length)
      blocks.push({
        kind: "list",
        items: items.map((item) => parseRuns(item)),
      });
    items = [];
  };

  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") {
      flushParagraph();
      flushList();
    } else if (BULLET.test(line)) {
      flushParagraph();
      items.push(line.replace(BULLET, ""));
    } else if (items.length && /^\s+\S/.test(line)) {
      // An indented line continues the previous bullet.
      items[items.length - 1] += ` ${line.trim()}`;
    } else {
      flushList();
      paragraph.push(line);
    }
  }
  flushParagraph();
  flushList();
  return blocks;
}

/** A stretch of an answer's text, naming `mention` (a class) or plain. */
export interface MentionPiece {
  text: string;
  mention: string | null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Splits out whole-word mentions of `names` (classes, singular or plural, any
 * case) so the words can point at what the answer's lookups found. Only the
 * given names are matched: the text never decides what exists.
 */
export function splitMentions(text: string, names: string[]): MentionPiece[] {
  const forms = new Map<string, string>();
  for (const name of names) {
    if (!name) continue;
    forms.set(name.toLowerCase(), name);
    forms.set(classPlural(name).toLowerCase(), name);
  }
  if (forms.size === 0) return [{ text, mention: null }];
  // Longest first, so "glasses" wins over "glass".
  const alternatives = [...forms.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(${alternatives})(?![\\p{L}\\p{N}])`,
    "giu",
  );
  const pieces: MentionPiece[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last)
      pieces.push({ text: text.slice(last, match.index), mention: null });
    pieces.push({
      text: match[0],
      mention: forms.get(match[0].toLowerCase()) ?? null,
    });
    last = match.index + match[0].length;
  }
  if (last < text.length)
    pieces.push({ text: text.slice(last), mention: null });
  return pieces;
}
