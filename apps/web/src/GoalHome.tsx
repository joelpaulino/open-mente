import { useState } from "react";
import * as api from "./api.ts";
import type { ConceptView, GoalSummary } from "./api.ts";
import { formatTokens, formatUsd } from "./api.ts";
import { costText, RoadmapCost, useGoalEstimate } from "./CostEstimate.tsx";
import { FitBanner, PlanBuilder } from "./PlanBuilder.tsx";

/**
 * A concept's label on the roadmap. Exactly one concept is "Up next" (what a session will teach);
 * other unlocked ones are "Ready". A locked one names what it waits for ("After: Limits"); in relaxed
 * mode, where you may skip ahead, it's a softer "Not yet" with the same hint on hover.
 */
export function conceptLabel(
  c: ConceptView,
  next: ConceptView | undefined,
  byId: Map<string, ConceptView>,
  mode: "relaxed" | "strict",
): { label: string; badge: string; title?: string } {
  if (c.status === "mastered") return { label: "Mastered", badge: "ok" };
  if (c.id === next?.id) return { label: "Up next", badge: "accent" };
  if (c.status === "in_progress") return { label: "In progress", badge: "soft" };
  if (c.status === "ready") return { label: "Ready", badge: "soft" };
  const waiting = c.prereqs.map((id) => byId.get(id)).filter((p): p is ConceptView => !!p && p.status !== "mastered");
  const after = waiting.length ? `After: ${waiting[0]!.title}${waiting.length > 1 ? ` +${waiting.length - 1}` : ""}` : "Not yet";
  const title = waiting.length ? `Comes after ${waiting.map((p) => p.title).join(", ")}` : undefined;
  return mode === "relaxed" ? { label: "Not yet", badge: "muted", ...(title ? { title } : {}) } : { label: after, badge: "muted", ...(title ? { title } : {}) };
}

/** Packs with verified practice (gateway: packs/registry.ts). */
const PRACTICE_PACKS = ["math", "science", "programming"];

const KIND: Record<GoalSummary["goal"]["kind"], string> = {
  competence: "Competence",
  course: "Course",
  exam: "Exam",
  skill: "Skill practice",
  maintenance: "Maintenance",
};

/** "2027-05-14" → "May 14, 2027" (date-only, so format in UTC to avoid day shifts). */
const formatDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });

/** A goal's home: where things stand, what's next, and where the readable files live. */
interface Props {
  summary: GoalSummary;
  onChanged: () => void;
  onEdit: () => void;
  onEditStudyTimes: () => void;
  onPractice: (conceptId: string) => void;
  onSession: () => void;
}

