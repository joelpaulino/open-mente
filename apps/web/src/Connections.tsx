import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { ConnectionsState, Estimate, LinkQuestion } from "./api.ts";
import { EstimateNote } from "./FeatureUsage.tsx";
import { ActionCost, useActionEstimates } from "./CostEstimate.tsx";
import { MathText } from "./MathText.tsx";

const pct = (s: number) => `${Math.round(s * 100)}%`;
const where = (c: LinkQuestion["a"]) => (c.subfield ? `${c.subfield}` : c.field);

function Pair({ c }: { c: LinkQuestion }) {
  return (
    <span className="pair">
      <strong>{c.a.title}</strong> <span className="muted">({where(c.a)})</span> ↔ <strong>{c.b.title}</strong> <span className="muted">({where(c.b)})</span>
    </span>
  );
}

/**
 * Connection questions (N2): link two things you've mastered. The app picks the pair; the answer
 * is graded against a rubric and kept as evidence for the link only — it never changes your
 * mastery or standing in either concept.
 */
export function Connections() {
  const costs = useActionEstimates();
  const [state, setState] = useState<ConnectionsState | null>(null);
  const [response, setResponse] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The estimate comes with the list only; keep it across answers.
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  useEffect(
    () =>
      void api
        .getConnections()
        .then((s) => {
          setState(s);
          setEstimate(s.estimate ?? null);
        })
        .catch(() => {}),
    [],
  );

  const run = (label: string, p: () => Promise<ConnectionsState>, after?: () => void) => {
    setBusy(label);
    setError(null);
    p()
      .then((s) => {
        setState(s);
        after?.();
      })
      .catch((e: Error) => {
        setError(e.message);
        // Pairs may have been set aside even though the request failed: refresh the count.
        void api.getConnections().then(setState).catch(() => {});
      })
      .finally(() => setBusy(null));
  };

  if (!state || (state.available === 0 && !state.open && state.answered.length === 0)) return null;
  const open = state.open;
  const proven = state.answered.filter((c) => c.proven);
  const latest = state.answered[0];

  return (
    <div className="section connections">
      <h2>Connections</h2>
      <div className="panel">
        <p className="muted">
          Learning is also linking what you know. A connection question pairs two concepts you've mastered, from different subfields or goals. Your answer is kept as proof of the link; it
          never changes your mastery or standing in either concept.
        </p>
        {error && <p className="error-text" role="alert">{error}</p>}

        {open ? (
          <div className="connection open">
            <p><Pair c={open} /></p>
            <MathText text={open.question} className="question" />
            <textarea rows={6} value={response} maxLength={6000} aria-label="Your answer" placeholder="Explain the connection in your own words…" onChange={(e) => setResponse(e.target.value)} />
            <div className="actions">
              <button type="button" className="btn" disabled={!!busy || response.trim().length === 0} onClick={() => run("answer", () => api.answerConnection(open.id, response.trim()), () => setResponse(""))}>
                {busy === "answer" ? "Grading…" : "Submit"}
              </button>
              <ActionCost estimate={costs?.grade} />
              <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => run("skip", () => api.skipConnection(open.id), () => setResponse(""))} title="This pair won't be asked again">
                Skip this pair
              </button>
            </div>
          </div>
        ) : (
          state.available > 0 && (
            <div className="actions">
              <button type="button" className="btn secondary" disabled={!!busy} onClick={() => run("next", api.nextConnection)}>
                {busy === "next" ? "Writing a question…" : latest ? "Another connection question" : "Ask me a connection question"}
              </button>
              <span className="muted">{state.available} pair{state.available === 1 ? "" : "s"} of your mastered concepts to connect</span>
              <EstimateNote estimate={estimate} per="a question" />
            </div>
          )
        )}

        {!open && latest && (
          <div className="connection result">
            <p><Pair c={latest} /></p>
            <MathText text={latest.question} className="question" />
            <p>
              <span className={`badge ${latest.proven ? "ok" : "muted"}`}>{pct(latest.score ?? 0)} · {latest.proven ? "link proven" : "not yet a proven link"}</span>
              {latest.originalScore !== null && <span className="muted"> second opinion (first grade: {pct(latest.originalScore)})</span>}
            </p>
            {latest.feedback && <MathText text={latest.feedback} />}
            {latest.reference && (
              <details>
                <summary>A model answer</summary>
                <MathText text={latest.reference} />
              </details>
            )}
            {latest.appealable && (
              <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => run("appeal", () => api.appealConnection(latest.id))}>
                {busy === "appeal" ? "Asking a second model…" : "This grade looks wrong"}
              </button>
            )}
            {latest.appealable && <ActionCost estimate={costs?.appeal} />}
          </div>
        )}

        {proven.length > 0 && (
          <details className="proven-links" open={proven.length <= 6}>
            <summary>{proven.length} proven link{proven.length === 1 ? "" : "s"}</summary>
            <ul>
              {proven.map((c) => (
                <li key={c.id}><Pair c={c} /> <span className="muted">{pct(c.score ?? 0)}</span></li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>
  );
}
