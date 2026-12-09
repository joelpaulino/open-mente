import { useState } from "react";
import { PhoneDraft, usePhotoSubmitted } from "./PhoneLink.tsx";
import * as api from "./api.ts";
import type { TeachAttempt, TeachState } from "./api.ts";
import { ActionCost, useActionEstimates } from "./CostEstimate.tsx";
import { MathText } from "./MathText.tsx";

const pct = (s: number) => `${Math.round(s * 100)}%`;

/**
 * Teach-back (the Feynman technique): explain today's concept to someone below your level, answer
 * the questions a student at that level asks, and see where your explanation is thin — each gap
 * with the place to re-read. Then explain it again. Only your first attempt counts.
 */
export function TeachBack({ sessionId, concept, initial }: { sessionId: string; concept: string; initial: TeachState }) {
  const costs = useActionEstimates();
  const [attempts, setAttempts] = useState<TeachAttempt[]>(initial.attempts);
  const open = attempts.find((a) => !a.result);
  const graded = attempts.filter((a) => a.result);
  const last = graded.at(-1);
  const [explanation, setExplanation] = useState(open?.explanation ?? "");
  const [answers, setAnswers] = useState<string[]>([]);
  const photoSubmitted = usePhotoSubmitted();
  const [again, setAgain] = useState(false);
  // Held here so the simplify result survives while a new attempt is open.
  const [simplify, setSimplify] = useState<api.TeachSimplify | null>(initial.simplify ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = (label: string, p: () => Promise<{ attempts: TeachAttempt[] }>, after?: () => void) => {
    setBusy(label);
    setError(null);
    p()
      .then((r) => {
        setAttempts(r.attempts);
        after?.();
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(null));
  };

  const writing = !open && (!last || again);
  return (
    <div className="panel teach-back">
      <h2>Teach it back</h2>
      <p className="muted">
        Explain <strong>{concept}</strong> to <strong>{initial.audience.label}</strong>, in your own words and as simply as you can. A student at that level will ask about anything that's unclear. Teaching it is
        the quickest way to find what you don't yet understand.
      </p>
      <details className="brief">
        <summary>What a good explanation does</summary>
        <ul className="rubric">{initial.rubric.map((r) => <li key={r}>{r}</li>)}</ul>
      </details>

      {graded.map((a, i) => (
        <div key={i} className="teach-result">
          <p>
            <span className={`badge ${a.result!.score >= 0.8 ? "ok" : "muted"}`}>{pct(a.result!.score)}</span>{" "}
            <span className="muted">
              {a.result!.counted ? "your first attempt (the one that counts)" : "explained again (shown, not counted)"}
              {a.appeal ? ` · second opinion (first grade: ${pct(a.appeal.originalScore)})` : ""}
            </span>
          </p>
          <MathText text={a.result!.feedback} />
          {a.result!.gaps.length > 0 && (
            <>
              <h3>Where it was thin</h3>
              <ul className="teach-gaps">
                {a.result!.gaps.map((g, k) => (
                  <li key={k}>
                    {g.gap}
                    {g.place && <span className="tag">Go back to: {g.place.kind === "lesson" ? "the tutor's explanation, “" + g.place.label + "”" : g.place.label}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {(a.result!.jargon ?? []).length > 0 && (
            <p className="teach-jargon">
              <strong>Terms you used without explaining:</strong> {a.result!.jargon!.join(", ")}
            </p>
          )}
          {a.result!.counted && !a.appeal && (
            <span className="row-end">
              <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => run("appeal", () => api.teachAppeal(sessionId))}>
                {busy === "appeal" ? "Getting a second opinion…" : "This grade looks wrong"}
              </button>
              <ActionCost estimate={costs?.appeal} />
            </span>
          )}
        </div>
      ))}

      {open && (
        <div className="teach-questions">
          <h3>Your student asks</h3>
          {open.questions.map((q, i) => (
            <label key={i} className="field">
              <span>{q}</span>
              <textarea rows={2} value={answers[i] ?? ""} maxLength={2000} onChange={(e) => setAnswers(Object.assign([...answers], { [i]: e.target.value }))} />
            </label>
          ))}
          <div className="actions">
            <button
              type="button"
              className="btn"
              disabled={!!busy}
              onClick={() =>
                run("answer", () => api.teachAnswer(sessionId, open.questions.map((_, i) => (answers[i] ?? "").trim())), () => {
                  setAnswers([]);
                  setAgain(false);
                })
              }
            >
              {busy === "answer" ? "Grading…" : "Answer and get my grade"}
            </button>
            <ActionCost estimate={costs?.teachAnswer} />
          </div>
        </div>
      )}

      {writing && (
        <>
          <textarea
            rows={7}
            value={explanation}
            maxLength={6000}
            aria-label={`Your explanation of ${concept}`}
            placeholder={`Explain it as you would to ${initial.audience.label}: no jargon they wouldn't know, and an example of your own`}
            onChange={(e) => setExplanation(e.target.value)}
          />
          <PhoneDraft k="teach" current={explanation} onUse={setExplanation} />
          <div className="actions">
            <button
              type="button"
              className="btn"
              disabled={!!busy || explanation.trim().length < 20}
              onClick={() =>
                run("explain", () => api.teachExplain(sessionId, explanation.trim()), () => {
                  setAgain(false);
                  // Submitted: a phone photo read into the box is done with (PH10).
                  photoSubmitted("teach");
                })
              }
            >
              {busy === "explain" ? "Your student is reading…" : last ? "Explain it again" : "Explain it"}
            </button>
            <ActionCost estimate={costs?.teach} />
            {!last && <span className="hint">Optional. It counts like the questions above.</span>}
          </div>
        </>
      )}
      {!writing && !open && last && (
        <div className="actions">
          <button type="button" className="btn secondary small" onClick={() => setAgain(true)}>
            {last.result!.gaps.length ? "Re-read, then explain it again" : "Explain it again"}
          </button>
        </div>
      )}
      {last && !open && <Simplify sessionId={sessionId} audience={initial.audience.label} rubric={initial.simplifyRubric ?? []} result={simplify} onResult={setSimplify} />}
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  );
}

/** The last Feynman step: boil it down to three sentences and an analogy. Practice only. */
function Simplify({ sessionId, audience, rubric, result, onResult }: { sessionId: string; audience: string; rubric: string[]; result: api.TeachSimplify | null; onResult: (r: api.TeachSimplify) => void }) {
  const costs = useActionEstimates();
  const [short, setShort] = useState(result?.short ?? "");
  const [analogy, setAnalogy] = useState(result?.analogy ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unchanged = !!result && result.short === short.trim() && result.analogy === analogy.trim();
  return (
    <details className="teach-simplify" open={!!result}>
      <summary>Now simplify it: three sentences and an analogy</summary>
      <p className="muted">If you can't say it in three sentences to {audience}, you don't have the heart of it yet. This step is practice: it's graded and shown, and never counts.</p>
      {rubric.length > 0 && (
        <details className="brief">
          <summary>What a good short version does</summary>
          <ul className="rubric">{rubric.map((r) => <li key={r}>{r}</li>)}</ul>
        </details>
      )}
      <label className="field">
        <span>In three sentences at most</span>
        <textarea rows={3} value={short} maxLength={1200} onChange={(e) => setShort(e.target.value)} />
      </label>
      <label className="field">
        <span>An analogy of your own <em>and where it stops working</em></span>
        <textarea rows={3} value={analogy} maxLength={1200} onChange={(e) => setAnalogy(e.target.value)} />
      </label>
      {result && (
        <p>
          <span className={`badge ${result.score >= 0.8 ? "ok" : "muted"}`}>{pct(result.score)}</span> {result.feedback}
        </p>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="actions">
        <button
          type="button"
          className="btn secondary small"
          disabled={busy || short.trim().length < 10 || analogy.trim().length < 10 || unchanged}
          onClick={() => {
            setBusy(true);
            setError(null);
            api
              .teachSimplify(sessionId, short.trim(), analogy.trim())
              .then((r) => onResult(r.simplify))
              .catch((e: Error) => setError(e.message))
              .finally(() => setBusy(false));
          }}
        >
          {busy ? "Grading…" : result ? "Try a tighter version" : "Check my short version"}
        </button>
        <ActionCost estimate={costs?.simplify} />
      </div>
    </details>
  );
}
