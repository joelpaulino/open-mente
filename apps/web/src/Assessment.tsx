import { useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import type { AssessmentView, PracticeItem } from "./api.ts";
import { CostHint } from "./CostEstimate.tsx";
import type { Estimate } from "./api.ts";
import { ItemCard } from "./Practice.tsx";

export type AssessmentStart = { id: string } | { kind: "diagnostic" } | { kind: "checkpoint"; milestoneId: string };

const pct = (s: number) => `${Math.round(s * 100)}%`;

/**
 * A starting-point check or a checkpoint exam (M6): questions from the concepts' own packs, answered
 * once each with no hints or solutions; results (and every answer's feedback) when it's finished.
 */
export function Assessment({ slug, goalStatement, start, onExit }: { slug: string; goalStatement: string; start: AssessmentStart; onExit: () => void }) {
  const [a, setA] = useState<AssessmentView | null>(null);
  const [progress, setProgress] = useState<{ concept: string; done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  // A new assessment starts only when the learner says so (with a pledge where required, M6b).
  const [go, setGo] = useState("id" in start);
  const [pledgeRequired, setPledgeRequired] = useState<boolean | null>(null);
  const [startCost, setStartCost] = useState<Estimate | null>(null);
  const [pledge, setPledge] = useState(false);
  useEffect(() => {
    if (!("id" in start))
      api
        .listAssessments(slug)
        .then((r) => {
          setPledgeRequired(r.pledgeRequired);
          // What writing (and grading) these questions takes, as shown on the goal page.
          setStartCost((start.kind === "diagnostic" ? r.estimates?.diagnostic : r.estimates?.checkpoints[start.milestoneId]) ?? null);
        })
        .catch(() => setPledgeRequired(true)); // unsure: ask, rather than hit the server's refusal
  }, [slug, start]);

  useEffect(() => {
    if ("id" in start) {
      api.getAssessment(start.id).then(setA).catch((e: Error) => setError(e.message));
      return;
    }
    if (!go) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    void api
      .createAssessment(slug, { ...(start.kind === "checkpoint" ? { kind: "checkpoint", milestoneId: start.milestoneId } : { kind: "diagnostic" }), pledge }, (e) => {
        if (e.type === "progress") setProgress(e);
        else if (e.type === "done") setA(e.assessment);
        else if (e.type === "error") setError(e.message);
        else if (e.type === "cancelled") setError("This assessment was replaced by a newer one. Go back to the goal to continue that one.");
      }, ctrl.signal)
      .catch((e: Error) => e.name !== "AbortError" && setError(e.message));
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pledge is fixed once started
  }, [slug, start, go]);

  const title = a?.kind === "checkpoint" || ("kind" in start && start.kind === "checkpoint") ? `Checkpoint${a?.milestoneTitle ? `: ${a.milestoneTitle}` : ""}` : "Find your starting point";
  const items = a?.items ?? [];
  const answered = items.filter((i) => i.attempts.some((t) => t.kind === "answer")).length;

  async function finish() {
    if (!a) return;
    setBusy(true);
    setError(null);
    try {
      setA(await api.finishAssessment(a.id));
      setConfirm(false);
      window.scrollTo(0, 0); // the results are at the top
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
          <button type="button" className="btn ghost small" onClick={onExit}>← {goalStatement}</button>
          {a?.status === "open" && (
            <span className="row-end">
              <span className="badge muted">{answered} of {items.length} answered</span>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => void api.abandonAssessment(a.id).then(onExit, (e: Error) => setError(e.message))}
                title="Your answers so far won't count"
              >
                Leave without finishing
              </button>
            </span>
          )}
        </div>
        <h1>{title}</h1>
        {a?.status !== "done" && (
          <p className="lede">
            {a?.kind === "checkpoint" || ("kind" in start && start.kind === "checkpoint")
              ? `${a?.checkpoint ?? "Show what this milestone covered."} Pass with 80%.`
              : "A few questions spread across your roadmap. Concepts you already know are placed out, and your lessons start past them."}{" "}
            One answer each, no hints, and you'll see how you did at the end.
          </p>
        )}
      </div>

      {error && <p className="alert error" role="alert">{error}</p>}

      {!go && !error && (
        <div className="panel next">
          <div>
            {pledgeRequired && (
              <label className="check">
                <input type="checkbox" checked={pledge} onChange={(e) => setPledge(e.target.checked)} />
                <span>I'll answer on my own, without notes, other people, or other AI tools.</span>
              </label>
            )}
            <p className="hint">{pledgeRequired ? "This goal is strict (or its course allows no outside help), so assessments start with this pledge." : "Take it when you have about 10 quiet minutes."}</p>
          </div>
          <div className="cta">
            <button type="button" className="btn" disabled={pledgeRequired === null || (pledgeRequired && !pledge)} onClick={() => setGo(true)}>Start</button>
            {startCost && <CostHint estimate={startCost} />}
          </div>
        </div>
      )}

      {go && !a && !error && (
        <div className="panel" aria-live="polite">
          <p className="muted thinking">{progress ? `Writing questions on ${progress.concept} (${progress.done + 1} of ${progress.total})` : "Choosing what to ask"}</p>
          <p className="hint">Every question is checked before you see it.</p>
        </div>
      )}

      {a?.status === "done" && a.result && (
        <div className="panel result">
          <h2>
            {a.kind === "checkpoint"
              ? a.result.passed
                ? `Passed with ${pct(a.score ?? 0)}.`
                : `${pct(a.score ?? 0)}: not passed yet.`
              : a.result.placed.length
                ? `You placed out of ${a.result.placed.length} concept${a.result.placed.length === 1 ? "" : "s"}.`
                : "You're starting at the beginning."}
          </h2>
          <ul className="result-bars">
            {a.result.concepts.map((c) => (
              <li key={c.conceptId}>
                <span>{c.title}</span>
                <span className="usage-bar" aria-hidden="true"><span style={{ width: `${Math.max(2, c.score * 100)}%` }} /></span>
                <span className="num">{pct(c.score)}{c.answered < c.total ? ` (${c.total - c.answered} unanswered)` : ""}</span>
              </li>
            ))}
          </ul>
          <p className="muted">
            {a.kind === "checkpoint"
              ? a.result.passed
                ? "The next milestone is open."
                : "Your next lessons focus on what you missed. Take it again when you're ready."
              : "Your roadmap now starts at your frontier. Answers and solutions are below."}
          </p>
          <div className="actions"><button type="button" className="btn" onClick={onExit}>Back to goal</button></div>
        </div>
      )}

      {a?.status === "done" && items.length > 0 && <h2 className="section-title">Your answers</h2>}
      {items.map((item: PracticeItem, i) => (
        <ItemCard key={`${item.id}-${a?.status}`} item={item} n={i + 1} onUpdate={(u) => setA((s) => (s ? { ...s, items: s.items.map((x) => (x.id === u.id ? u : x)) } : s))} band={a?.band ?? null} />
      ))}

      {a?.status === "open" && (
        <div className="panel next">
          <div>
            <h2>{answered === items.length ? "All answered" : `${items.length - answered} left`}</h2>
            <p className="muted">{answered === items.length ? "Finish to see your results." : "Unanswered questions count as wrong."}</p>
          </div>
          {confirm || answered === items.length ? (
            <div className="cta">
              <button type="button" className="btn" disabled={busy} onClick={() => void finish()}>{busy ? "Scoring…" : "Finish"}</button>
              {answered < items.length && <button type="button" className="btn ghost small" onClick={() => setConfirm(false)}>Keep answering</button>}
            </div>
          ) : (
            <button type="button" className="btn secondary" onClick={() => setConfirm(true)}>Finish now…</button>
          )}
        </div>
      )}
    </section>
  );
}
