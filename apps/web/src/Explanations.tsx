import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { KeptExplanation, ReExplainResult } from "./api.ts";
import { ActionCost, useActionEstimates } from "./CostEstimate.tsx";
import { MathText } from "./MathText.tsx";

const pct = (s: number) => `${Math.round(s * 100)}%`;

function ReExplain({ e, onDone }: { e: KeptExplanation; onDone: (list: KeptExplanation[]) => void }) {
  const costs = useActionEstimates();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [out, setOut] = useState<ReExplainResult | null>(null);
  return (
    <div className="reexplain">
      {!out && (
        <>
          <p className="muted">Explain <strong>{e.title}</strong> again from memory, as simply as you can. Your earlier explanation shows once you've written this one.</p>
          <textarea rows={5} value={text} maxLength={6000} aria-label={`Explain ${e.title} from memory`} onChange={(ev) => setText(ev.target.value)} />
          {error && <p className="error-text" role="alert">{error}</p>}
          <div className="actions">
            <button
              type="button"
              className="btn small"
              disabled={busy || text.trim().length < 20}
              onClick={() => {
                setBusy(true);
                setError(null);
                api
                  .reExplain(e.conceptId, text.trim())
                  .then((r) => {
                    setOut(r);
                    onDone(r.explanations);
                  })
                  .catch((err: Error) => setError(err.message))
                  .finally(() => setBusy(false));
              }}
            >
              {busy ? "Grading…" : "Check my explanation"}
            </button>
            <ActionCost estimate={costs?.reexplain} />
          </div>
        </>
      )}
      {out && (
        <>
          <p>
            <span className={`badge ${out.result.score >= 0.8 ? "ok" : "muted"}`}>{pct(out.result.score)}</span>{" "}
            <span className="muted">{out.result.counted ? "counts as today's review of this concept" : "already reviewed today: shown, not counted"}</span>
          </p>
          <MathText text={out.result.feedback} />
          {out.result.gaps.length > 0 && (
            <ul className="teach-gaps">
              {out.result.gaps.map((g, i) => (
                <li key={i}>
                  {g.gap}
                  {g.place && <span className="tag">Go back to: {g.place.label}</span>}
                </li>
              ))}
            </ul>
          )}
          {out.result.jargon.length > 0 && <p><strong>Terms you used without explaining:</strong> {out.result.jargon.join(", ")}</p>}
          <details>
            <summary>Your earlier explanation ({pct(out.previous.score)})</summary>
            <MathText text={out.previous.text} />
          </details>
        </>
      )}
    </div>
  );
}

/**
 * Explanations you keep (F4): your best explanation of each concept, from teach-backs. Explaining
 * one again from memory is a review of that concept; ones you haven't explained for two weeks are
 * marked.
 */
export function Explanations({ slug }: { slug: string }) {
  const [list, setList] = useState<KeptExplanation[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => void api.getExplanations(slug).then((r) => setList(r.explanations)).catch(() => setList([])), [slug]);
  if (!list || list.length === 0) return null;
  const due = list.filter((e) => e.due).length;
  return (
    <div className="panel explanations">
      <div>
        <h2>Your explanations</h2>
        <p className="muted">
          Your best explanation of each concept, in your own words. Explaining one again from memory is a review.
          {due > 0 && ` ${due} ${due === 1 ? "is" : "are"} due: you haven't explained ${due === 1 ? "it" : "them"} for two weeks.`}
        </p>
      </div>
      <ul className="explanation-list">
        {list.map((e) => (
          <li key={e.conceptId}>
            <div className="head-row">
              <span>
                <strong>{e.title}</strong> <span className="badge muted">{pct(e.score)}</span>
                {e.due && <span className="badge accent">due</span>}
              </span>
              <button type="button" className="btn ghost small" onClick={() => setOpen(open === e.conceptId ? null : e.conceptId)}>
                {open === e.conceptId ? "Close" : "Explain it again"}
              </button>
            </div>
            {open === e.conceptId ? (
              <ReExplain e={e} onDone={setList} />
            ) : (
              <details>
                <summary>Read it</summary>
                <MathText text={e.text} />
              </details>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