export function GoalHome({ summary, onChanged, onEdit, onEditStudyTimes, onPractice, onSession }: Props) {
  const { goal, concepts, dueCards, totalCards, workspaceDisplay, milestones, plan } = summary;
  const byId = new Map(concepts.map((c) => [c.id, c]));
  const order = new Map(concepts.map((c, i) => [c.id, i + 1]));
  const groups = milestones.length
    ? milestones.map((m) => ({ title: m.title, checkpoint: m.checkpoint, items: m.conceptIds.map((id) => byId.get(id)!).filter(Boolean) }))
    : [{ title: "", checkpoint: "", items: concepts }];
  const [copied, setCopied] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuildError, setRebuildError] = useState<string | null>(null);

  async function rebuild() {
    setRebuilding(true);
    setRebuildError(null);
    try {
      await api.reopenPlan(goal.slug);
      onChanged();
    } catch (e) {
      setRebuildError((e as Error).message);
      setRebuilding(false);
    }
  }
  const estimate = useGoalEstimate(goal.slug, summary);
  const usage = estimate?.spent ?? null;
  const mastered = concepts.filter((c) => c.status === "mastered").length;
  const pct = concepts.length ? Math.round((mastered / concepts.length) * 100) : 0;
  const next = concepts.find((c) => c.status === "in_progress") ?? concepts.find((c) => c.status === "ready");

  async function reveal() {
    setRevealError(null);
    try {
      await api.revealGoal(goal.slug);
    } catch (e) {
      setRevealError((e as Error).message);
    }
  }

  return (
    <section className="page">
      <div className="page-head">
        <div className="head-row">
          <div className="meta">
          <span className="badge soft">{KIND[goal.kind]}</span>
          <span className="badge muted">{goal.mode === "strict" ? "Strict" : "Relaxed"}</span>
          <span className="badge muted">{goal.weeklyHours} h/week</span>
          {goal.deadline && <span className="badge muted">By {formatDate(goal.deadline)}</span>}
          </div>
          <button type="button" className="btn ghost small" onClick={onEdit}>Edit goal</button>
        </div>
        <h1>{goal.statement}</h1>
        {goal.why && <p className="lede">{goal.why}</p>}
      </div>

      {concepts.length === 0 ? (
        <PlanBuilder summary={summary} onChanged={onChanged} onEditStudyTimes={onEditStudyTimes} />
) : (
        <>
          <div className="stats">
            <div className="stat">
              <strong>{pct}%</strong>
              <span>{mastered} of {concepts.length} concepts mastered</span>
              <div className="bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
            </div>
            <div className="stat">
              <strong>{dueCards}</strong>
              <span>{dueCards === 1 ? "review due" : "reviews due"}</span>
            </div>
            <div className="stat">
              <strong>{totalCards}</strong>
              <span>review cards</span>
            </div>
          </div>
          {usage && usage.calls > 0 && (
            <p className="hint usage-inline">
              Model use for this goal so far: {formatTokens(usage.tokens)} tokens
              {usage.unpricedCalls < usage.calls && <> · {formatUsd(usage.costUsd)}{usage.unpricedCalls > 0 ? " + calls without a price" : ""}</>}
            </p>
          )}
          <RoadmapCost estimate={estimate} remaining />

          {next && (
            <div className="panel next">
              <div>
                <h2>Up next: {next.title}</h2>
                <p className="muted">
                  {next.status === "in_progress" ? "Keep going where you left off." : "All of its prerequisites are mastered."} A session is a short
                  warm-up, a lesson, a few questions in your own words, and practice.
                </p>
              </div>
              <div className="cta">
                <button type="button" className="btn" onClick={onSession}>Start session</button>
                {dueCards > 0 && <span className="hint">{dueCards} review{dueCards === 1 ? "" : "s"} due</span>}
                {estimate && <span className="hint">{costText(estimate.session, "a session")}</span>}
              </div>
            </div>
          )}

          {summary.canRebuild && (
            <div className="panel rebuild">
              {confirmRebuild ? (
                <>
                  <p>
                    The roadmap goes back to a draft. You can ask for changes, build a new one, or approve it again. Sessions already prepared for it are
                    removed.
                  </p>
                  <div className="actions">
                    <button type="button" className="btn secondary small" disabled={rebuilding} onClick={() => void rebuild()}>
                      {rebuilding ? "Reopening…" : "Rebuild roadmap"}
                    </button>
                    <button type="button" className="btn ghost small" disabled={rebuilding} onClick={() => setConfirmRebuild(false)}>Keep it</button>
                  </div>
                </>
              ) : (
                <div className="head-row">
                  <p className="muted">Not quite right? You haven't started yet, so you can still change this roadmap.</p>
                  <button type="button" className="btn ghost small" onClick={() => setConfirmRebuild(true)}>Rebuild roadmap…</button>
                </div>
              )}
              {rebuildError && <p className="error-text" role="alert">{rebuildError}</p>}
            </div>
          )}

          {plan?.status === "approved" && (
            <FitBanner
              tf={plan.plan.timeFit}
              approved
              actions={{
                goal,
                onApply: async (patch) => {
                  await api.updateGoal(goal.slug, patch);
                  onChanged();
                },
                onEditStudyTimes,
              }}
            />
          )}

          {groups.map((g, gi) => (
            <section key={g.title || gi} className="milestone">
              {g.title && (
                <div className="milestone-head">
                  <span className="badge soft">Milestone {gi + 1}</span>
                  <h2>{g.title}</h2>
                </div>
              )}
              <ol className="concepts">
                {g.items.map((c) => (
                  <li key={c.id} className={c.status}>
                    <span className="idx">{order.get(c.id)}</span>
                    <span className="title">{c.title}</span>
                    <span className="row-end">
                      {(() => {
                        const l = conceptLabel(c, next, byId, goal.mode);
                        return <span className={`badge ${l.badge} concept-label`} {...(l.title ? { title: l.title } : {})}>{l.label}</span>;
                      })()}
                      {c.pack && PRACTICE_PACKS.includes(c.pack) && (c.status !== "locked" || goal.mode === "relaxed") && (
                        <button type="button" className="btn ghost small" onClick={() => onPractice(c.id)}>Practice</button>
                      )}
                    </span>
                  </li>
                ))}
              </ol>
              {g.checkpoint && <p className="checkpoint"><strong>Checkpoint:</strong> {g.checkpoint}</p>}
            </section>
          ))}
        </>
      )}

      <div className="panel">
        <div>
          <h2>Your files</h2>
          <p className="muted">The goal, your plan, your progress and a daily journal, kept as plain text you can read anytime.</p>
        </div>
        <div className="path">
          <code title={workspaceDisplay}>{workspaceDisplay}</code>
          <button type="button" className="btn secondary small" onClick={() => void reveal()}>Show folder</button>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => void navigator.clipboard.writeText(summary.workspace).then(() => setCopied(true))}
          >
            {copied ? "Copied" : "Copy path"}
          </button>
        </div>
        {revealError && <p className="error-text">{revealError}</p>}
      </div>
    </section>
  );
}
