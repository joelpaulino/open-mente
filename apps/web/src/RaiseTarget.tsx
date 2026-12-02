import { useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import type { Estimate, ExtensionView, Goal, GoalInput, PlanProgress } from "./api.ts";
import { costText, modelsText } from "./CostEstimate.tsx";
import { FitBanner, progressText } from "./PlanBuilder.tsx";

type Level = GoalInput["targetLevel"];
const LEVELS: { value: Level; label: string; hint: string }[] = [
  { value: "familiar", label: "Familiar", hint: "Follow explanations and recognize the key ideas" },
  { value: "working", label: "Working", hint: "Handle standard questions and tasks" },
  { value: "proficient", label: "Proficient", hint: "Apply it to situations you haven't seen" },
  { value: "expert", label: "Expert", hint: "Teach it and go beyond the standard material" },
];
const labelOf = (l: Level) => LEVELS.find((x) => x.value === l)?.label ?? l;

/**
 * Raise the target of a goal whose roadmap has started (G2, DESIGN D46). The planner proposes only
 * what the higher level adds; the learner reviews it, and approving appends it and raises the
 * target. Everything already in the roadmap, and all progress on it, stays as it is.
 */
export function RaiseTarget({ goal, pending, onApproved, onChanged }: { goal: Goal; pending: ExtensionView | null; onApproved: () => void; onChanged: () => void }) {
  const higher = LEVELS.slice(LEVELS.findIndex((l) => l.value === goal.targetLevel) + 1);
  const [level, setLevel] = useState<Level | null>(pending?.targetLevel ?? null);
  const [note, setNote] = useState(pending?.targetNote ?? goal.targetNote ?? "");
  const [proposal, setProposal] = useState<ExtensionView | null>(pending);
  const [feedback, setFeedback] = useState("");
  const [progress, setProgress] = useState<PlanProgress | null>(null);
  const [working, setWorking] = useState<"proposing" | "approving" | "discarding" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    api.getEstimate(goal.slug).then((e) => setEstimate(e.plan)).catch(() => setEstimate(null));
    return () => abortRef.current?.abort();
  }, [goal.slug]);

  if (higher.length === 0 && !proposal) return null;

  async function propose(withFeedback: string | null) {
    if (!level) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setWorking("proposing");
    setError(null);
    setProgress(null);
    try {
      await api.extendPlan(goal.slug, { targetLevel: level, targetNote: note.trim() || null, feedback: withFeedback }, (e) => {
        if (e.type === "progress") setProgress(e.progress);
        else if (e.type === "done") {
          setProposal(e.extension);
          setFeedback("");
          onChanged();
        } else setError(e.message);
      }, ctrl.signal);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setWorking(null);
    }
  }

  async function approve() {
    if (!proposal) return;
    setWorking("approving");
    setError(null);
    try {
      await api.approveExtension(goal.slug, proposal.id);
      onApproved();
    } catch (e) {
      setError((e as Error).message);
      setWorking(null);
    }
  }

  async function discard() {
    if (!proposal) return;
    setWorking("discarding");
    setError(null);
    try {
      await api.discardExtension(goal.slug, proposal.id);
      setProposal(null);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(null);
    }
  }

  if (working === "proposing") {
    return (
      <div className="panel raise-target" aria-live="polite">
        <h3>Planning what {labelOf(level!)} adds</h3>
        <p className="muted thinking">{progressText(progress)}</p>
        <p className="hint">Stay on this page until it's ready: leaving it cancels the proposal. Once it's saved, you can review it any time.</p>
        <button type="button" className="btn ghost small" onClick={() => abortRef.current?.abort()}>Cancel</button>
      </div>
    );
  }

  if (proposal) {
    const ext = proposal.extension;
    return (
      <div className="panel raise-target">
        <h3>
          Raise the target to {labelOf(proposal.targetLevel)}: {ext.concepts.length} new concept{ext.concepts.length === 1 ? "" : "s"}, about {proposal.addedHours} hours
        </h3>
        <p className="muted">{ext.summary}</p>
        {ext.milestones.map((m) => (
          <div key={m.title} className="raise-milestone">
            <h4>{m.title}</h4>
            <ul className="rubric">
              {m.conceptKeys.map((k) => {
                const c = ext.concepts.find((x) => x.key === k);
                return c ? <li key={k}><strong>{c.title}</strong> · {c.estHours} h — {c.masteryCriteria}</li> : null;
              })}
            </ul>
            <p className="hint"><strong>Checkpoint:</strong> {m.checkpoint}</p>
          </div>
        ))}
        {ext.capstone && <p className="hint"><strong>New capstone:</strong> {ext.capstone.description}</p>}
        <FitBanner tf={proposal.timeFit} />
        <p className="hint">They're added after your current milestones. Everything you've done so far stays as it is.</p>
        {error && <p className="alert error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="btn" disabled={!!working} onClick={() => void approve()}>
            {working === "approving" ? "Adding…" : `Add them and raise the target`}
          </button>
          <button type="button" className="btn ghost" disabled={!!working} onClick={() => void discard()}>
            {working === "discarding" ? "Discarding…" : "Discard"}
          </button>
        </div>
        <label className="field">
          <span>Or ask for changes <em>optional</em></span>
          <textarea rows={2} value={feedback} maxLength={2000} placeholder="e.g. fewer concepts; more on proofs" onChange={(e) => setFeedback(e.target.value)} />
        </label>
        <button type="button" className="btn secondary small" disabled={!!working || !feedback.trim()} onClick={() => void propose(feedback.trim())}>
          Propose again
        </button>
      </div>
    );
  }

  return (
    <div className="raise-target">
      <p className="hint">Aim higher: your planner proposes what the new level adds, and you review it before anything changes.</p>
      <div className="pills" role="radiogroup" aria-label="Raise the target to">
        {higher.map((l) => (
          <label key={l.value} className={`pill ${level === l.value ? "selected" : ""}`} title={l.hint}>
            <input type="radio" name="raise" checked={level === l.value} onChange={() => setLevel(l.value)} />
            {l.label}
          </label>
        ))}
      </div>
      {level && (
        <>
          <input value={note} maxLength={500} placeholder="What would prove it? e.g. read ML papers without stalling" onChange={(e) => setNote(e.target.value)} />
          <div className="actions">
            <button type="button" className="btn secondary" onClick={() => void propose(null)}>Propose additions</button>
            {estimate && <span className="hint estimate-note" title={modelsText(estimate)}>{costText(estimate)}</span>}
          </div>
        </>
      )}
      {error && <p className="alert error" role="alert">{error}</p>}
    </div>
  );
}
