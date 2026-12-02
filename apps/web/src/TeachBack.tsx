import { useState } from "react";
import * as api from "./api.ts";
import type { TeachAttempt, TeachState } from "./api.ts";
import { MathText } from "./MathText.tsx";

const pct = (s: number) => `${Math.round(s * 100)}%`;

/**
 * Teach-back (the Feynman technique): explain today's concept to someone below your level, answer
 * the questions a student at that level asks, and see where your explanation is thin — each gap
 * with the place to re-read. Then explain it again. Only your first attempt counts.
 */
export function TeachBack({ sessionId, concept, initial }: { sessionId: string; concept: string; initial: TeachState }) {
  const [attempts, setAttempts] = useState<TeachAttempt[]>(initial.attempts);
  const open = attempts.find((a) => !a.result);
  const graded = attempts.filter((a) => a.result);
  const last = graded.at(-1);
  const [explanation, setExplanation] = useState(open?.explanation ?? "");
  const [answers, setAnswers] = useState<string[]>([]);
  const [again, setAgain] = useState(false);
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
                {a.result!.gaps.map((g) => (
                  <li key={g.gap}>
                    {g.gap}
                    {g.place && <span className="tag">Go back to: {g.place.kind === "lesson" ? "the lesson, “" + g.place.label + "”" : g.place.label}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {a.result!.counted && !a.appeal && i === graded.length - 1 && (
            <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => run("appeal", () => api.teachAppeal(sessionId))}>
              {busy === "appeal" ? "Getting a second opinion…" : "This grade looks wrong"}
            </button>
          )}
        </div>
      ))}

      {open && (
        <div className="teach-questions">
          <h3>Your student asks</h3>
          {open.questions.map((q, i) => (
            <label key={q} className="field">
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
          <div className="actions">
            <button
              type="button"
              className="btn"
              disabled={!!busy || explanation.trim().length < 20}
              onClick={() => run("explain", () => api.teachExplain(sessionId, explanation.trim()), () => setAgain(false))}
            >
              {busy === "explain" ? "Your student is reading…" : last ? "Explain it again" : "Explain it"}
            </button>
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
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  );
}
