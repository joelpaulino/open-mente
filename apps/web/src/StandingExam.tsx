import { useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import type { PracticeItem, StandingExamView } from "./api.ts";
import { CostHint } from "./CostEstimate.tsx";
import type { Estimate } from "./api.ts";
import { ItemCard } from "./Practice.tsx";

export type StandingExamStart = { id: string } | { subfieldId: string; subfieldName: string; rungName: string; originalWork: boolean; estimate?: Estimate | null };

const pct = (s: number) => `${Math.round(s * 100)}%`;

function Countdown({ deadline, onExpired }: { deadline: string; onExpired: () => void }) {
  const [left, setLeft] = useState(() => new Date(deadline).getTime() - Date.now());
  const fired = useRef(false);
  useEffect(() => {
    const t = setInterval(() => setLeft(new Date(deadline).getTime() - Date.now()), 1000);
    return () => clearInterval(t);
  }, [deadline]);
  useEffect(() => {
    if (left <= 0 && !fired.current) {
      fired.current = true;
      onExpired();
    }
  }, [left, onExpired]);
  const s = Math.max(0, Math.round(left / 1000));
  // Original work has days, an exam has minutes.
  const text = s >= 172_800 ? `${Math.floor(s / 86_400)} days` : s >= 7200 ? `${Math.floor(s / 3600)} hours` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  return (
    <span className={`badge ${s < 120 ? "accent" : "muted"}`} role="timer" aria-live="off">
      {text} left
    </span>
  );
}

/**
 * A standing exam (K3): confirms a rung. Mixed across your goals in the subfield, timed and
 * closed-book; one answer each, no hints. Open answers get a second opinion once it's finished.
 */
export function StandingExam({ start, onExit }: { start: StandingExamStart; onExit: () => void }) {
  const [exam, setExam] = useState<StandingExamView | null>(null);
  const [progress, setProgress] = useState<{ concept: string; done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pledge, setPledge] = useState(false);
  const [go, setGo] = useState("id" in start);

  useEffect(() => {
    if ("id" in start) {
      api.getStandingExam(start.id).then(setExam).catch((e: Error) => setError(e.message));
      return;
    }
    if (!go) return;
    const ctrl = new AbortController();
    void api
      .createStandingExam(start.subfieldId, (e) => {
        if (e.type === "progress") setProgress(e);
        else if (e.type === "done") setExam(e.exam);
        else if (e.type === "error") setError(e.message);
        else setError("This exam was replaced by a newer one.");
      }, ctrl.signal)
      .catch((e: Error) => e.name !== "AbortError" && setError(e.message));
    return () => ctrl.abort();
  }, [start, go]);

  // Being scored (after a reload or a crash retry): check back until it's done.
  const grading = exam?.status === "grading";
  useEffect(() => {
    if (!grading || !exam) return;
    const t = setInterval(() => void api.getStandingExam(exam.id).then(setExam).catch(() => {}), 2000);
    return () => clearInterval(t);
  }, [grading, exam?.id]);

  const items = exam?.items ?? [];
  const answered = items.filter((i) => i.attempts.some((t) => t.kind === "answer")).length;
  const subfield = exam?.subfieldName ?? ("subfieldName" in start ? start.subfieldName : "");
  const rung = exam?.rungName ?? ("rungName" in start ? start.rungName : "");
  const original = exam ? exam.kind === "original_work" : "originalWork" in start && start.originalWork;

  async function finish() {
    if (!exam || busy) return;
    setBusy(true);
    setError(null);
    try {
      setExam(await api.finishStandingExam(exam.id));
      window.scrollTo(0, 0);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page assessment">
      <div className="page-head">
        <div className="head-row">
          <button type="button" className="btn ghost small" onClick={onExit}>← Standing</button>
          {exam?.status === "open" && (
            <span className="row-end">
              {exam.deadline && <Countdown deadline={exam.deadline} onExpired={() => void finish()} />}
              {!original && <span className="badge muted">{answered} of {items.length} answered</span>}
              <button type="button" className="btn ghost small" onClick={() => void api.abandonStandingExam(exam.id).then(onExit, (e: Error) => setError(e.message))} title="Your answers won't count">
                Leave without finishing
              </button>
            </span>
          )}
        </div>
        <h1>{original ? "Original work" : "Standing exam"}: {rung} in {subfield}</h1>
        {exam?.status !== "done" && (
          <p className="lede">
            {original
              ? `The ${rung} rung is confirmed only by original work: one open problem in ${subfield} that can't be looked up. You have a week; hand in your own work once. It is read twice (by a second model when you have one connected), and the lower grade stands: 80% confirms the rung.`
              : `Questions from across your goals in ${subfield}, mostly at this rung. Timed and closed-book: one answer each, no hints. Pass with 80% and the rung is examined. Answers graded by a model get a second opinion when you finish.`}
          </p>
        )}
      </div>

      {error && <p className="alert error" role="alert">{error}</p>}

      {!go && !error && (
        <div className="panel next">
          <div>
            <label className="check">
              <input type="checkbox" checked={pledge} onChange={(e) => setPledge(e.target.checked)} />
              <span>{original ? "This will be my own work: no other people or AI tools will do it for me." : "I'll answer on my own, without notes, other people, or other AI tools."}</span>
            </label>
            <p className="hint">{original ? "You can leave and come back; the problem stays open for a week." : "The clock starts when the questions are ready. Unanswered questions count as wrong."}</p>
          </div>
          <div className="cta">
            <button type="button" className="btn" disabled={!pledge} onClick={() => setGo(true)}>Start</button>
            {"subfieldId" in start && start.estimate && <CostHint estimate={start.estimate} />}
          </div>
        </div>
      )}

      {go && !exam && !error && (
        <div className="panel" aria-live="polite">
          <p className="muted thinking">{original ? "Writing an open problem" : progress ? `Writing a question on ${progress.concept} (${progress.done + 1} of ${progress.total})` : "Choosing what to ask"}</p>
          {!original && <p className="hint">Every question is checked before you see it.</p>}
        </div>
      )}

      {exam?.status === "done" && exam.result && (
        <div className="panel result">
          <h2>{exam.result.passed ? `Passed with ${pct(exam.score ?? 0)}: ${rung} in ${subfield} is examined.` : `${pct(exam.score ?? 0)}: not passed yet.`}</h2>
          <ul className="result-bars">
            {exam.result.concepts.map((c) => (
              <li key={c.conceptId}>
                <span>{c.title}</span>
                <span className="usage-bar" aria-hidden="true"><span style={{ width: `${Math.max(2, c.score * 100)}%` }} /></span>
                <span className="num">{c.answered ? pct(c.score) : "unanswered"}</span>
              </li>
            ))}
          </ul>
          <p className="muted">
            {exam.result.secondOpinions > 0 && `${exam.result.secondOpinions} answer${exam.result.secondOpinions === 1 ? "" : "s"} got a second opinion. `}
            {exam.result.late > 0 && `${exam.result.late} answer${exam.result.late === 1 ? " was" : "s were"} after the time limit and didn't count. `}
            {exam.result.passed ? "Your standing now says “examined” for this rung." : original ? "The readers' notes are below. You can start a new problem when you're ready." : "Review what you missed, then take it again."}
          </p>
          <div className="actions"><button type="button" className="btn" onClick={onExit}>Back to Standing</button></div>
        </div>
      )}

      {exam?.status === "done" && items.length > 0 && <h2 className="section-title">{original ? "Your work" : "Your answers"}</h2>}
      {exam?.status !== "grading" && !busy && items.map((item: PracticeItem, i) => (
        <ItemCard key={`${item.id}-${exam?.status}`} item={item} n={i + 1} onUpdate={(u) => setExam((s) => (s ? { ...s, items: s.items.map((x) => (x.id === u.id ? u : x)) } : s))} />
      ))}

      {exam?.status === "open" && (
        <div className="panel next">
          <div>
            <h2>{original ? (answered ? "Handed in" : "Not handed in yet") : answered === items.length ? "All answered" : `${items.length - answered} left`}</h2>
            <p className="muted">
              {original
                ? answered
                  ? "Finish to have it read a second time and scored."
                  : "Submit your work above first; then you can finish."
                : answered === items.length
                  ? "Finish to see your result."
                  : "Unanswered questions count as wrong."}
            </p>
          </div>
          <button type="button" className="btn" disabled={busy || (original && answered === 0)} onClick={() => void finish()}>{busy ? "Scoring…" : "Finish"}</button>
        </div>
      )}
      {exam?.status === "grading" && <p className="muted thinking">Scoring, with second opinions</p>}
    </section>
  );
}
