import { useEffect, useState } from "react";
import { LuCheck, LuCopy, LuMessageCircleQuestion } from "react-icons/lu";

/** What of a problem is copied or put to the tutor: its text as written, formulas included. */
export interface ProblemParts {
  prompt: string;
  /** Multiple choice: lettered. */
  options?: string[] | undefined;
  /** Chronology: the events, in the order shown. */
  events?: string[] | undefined;
  /** An equation to balance. */
  reactants?: string[] | undefined;
  products?: string[] | undefined;
  /** Writing: the passage to revise. */
  passage?: string | undefined;
  /** Code: where the learner starts from. */
  starter?: string | undefined;
}

/**
 * A problem as text, written the way the app writes it (Markdown, formulas between "$"), so that
 * pasted into the tutor, a note or another program it keeps its formulas, options and code.
 */
export function problemText(p: ProblemParts): string {
  const parts = [p.prompt.trim()];
  if (p.options?.length) parts.push(p.options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`).join("\n"));
  if (p.events?.length) parts.push(p.events.map((e) => `- ${e}`).join("\n"));
  if (p.reactants?.length && p.products?.length) parts.push(`${p.reactants.join(" + ")} → ${p.products.join(" + ")}`);
  if (p.passage?.trim()) parts.push(p.passage.trim().split("\n").map((l) => `> ${l}`).join("\n"));
  if (p.starter?.trim()) parts.push("```\n" + p.starter.replace(/\n+$/, "") + "\n```");
  return parts.join("\n\n");
}

/**
 * A problem's own tools, at the top of its card: copy it (as `problemText` writes it), and, where
 * there is a tutor beside the page, put it to the tutor: the tutor opens with the problem quoted.
 */
export function ProblemTools({ parts, onAsk }: { parts: ProblemParts; onAsk?: ((text: string) => void) | undefined }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <span className="problem-tools">
      {onAsk && (
        <button type="button" className="icon-btn" aria-label="Ask the tutor about this problem" title="Ask the tutor about this problem" onClick={() => onAsk(problemText(parts))}>
          <LuMessageCircleQuestion aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        className="icon-btn"
        aria-label={copied ? "Copied" : "Copy this problem"}
        title={copied ? "Copied" : "Copy this problem"}
        onClick={() => void navigator.clipboard.writeText(problemText(parts)).then(() => setCopied(true), () => {})}
      >
        {copied ? <LuCheck aria-hidden="true" /> : <LuCopy aria-hidden="true" />}
      </button>
    </span>
  );
}
