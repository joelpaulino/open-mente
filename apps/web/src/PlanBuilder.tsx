import { useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import { CostHint, RoadmapCost, useGoalEstimate } from "./CostEstimate.tsx";
import { ActionCost, useActionEstimates } from "./CostEstimate.tsx";
import { FileTextButton } from "./FileTextButton.tsx";
import type { Goal, GoalSummary, PlanProgress, PlanView, TimeFit } from "./api.ts";

const PACK_LABEL: Record<string, string> = {
  math: "Math",
  science: "Science",
  programming: "Programming",
  history: "History",
  writing: "Writing",
  "visual-art": "Visual art",
  general: "General",
};

const formatDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });

export function progressText(p: PlanProgress | null): string {
  if (!p) return "Starting…";
  switch (p.stage) {
    case "thinking":
      return "Thinking about your goal…";
    case "writing":
      return `Writing your roadmap… (${p.chars.toLocaleString()} characters)`;
    case "checking":
      return "Checking the plan…";
    case "repairing":
      return `Fixing ${p.problems.length} problem${p.problems.length === 1 ? "" : "s"} in the draft (try ${p.attempt + 1})…`;
  }
}

/** Matches the gateway's PRACTICE_OVERHEAD: study hours × 1.25 = total hours. */
const PRACTICE_OVERHEAD = 1.25;

export interface FitActionsProps {
  goal: Goal;
  /** Apply a goal settings change (hours, deadline). */
  onApply: (patch: Partial<Pick<Goal, "weeklyHours" | "deadline">>) => Promise<void>;
  /** Regenerate the draft with this instruction (drafts only). */
  onNarrow?: (feedback: string) => void;
  onEditStudyTimes: () => void;
}

