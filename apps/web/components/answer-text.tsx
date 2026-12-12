import { parseAnswer, splitMentions, type TextRun } from "@/lib/answer-text";
import { capitalise } from "@/lib/format";

/*
 * Renders an assistant answer as text; see lib/answer-text.ts for the subset.
 * With `mentions` (classes the answer's lookups found a change for), each word
 * naming one is a button that shows it in the photo. The words only choose
 * which lookup result to show; they never decide what is there.
 */

interface Pointing {
  mentions: string[];
  onMention: (className: string) => void;
  /** What a word's button opens, said on hover and to screen readers. */
  mentionLabel: (className: string) => string;
}

function Text({ text, pointing }: { text: string; pointing: Pointing }) {
  if (pointing.mentions.length === 0) return text;
  return splitMentions(text, pointing.mentions).map((piece, i) =>
    piece.mention === null ? (
      <span key={i}>{piece.text}</span>
    ) : (
      <button
        key={i}
        type="button"
        className="answer-mention"
        title={capitalise(pointing.mentionLabel(piece.mention))}
        onClick={() => pointing.onMention(piece.mention ?? "")}
      >
        {piece.text}
        <span className="sr-only">
          {` (${pointing.mentionLabel(piece.mention)})`}
        </span>
      </button>
    ),
  );
}

function Runs({ runs, pointing }: { runs: TextRun[]; pointing: Pointing }) {
  return runs.map((run, i) =>
    run.strong ? (
      <strong key={i} className="font-semibold">
        <Text text={run.text} pointing={pointing} />
      </strong>
    ) : (
      <span key={i}>
        <Text text={run.text} pointing={pointing} />
      </span>
    ),
  );
}

export function AnswerText({
  text,
  mentions = [],
  onMention = () => {},
  mentionLabel = () => "show in the photo",
}: {
  text: string;
  mentions?: string[];
  onMention?: (className: string) => void;
  mentionLabel?: (className: string) => string;
}) {
  const pointing = { mentions, onMention, mentionLabel };
  return (
    <div className="flex flex-col gap-2 text-ink break-words">
      {parseAnswer(text).map((block, i) =>
        block.kind === "paragraph" ? (
          <p key={i} className="whitespace-pre-wrap">
            <Runs runs={block.runs} pointing={pointing} />
          </p>
        ) : (
          <ul key={i} className="flex list-disc flex-col gap-1 pl-5">
            {block.items.map((runs, j) => (
              <li key={j}>
                <Runs runs={runs} pointing={pointing} />
              </li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}
