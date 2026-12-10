import { useEffect, useState, type ReactNode } from "react";
import { ConfirmButton } from "./Confirm.tsx";
import * as api from "./api.ts";
import { CostHint, RoadmapCost, useGoalEstimate } from "./CostEstimate.tsx";
import { ActionCost, useActionEstimates } from "./CostEstimate.tsx";
import { FileTextButton } from "./FileTextButton.tsx";
import { useJobs } from "./jobs.tsx";
import type { Goal, GoalSummary, PlanProgress, PlanView, TimeFit } from "./api.ts";
import { InlineText } from "./MathText.tsx";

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

/** A plan's time fit in a line. */
export const fitHeadline = (tf: TimeFit): string =>
  ({
    no_deadline: `About ${tf.weeks} weeks at ${tf.weeklyHours} h/week: done around ${formatDate(tf.projectedFinish)}`,
    on_track: `Fits before ${formatDate(tf.deadline!)}`,
    tight: `Tight for ${formatDate(tf.deadline!)}`,
    infeasible: `Doesn't fit before ${formatDate(tf.deadline!)}`,
  })[tf.fit];

/** Plain-language verdict on whether the roadmap fits, with one-click fixes. */
export function FitBanner({ tf, approved = false, actions, bare = false }: { tf: TimeFit; approved?: boolean; actions?: FitActionsProps; /** Under a line that already says the headline (the goal page's plan facts): the detail and the actions only. */ bare?: boolean }) {
  const costs = useActionEstimates();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tone = tf.fit === "infeasible" ? "error" : tf.fit === "tight" ? "warn" : "ok";
  const headline = fitHeadline(tf);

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
    <div className={bare ? "fit bare" : `fit ${tone}`} role={tone === "error" && !bare ? "alert" : undefined}>
      {!bare && <strong>{headline}</strong>}
      <span>
        {tf.totalHours} h total ({tf.studyHours} h of study plus practice and reviews), finishing around {formatDate(tf.projectedFinish)}.
        {tf.fit === "infeasible" &&
          (approved
            ? ` To finish on time you'd need about ${tf.requiredWeeklyHours} h/week. Your tutor will prioritize what's tested most.`
            : ` You'd need about ${tf.requiredWeeklyHours} h/week, or a narrower plan.`)}
        {tf.fit === "tight" && " There's little room for missed lessons."}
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
            <span className="muted">{m.conceptKeys.reduce((s, k) => s + (byKey.get(k)?.sameAs ? 0 : (byKey.get(k)?.estHours ?? 0)), 0)} h</span>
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
                      {c.sameAs && <span className="badge soft" title="One concept, studied once: it is taught in your other goal and counts here when it is mastered there">In another goal</span>}
                      {c.coveredBy && <span className="badge soft" title="A goal you already have covers this topic: it is studied there, and counts here when that goal's roadmap is mastered">Covered by your goal</span>}
                    </div>
                    {/* Another goal of yours already teaches this (D93): it isn't planned again here. */}
                    {c.sameAs && <div className="hint">Studied in "{c.sameAs.goal}", as "{c.sameAs.title}". After you approve, its row's menu has <em>Study it here instead</em>.</div>}
                    <div className="hint"><InlineText text={c.masteryCriteria} /></div>
                    {c.anchorRef && <div className="hint">Syllabus: {c.anchorRef}</div>}
                  </div>
                  <div className="concept-meta">
                    <span className="badge muted">{PACK_LABEL[c.pack] ?? c.pack}</span>
                    <span className="hint">{c.sameAs ? "no hours here" : `${c.estHours} h`}</span>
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
  /** Shown in place of "Next: build your roadmap" while there is no draft (a research space's own start). */
  start?: ReactNode;
}

/** Build, review and approve a goal's roadmap (DESIGN §8.2). */
export function PlanBuilder({ summary, onChanged, onEditStudyTimes, start }: Props) {
  const { goal } = summary;
  const [plan, setPlan] = useState<PlanView | null>(summary.plan?.status === "draft" ? summary.plan : null);
  // A settings change recomputes the draft's time fit on the server; pick it up.
  useEffect(() => {
    if (summary.plan?.status !== "draft") return;
    // A new draft answers the changes that were asked for; until then (a cancel, a failure) they stay typed.
    if (summary.plan.id !== plan?.id) setFeedback("");
    setPlan(summary.plan);
  }, [summary.plan]);
  const [error, setError] = useState<{ message: string; problems?: string[] } | null>(null);
  const estimate = useGoalEstimate(goal.slug, `${plan?.id}:${summary.plan?.plan.timeFit.totalHours}`);
  const costs = useActionEstimates();
  const [feedback, setFeedback] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [approving, setApproving] = useState(false);
  const [sourceText, setSourceText] = useState("");
  const [hasSource, setHasSource] = useState(summary.sources.length > 0);
  const anchored = goal.kind === "course" || goal.kind === "exam";

  // Building happens in the background (D59): the app's shell runs it and shows the toast; the draft
  // appears here when it's done. One job at a time, so the buttons wait while one is running.
  const jobs = useJobs();
  const building = jobs.job?.state === "running" && jobs.job.kind === "plan" && jobs.job.slug === goal.slug;
  const otherJob = jobs.job?.state === "running" && !building;
  function generate(withFeedback: string | null) {
    setError(null);
    const source = anchored && sourceText.trim().length >= 20 ? sourceText.trim() : null;
    // Not started (something else is running; the toast says so): keep what was typed.
    if (!jobs.buildPlan({ slug: goal.slug, statement: goal.statement, kind: goal.kind }, withFeedback, source)) return;
    if (source) {
      setHasSource(true);
      setSourceText("");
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

  async function reject() {
    if (!plan) return;
    setRejecting(true);
    setError(null);
    try {
      await api.rejectPlan(goal.slug, plan.id);
      setPlan(null);
      setFeedback("");
      onChanged();
    } catch (e) {
      setError({ message: (e as Error).message });
    } finally {
      setRejecting(false);
    }
  }

  if (building) {
    return (
      <div className="panel next working" aria-live="polite">
        <div>
          <h2>{plan ? "Redoing your roadmap" : goal.space ? "Planning your path through the material" : "Building your roadmap"}</h2>
          <p className="muted thinking">{jobs.job!.stage}</p>
          <p className="hint">It's being built in the background: you can keep using the app, and the draft will be here when it's ready. Cancel it from the note in the corner.</p>
        </div>
      </div>
    );
  }

  return (
    <>
      {!plan && start}
      {!plan && !start && (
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
            <button type="button" className="btn" disabled={otherJob} title={otherJob ? "One at a time: something else is being prepared" : undefined} onClick={() => generate(null)}>Build my roadmap</button>
            {estimate && <CostHint estimate={estimate.plan} />}
          </div>
        </div>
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
                <code>{plan.plan.model}</code>. Approve it, ask for changes below, or reject it.
              </p>
              <RoadmapCost estimate={estimate} />
            </div>
            <div className="cta">
              <button type="button" className="btn" disabled={approving || rejecting} onClick={() => void approve()}>
                {approving ? "Approving…" : "Approve roadmap"}
              </button>
              <ActionCost estimate={costs?.sorting} per="afterwards" />
              {/* Not this one: the draft is put aside and the page is back to "Build my roadmap". Nothing is spent. */}
              <ConfirmButton className="btn ghost small" ask="Reject this draft?" yes="Reject it" disabled={approving || rejecting} onConfirm={() => void reject()}>
                Reject draft
              </ConfirmButton>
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
              onNarrow: (feedback) => generate(feedback),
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
              <button type="button" className="btn secondary" disabled={otherJob} onClick={() => generate(feedback.trim() || null)}>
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