/** Plain-language verdict on whether the roadmap fits, with one-click fixes. */
export function FitBanner({ tf, approved = false, actions }: { tf: TimeFit; approved?: boolean; actions?: FitActionsProps }) {
  const costs = useActionEstimates();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tone = tf.fit === "infeasible" ? "error" : tf.fit === "tight" ? "warn" : "ok";
  const headline = {
    no_deadline: `About ${tf.weeks} weeks at ${tf.weeklyHours} h/week: done around ${formatDate(tf.projectedFinish)}`,
    on_track: `Fits before ${formatDate(tf.deadline!)}`,
    tight: `Tight for ${formatDate(tf.deadline!)}`,
    infeasible: `Doesn't fit before ${formatDate(tf.deadline!)}`,
  }[tf.fit];

  const goal = actions?.goal;
  const fixedDate = goal?.kind === "course" || goal?.kind === "exam";
  // Suggest whole or half hours, rounded up so the suggestion really fits.
  const neededHours = tf.requiredWeeklyHours ? Math.ceil(tf.requiredWeeklyHours * 2) / 2 : null;
  const availableStudyHours =
    tf.weeksAvailable !== null ? Math.max(1, Math.floor((tf.weeksAvailable * tf.weeklyHours) / PRACTICE_OVERHEAD)) : null;

  async function run(label: string, fn: () => Promise<void> | void) {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const buttons: { label: string; run: () => Promise<void> | void; cost?: boolean }[] = [];
  if (actions && (tf.fit === "infeasible" || tf.fit === "tight") && neededHours && neededHours > tf.weeklyHours && neededHours <= 80) {
    buttons.push({ label: `Use ${neededHours} h/week`, run: () => actions.onApply({ weeklyHours: neededHours }) });
  }
  if (actions && tf.fit === "infeasible" && !fixedDate) {
    buttons.push({ label: `Move deadline to ${formatDate(tf.projectedFinish)}`, run: () => actions.onApply({ deadline: tf.projectedFinish }) });
  }
  if (actions?.onNarrow && tf.fit === "infeasible" && availableStudyHours) {
    const keep = fixedDate ? ", but keep every syllabus unit and everything the exams test" : "";
    buttons.push({
      label: "Narrow the plan to fit",
      cost: true,
      run: () =>
        actions.onNarrow!(
          `Fit the plan into about ${availableStudyHours} hours of study (what ${tf.weeksAvailable} weeks at ${tf.weeklyHours} h/week allows before practice and reviews). Merge or cut lower-priority concepts${keep}.`,
        ),
    });
  }
  if (actions && tf.overcommitted) {
    buttons.push({ label: "Edit study times", run: actions.onEditStudyTimes });
  }

  return (
    <div className={`fit ${tone}`} role={tone === "error" ? "alert" : undefined}>
      <strong>{headline}</strong>
      <span>
        {tf.totalHours} h total ({tf.studyHours} h of study plus practice and reviews), finishing around {formatDate(tf.projectedFinish)}.
        {tf.fit === "infeasible" &&
          (approved
            ? ` To finish on time you'd need about ${tf.requiredWeeklyHours} h/week. Your tutor will prioritize what's tested most.`
            : ` You'd need about ${tf.requiredWeeklyHours} h/week, or a narrower plan.`)}
        {tf.fit === "tight" && " There's little room for missed sessions."}
        {tf.overcommitted && ` Your study times only add up to ${tf.profileWeeklyHours} h/week, less than this goal's ${tf.weeklyHours} h.`}
      </span>
      {buttons.length > 0 && (
        <div className="fit-actions">
          {buttons.map((b) => (
            <span key={b.label} className="row-end">
              <button type="button" className="btn secondary small" disabled={busy !== null} onClick={() => void run(b.label, b.run)}>
                {busy === b.label ? "Applying…" : b.label}
              </button>
              {b.cost && <ActionCost estimate={costs?.plan} />}
            </span>
          ))}
        </div>
      )}
      {error && <span className="error-text">{error}</span>}
    </div>
  );
}

function DraftReview({ plan, actions }: { plan: PlanView; actions?: FitActionsProps }) {
  const { draft, timeFit } = plan.plan;
  const byKey = new Map(draft.concepts.map((c) => [c.key, c]));
  let n = 0;
  return (
    <div className="page">
      <div className="panel">
        <h2>The plan</h2>
        <p>{draft.summary}</p>
        <FitBanner tf={timeFit} {...(actions ? { actions } : {})} />
      </div>

      {draft.milestones.map((m, i) => (
        <section key={m.title} className="milestone">
          <div className="milestone-head">
            <span className="badge soft">Milestone {i + 1}</span>
            <h2>{m.title}</h2>
            <span className="muted">{m.conceptKeys.reduce((s, k) => s + (byKey.get(k)?.estHours ?? 0), 0)} h</span>
          </div>
          <ol className="concepts">
            {m.conceptKeys.map((k) => {
              const c = byKey.get(k);
              if (!c) return null;
              n++;
              return (
                <li key={k} className="concept-row">
                  <span className="idx">{n}</span>
                  <div>
                    <div className="title">
                      {c.title}
                      {c.enrichment && <span className="badge muted">Extra</span>}
                      {c.big && <span className="badge soft" title="A whole subject in itself: it gets its own roadmap when you reach it">Big topic</span>}
                    </div>
                    <div className="hint">{c.masteryCriteria}</div>
                    {c.anchorRef && <div className="hint">Syllabus: {c.anchorRef}</div>}
                  </div>
                  <div className="concept-meta">
                    <span className="badge muted">{PACK_LABEL[c.pack] ?? c.pack}</span>
                    <span className="hint">{c.estHours} h</span>
                  </div>
                </li>
              );
            })}
          </ol>
          <p className="checkpoint"><strong>Checkpoint:</strong> {m.checkpoint}</p>
        </section>
      ))}

      <div className="panel">
        <h2>Capstone</h2>
        <p>{draft.capstone.description}</p>
        <ul className="rubric">{draft.capstone.rubric.map((r) => <li key={r}>{r}</li>)}</ul>
      </div>

      {draft.assumptions.length > 0 && (
        <div className="panel">
          <h2>Assumptions to check</h2>
          <ul className="rubric">{draft.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

interface Props {
  summary: GoalSummary;
  /** Reload the goal (after approval or a settings change). */
  onChanged: () => void;
  onEditStudyTimes: () => void;
}

/** Build, review and approve a goal's roadmap (DESIGN §8.2). */
export function PlanBuilder({ summary, onChanged, onEditStudyTimes }: Props) {
  const { goal } = summary;
  const [plan, setPlan] = useState<PlanView | null>(summary.plan?.status === "draft" ? summary.plan : null);
  // A settings change recomputes the draft's time fit on the server; pick it up.
  useEffect(() => {
    if (summary.plan?.status === "draft") setPlan(summary.plan);
  }, [summary.plan]);
  const [progress, setProgress] = useState<PlanProgress | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<{ message: string; problems?: string[] } | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const estimate = useGoalEstimate(goal.slug, `${plan?.id}:${summary.plan?.plan.timeFit.totalHours}`);
  const costs = useActionEstimates();
  const [feedback, setFeedback] = useState("");
  const [approving, setApproving] = useState(false);
  const [sourceText, setSourceText] = useState("");
  const [hasSource, setHasSource] = useState(summary.sources.length > 0);
  const abortRef = useRef<AbortController | null>(null);
  const anchored = goal.kind === "course" || goal.kind === "exam";

  useEffect(() => () => abortRef.current?.abort(), []);

  async function generate(withFeedback: string | null) {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setGenerating(true);
    setCancelled(false);
    setError(null);
    setProgress(null);
    try {
      if (anchored && sourceText.trim().length >= 20) {
        await api.setSource(goal.slug, goal.kind === "exam" ? "exam_spec" : "syllabus", sourceText.trim());
        setHasSource(true);
        setSourceText("");
      }
      await api.generatePlan(
        goal.slug,
        withFeedback,
        (e) => {
          if (e.type === "progress") setProgress(e.progress);
          else if (e.type === "done") {
            setPlan(e.plan);
            setFeedback("");
          } else setError({ message: e.message, ...(e.problems ? { problems: e.problems } : {}) });
        },
        ctrl.signal,
      );
    } catch (e) {
      // Cancel closes the request; the gateway aborts the model call and saves nothing.
      if ((e as Error).name === "AbortError") setCancelled(true);
      else setError({ message: (e as Error).message });
    } finally {
      setGenerating(false);
    }
  }

  async function approve() {
    if (!plan) return;
    setApproving(true);
    setError(null);
    try {
      await api.approvePlan(goal.slug, plan.id);
      onChanged();
    } catch (e) {
      setError({ message: (e as Error).message });
      setApproving(false);
    }
  }

  if (generating) {
    return (
      <div className="panel next working" aria-live="polite">
        <div>
          <h2>Building your roadmap</h2>
          <p className="muted thinking">{progressText(progress)}</p>
          <p className="hint">This takes a minute or two with a hosted model, longer with a local one.</p>
        </div>
        <button type="button" className="btn secondary" onClick={() => abortRef.current?.abort()}>Cancel</button>
      </div>
    );
  }

  return (
    <>
      {!plan && (
        <div className={`panel next ${anchored && !hasSource ? "stacked" : ""}`}>
          <div>
            <h2>Next: build your roadmap</h2>
            <p className="muted">
              Your tutor breaks the goal into concepts, orders them so each builds on the last, groups them into milestones with
              checkpoints, and checks the whole thing against your time.
            </p>
            {anchored && !hasSource && (
              <label className="field" style={{ marginTop: 14 }}>
                <span>
                  {goal.kind === "exam" ? "Upload or paste the exam outline" : "Upload or paste your syllabus"} <em>strongly recommended: the plan follows it exactly</em>
                </span>
                <FileTextButton maxChars={60000} onText={(text) => setSourceText(text)} />
                <textarea rows={5} value={sourceText} maxLength={60000} placeholder="Weeks, units, readings, exam dates…" onChange={(e) => setSourceText(e.target.value)} />
              </label>
            )}
            {anchored && hasSource && <p className="hint" style={{ marginTop: 8 }}>✓ Using your {goal.kind === "exam" ? "exam outline" : "syllabus"}.</p>}
          </div>
          <div className="cta">
            <button type="button" className="btn" onClick={() => void generate(null)}>Build my roadmap</button>
            {estimate && <CostHint estimate={estimate.plan} />}
          </div>
        </div>
      )}

      {cancelled && (
        <p className="alert muted-alert" role="status">
          Roadmap {plan ? "redo" : "building"} cancelled. Nothing was saved{plan ? "; your previous draft is still here" : ""}.
        </p>
      )}

      {error && (
        <div className="alert error" role="alert">
          {error.message}
          {error.problems && error.problems.length > 0 && (
            <details style={{ marginTop: 6 }}>
              <summary>What went wrong</summary>
              <ul>{error.problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </details>
          )}
        </div>
      )}

      {plan && (
        <>
          <div className="panel next">
            <div>
              <h2>Review your draft roadmap</h2>
              <p className="muted">
                {plan.plan.draft.concepts.length} concepts in {plan.plan.draft.milestones.length} milestones, planned by{" "}
                <code>{plan.plan.model}</code>. Approve it, or ask for changes.
              </p>
              <RoadmapCost estimate={estimate} />
            </div>
            <div className="cta">
              <button type="button" className="btn" disabled={approving} onClick={() => void approve()}>
                {approving ? "Approving…" : "Approve roadmap"}
              </button>
              <ActionCost estimate={costs?.sorting} per="afterwards" />
            </div>
          </div>
          <DraftReview
            plan={plan}
            actions={{
              goal,
              onApply: async (patch) => {
                await api.updateGoal(goal.slug, patch);
                onChanged();
              },
              onNarrow: (feedback) => void generate(feedback),
              onEditStudyTimes,
            }}
          />
          <div className="panel">
            <h2>Want changes?</h2>
            <textarea
              rows={3}
              value={feedback}
              maxLength={2000}
              placeholder="e.g. Fewer concepts and more practice. Skip proofs. Spend more time on SVD."
              onChange={(e) => setFeedback(e.target.value)}
            />
            <div className="actions">
              <button type="button" className="btn secondary" onClick={() => void generate(feedback.trim() || null)}>
                {feedback.trim() ? "Redo with these changes" : "Try a different draft"}
              </button>
              {estimate && <CostHint estimate={estimate.plan} />}
              <button type="button" className="btn" disabled={approving} onClick={() => void approve()}>
                {approving ? "Approving…" : "Approve roadmap"}
              </button>
              <ActionCost estimate={costs?.sorting} per="afterwards, sorting its concepts into fields" />
            </div>
          </div>
        </>
      )}
    </>
  );
}
