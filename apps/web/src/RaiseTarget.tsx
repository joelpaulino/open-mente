import { useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import type { Estimate, ExtensionView, Goal, GoalInput, LowerSuggestion, PlanProgress } from "./api.ts";
import { CostHint } from "./CostEstimate.tsx";
import { ActionCost, useActionEstimates } from "./CostEstimate.tsx";
import { FitBanner, progressText } from "./PlanBuilder.tsx";
import { InlineText } from "./MathText.tsx";

type Level = GoalInput["targetLevel"];
const LEVELS: { value: Level; label: string; hint: string }[] = [
  { value: "familiar", label: "Familiar", hint: "Follow explanations and recognize the key ideas" },
  { value: "working", label: "Working", hint: "Handle standard questions and tasks" },
  { value: "proficient", label: "Proficient", hint: "Apply it to situations you haven't seen" },
  { value: "expert", label: "Expert", hint: "Teach it and go beyond the standard material" },
];
/** A research space names the same four levels by how deeply the material is understood (RS1). */
const DEPTHS: typeof LEVELS = [
  { value: "familiar", label: "Gist", hint: "Say what it is and why it matters" },
  { value: "working", label: "Conversational", hint: "Explain it to a colleague and follow a discussion about it" },
  { value: "proficient", label: "Working", hint: "Reproduce its argument and read its formulas and results" },
  { value: "expert", label: "Expert", hint: "Critique it, build on it, and place it among related work" },
];

/** What a level is called for this goal: a research space names its levels as depths. */
export const levelLabel = (goal: Pick<Goal, "space">, l: Level) => (goal.space ? DEPTHS : LEVELS).find((x) => x.value === l)?.label ?? l;

/**
 * Change the target of a goal whose roadmap has started. Raising it (G2a, DESIGN D46): the planner
 * proposes only what the higher level adds; the learner reviews it, and approving appends it.
 * Lowering it (G2b, D47): the planner suggests what the lower level doesn't need; the learner
 * confirms, and those concepts become optional. Either way, nothing done so far is lost.
 */
export function RaiseTarget({ goal, pending, onApproved, onChanged }: { goal: Goal; pending: ExtensionView | null; onApproved: () => void; onChanged: () => void }) {
  // In a space the choice is a depth, and it's called that.
  const levels = goal.space ? DEPTHS : LEVELS;
  const labelOf = (l: Level) => levelLabel(goal, l);
  const at = LEVELS.findIndex((l) => l.value === goal.targetLevel);
  const higher = LEVELS.slice(at + 1);
  const lowering = (l: Level | null) => !!l && LEVELS.findIndex((x) => x.value === l) < at;
  const [level, setLevel] = useState<Level | null>(pending?.targetLevel ?? null);
  const [note, setNote] = useState(pending?.targetNote ?? goal.targetNote ?? "");
  const [proposal, setProposal] = useState<ExtensionView | null>(pending);
  const [feedback, setFeedback] = useState("");
  const [progress, setProgress] = useState<PlanProgress | null>(null);
  const [working, setWorking] = useState<"proposing" | "approving" | "discarding" | "suggesting" | "lowering" | null>(null);
  const [suggestion, setSuggestion] = useState<LowerSuggestion | null>(null);
  const [setAside, setSetAside] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const costs = useActionEstimates();

  useEffect(() => {
    api.getEstimate(goal.slug).then((e) => setEstimate(e.plan)).catch(() => setEstimate(null));
    return () => abortRef.current?.abort();
  }, [goal.slug]);

  async function suggest() {
    if (!level) return;
    setWorking("suggesting");
    setError(null);
    try {
      const s = await api.suggestLowering(goal.slug, level, note.trim() || null);
      setSuggestion(s);
      setSetAside(new Set(s.beyond.map((b) => b.conceptId)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(null);
    }
  }

  async function lower() {
    if (!level) return;
    setWorking("lowering");
    setError(null);
    try {
      await api.lowerTarget(goal.slug, level, note.trim() || null, [...setAside]);
      onApproved();
    } catch (e) {
      setError((e as Error).message);
      setWorking(null);
    }
  }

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
          {goal.space ? "Go deeper, to" : "Raise the target to"} {labelOf(proposal.targetLevel)}: {ext.concepts.length} new concept{ext.concepts.length === 1 ? "" : "s"}, about {proposal.addedHours} hours
        </h3>
        <p className="muted">{ext.summary}</p>
        {ext.milestones.map((m) => (
          <div key={m.title} className="raise-milestone">
            <h4>{m.title}</h4>
            <ul className="rubric">
              {m.conceptKeys.map((k) => {
                const c = ext.concepts.find((x) => x.key === k);
                return c ? <li key={k}><strong>{c.title}</strong> · {c.estHours} h — <InlineText text={c.masteryCriteria} /></li> : null;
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
          <ActionCost estimate={costs?.sorting} per="afterwards" />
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
        {estimate && <CostHint estimate={estimate} />}
      </div>
    );
  }

  if (suggestion && level) {
    return (
      <div className="panel raise-target">
        <h3>{goal.space ? "Go back to" : "Lower the target to"} {labelOf(level)}</h3>
        <p className="muted">{suggestion.summary}</p>
        {suggestion.beyond.length ? (
          <fieldset className="field">
            <legend>Set these aside as optional. They keep your progress, you can still study them, and raising the target again makes them required.</legend>
            {suggestion.beyond.map((b) => (
              <label key={b.conceptId} className="check">
                <input
                  type="checkbox"
                  checked={setAside.has(b.conceptId)}
                  onChange={(e) => {
                    const next = new Set(setAside);
                    if (e.target.checked) next.add(b.conceptId);
                    else next.delete(b.conceptId);
                    setSetAside(next);
                  }}
                />
                <span>
                  <strong>{b.title}</strong>
                  {b.reason ? ` — ${b.reason}` : ""}
                </span>
              </label>
            ))}
          </fieldset>
        ) : (
          <p className="hint">Everything in your roadmap is still needed at this level; only the target changes.</p>
        )}
        {error && <p className="alert error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="btn" disabled={!!working} onClick={() => void lower()}>
            {working === "lowering" ? "Lowering…" : "Lower the target"}
          </button>
          <button type="button" className="btn ghost" disabled={!!working} onClick={() => setSuggestion(null)}>Back</button>
        </div>
      </div>
    );
  }

  const others = levels.filter((l) => l.value !== goal.targetLevel);
  return (
    <div className="raise-target">
      <p className="hint">
        {goal.space
          ? `You're at ${labelOf(goal.targetLevel)}. Go deeper and your planner proposes what the material still has to give at that depth; go shallower and it suggests what to set aside. You review it before anything changes.`
          : "Change the target: aim higher and your planner proposes what the new level adds; aim lower and it suggests what to set aside. You review it before anything changes."}
      </p>
      <div className="pills" role="radiogroup" aria-label={goal.space ? "Change the depth to" : "Change the target to"}>
        {others.map((l) => (
          <label key={l.value} className={`pill ${level === l.value ? "selected" : ""}`} title={l.hint}>
            <input type="radio" name="retarget" checked={level === l.value} onChange={() => setLevel(l.value)} />
            {l.label}
          </label>
        ))}
      </div>
      {level && (
        <>
          <input value={note} maxLength={500} placeholder="What would prove it? e.g. read ML papers without stalling" onChange={(e) => setNote(e.target.value)} />
          <div className="actions">
            {lowering(level) ? (
              <>
                <button type="button" className="btn secondary" disabled={working === "suggesting"} onClick={() => void suggest()}>
                  {working === "suggesting" ? "Asking your planner…" : "See what to set aside"}
                </button>
                <ActionCost estimate={costs?.lower} />
              </>
            ) : (
              <button type="button" className="btn secondary" onClick={() => void propose(null)}>Propose additions</button>
            )}
            {estimate && !lowering(level) && <CostHint estimate={estimate} />}
          </div>
        </>
      )}
      {error && <p className="alert error" role="alert">{error}</p>}
    </div>
  );
}
