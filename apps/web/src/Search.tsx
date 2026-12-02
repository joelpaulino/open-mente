import { useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import type { SearchHit, SearchStatus } from "./api.ts";

/** The start of a passage, for a result. */
const snippet = (t: string) => {
  const flat = t.replace(/\s+/g, " ").trim();
  return flat.length > 320 ? `${flat.slice(0, 320)}…` : flat;
};

/**
 * Search (RD1b): find a passage in what you saved and wrote, by what it means, not only its words.
 * It runs on this computer: no model provider is called and nothing leaves it, so there's no cost.
 */
/** The last question, kept while the app is open: coming Back from a result returns to its results. */
const last = { query: "", onlyGoal: false };

export function Search({ goal, onRead, onNote }: { goal: { slug: string; statement: string } | null; onRead: (sourceId: number, passage: string) => void; onNote: (notebookId: number, noteId: number) => void }) {
  const [query, setQuery] = useState(last.query);
  const [onlyGoal, setOnlyGoal] = useState(last.onlyGoal);
  last.query = query;
  last.onlyGoal = onlyGoal;
  const [found, setFound] = useState<{ hits: SearchHit[]; by: "meaning" | "words"; q: string } | null>(null);
  const [status, setStatus] = useState<SearchStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const asked = useRef(0);

  useEffect(() => {
    input.current?.focus();
    api.searchStatus().then(setStatus).catch(() => {});
  }, []);

  // Search a moment after typing stops; a newer question replaces an older one's answer.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      asked.current++; // an answer still on its way is for a question that's gone
      setFound(null);
      setBusy(false);
      return;
    }
    const mine = ++asked.current;
    setBusy(true);
    const t = setTimeout(() => {
      api
        .search(q, onlyGoal && goal ? goal.slug : null)
        .then((r) => {
          if (asked.current !== mine) return;
          setFound({ hits: r.hits, by: r.by, q });
          setStatus(r.status);
          setError(null);
        })
        .catch((e) => asked.current === mine && setError((e as Error).message))
        .finally(() => asked.current === mine && setBusy(false));
    }, 300);
    return () => clearTimeout(t);
  }, [query, onlyGoal, goal?.slug]);

  // While passages are still being read by the model, show how far it is.
  useEffect(() => {
    if (!status || status.pending === 0 || status.problem) return;
    const t = setTimeout(() => void api.searchStatus().then(setStatus).catch(() => {}), 2500);
    return () => clearTimeout(t);
  }, [status]);

  return (
    <section className="page search">
      <div className="page-head">
        <h1>Search</h1>
        <p className="muted">Find a passage in the articles you saved and the notes you wrote, by what it means. It runs on this computer: nothing is sent anywhere, and it costs nothing.</p>
      </div>
      <div className="panel search-box">
        <input ref={input} type="search" value={query} maxLength={500} placeholder="e.g. where did I read about one-sided limits?" aria-label="Search your resources and notes" onChange={(e) => setQuery(e.target.value)} />
        {goal && (
          <label className="note-switch">
            <input type="checkbox" checked={onlyGoal} onChange={(e) => setOnlyGoal(e.target.checked)} />
            <span>Only "{goal.statement}" and general notes</span>
          </label>
        )}
        {status?.problem ? (
          <p className="hint" role="status">Search by meaning isn't available right now ({status.problem}) Results match your words instead.</p>
        ) : status && status.pending > 0 ? (
          <p className="hint" role="status">Reading what you saved: {(status.passages - status.pending).toLocaleString()} of {status.passages.toLocaleString()} passages ready. The rest are found by their words until then.</p>
        ) : status && status.passages === 0 ? (
          <p className="hint">Nothing to search yet. Save an article in a goal's Resources, or write a note.</p>
        ) : null}
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      {found && (
        <div className="search-results" aria-live="polite" aria-busy={busy}>
          {found.hits.length === 0 ? (
            <p className="muted">Nothing you saved or wrote is close to that.</p>
          ) : (
            <ul className="note-list">
              {found.hits.map((h, i) => (
                <li key={`${h.kind}-${h.id}-${i}`}>
                  <button type="button" onClick={() => (h.kind === "resource" ? onRead(h.id, h.passage) : h.notebookId && onNote(h.notebookId, h.id))}>
                    <span className="search-meta">
                      <span className="tag">{h.kind === "resource" ? "Article" : "Note"}</span>
                      <span className="note-name">{h.title}</span>
                      {h.by === "words" ? <span className="hint">matches your words</span> : h.score < 0.35 ? <span className="hint">loosely related</span> : null}
                    </span>
                    {h.where && <span className="hint">{h.kind === "resource" ? `Section: ${h.where}` : h.where}</span>}
                    <span className="search-passage">{snippet(h.passage)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
