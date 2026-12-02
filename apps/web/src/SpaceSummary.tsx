import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { NoteSummary } from "./api.ts";
import { MathText } from "./MathText.tsx";

const short = (t: string, n: number) => {
  const flat = t.replace(/\s+/g, " ").trim();
  return flat.length > n ? `${flat.slice(0, n)}…` : flat;
};

/**
 * What you understand so far (RS2): a page built from the space's notebook, with nothing written by
 * a model. Your own explanations (kept from your written answers), the passages you highlighted, and
 * the questions you still have open. It's what you leave the space with.
 */
export function SpaceSummary({ slug, version, onNotebooks }: { slug: string; /** Changes when the notebook may have (a session ended). */ version: unknown; onNotebooks: () => void }) {
  const [notes, setNotes] = useState<NoteSummary[] | null>(null);
  useEffect(() => {
    let live = true;
    api
      .getGoalNotebook(slug)
      .then((r) => live && setNotes(r.notes))
      .catch(() => live && setNotes([]));
    return () => {
      live = false;
    };
  }, [slug, version]);
  if (!notes) return null;

  const explanations = notes.filter((n) => n.kind === "explanation");
  const quotes = notes.filter((n) => n.quote && n.origin?.by !== "tutor");
  // A question started and left empty isn't one yet.
  const questions = notes.filter((n) => n.kind === "question" && (n.title.trim() || n.text.trim()));
  const fromTutor = notes.filter((n) => n.origin?.by === "tutor");
  const open = questions.filter((q) => !q.answered);
  const own = notes.filter((n) => n.kind === "note" && n.origin?.by !== "tutor" && n.text.trim());
  const empty = !explanations.length && !quotes.length && !questions.length && !own.length && !fromTutor.length;
  // Explanations under the idea they're about, in the order they were first written.
  const byIdea = new Map<string, NoteSummary[]>();
  for (const e of [...explanations].reverse()) byIdea.set(e.origin?.label ?? "Other", [...(byIdea.get(e.origin?.label ?? "Other") ?? []), e]);

  return (
    <div className="panel space-summary">
      <div className="head-row">
        <div>
          <h2>What you understand so far</h2>
          <p className="muted">Built from your notebook: your own explanations, the passages you kept, and what's still open.</p>
        </div>
        <button type="button" className="btn secondary small" onClick={onNotebooks}>Open notebook</button>
      </div>
      {empty && <p className="muted">Nothing yet. As you read and answer, your explanations, highlights and questions gather here.</p>}
      {open.length > 0 && (
        <div>
          <h3>Still open ({open.length})</h3>
          <ul className="summary-list">{open.map((q) => <li key={q.id}>{q.title || short(q.text, 160) || "A question"}</li>)}</ul>
        </div>
      )}
      {byIdea.size > 0 && (
        <div>
          <h3>In your words</h3>
          {[...byIdea].map(([idea, list]) => (
            <div key={idea} className="summary-idea">
              <strong>{idea}</strong>
              {list.map((e) => (
                <div key={e.id} className="summary-explanation">
                  <span className="muted">{e.title}</span>
                  <MathText text={short(e.text, 600)} />
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      {quotes.length > 0 && (
        <div>
          <h3>Passages you kept ({quotes.length})</h3>
          <ul className="summary-list quotes">
            {quotes.slice(0, 8).map((q) => (
              <li key={q.id}>
                <span>“{short(q.quote ?? "", 220)}”</span>
                {q.origin && <span className="muted"> — {q.origin.label}</span>}
              </li>
            ))}
          </ul>
          {quotes.length > 8 && <p className="hint">And {quotes.length - 8} more in your notebook.</p>}
        </div>
      )}
      {(own.length > 0 || fromTutor.length > 0 || questions.length > open.length) && (
        <p className="hint">
          {[own.length ? `${own.length} ${own.length === 1 ? "note" : "notes"} of your own` : null, fromTutor.length ? `${fromTutor.length} tutor ${fromTutor.length === 1 ? "reply" : "replies"} kept` : null, questions.length > open.length ? `${questions.length - open.length} ${questions.length - open.length === 1 ? "question" : "questions"} answered` : null].filter(Boolean).join(" · ")}
        </p>
      )}
    </div>
  );
}
