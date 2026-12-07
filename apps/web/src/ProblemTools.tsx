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
 * pasted into the tutor, a note or another program it keeps its formulas, options and code. A
 * passage to revise follows the question as paragraphs of its own.
 */
export function problemText(p: ProblemParts): string {
  const parts = [p.prompt.trim()];
  if (p.options?.length) parts.push(p.options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`).join("\n"));
  if (p.events?.length) parts.push(p.events.map((e) => `- ${e}`).join("\n"));
  if (p.reactants?.length && p.products?.length) parts.push(`${p.reactants.join(" + ")} → ${p.products.join(" + ")}`);
  if (p.passage?.trim()) parts.push(p.passage.trim());
  if (p.starter?.trim()) parts.push("```\n" + p.starter.replace(/\n+$/, "") + "\n```");
  return parts.join("\n\n");
}

/**
 * A problem's own tools, at the top of its card: copy it (as `problemText` writes it), and, where
 * there is a tutor beside the page, put it to the tutor: the tutor opens with the problem quoted.
 */
export function ProblemTools({ parts, onAsk }: { parts: ProblemParts; onAsk?: ((text: string) => void) | undefined }) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  // The clipboard can be missing (a page not served from this computer) or refuse: say so.
  const copy = () => {
    try {
      void navigator.clipboard.writeText(problemText(parts)).then(() => setCopied("yes"), () => setCopied("failed"));
    } catch {
      setCopied("failed");
    }
  };
  const label = copied === "yes" ? "Copied" : copied === "failed" ? "Couldn't copy" : "Copy this problem";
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
        aria-label={label}
        title={label}
        onClick={copy}
      >
        {copied === "yes" ? <LuCheck aria-hidden="true" /> : <LuCopy aria-hidden="true" />}
      </button>
    </span>
  );
}
