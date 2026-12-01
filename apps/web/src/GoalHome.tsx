import { useState } from "react";
import * as api from "./api.ts";
import type { ConceptView, GoalSummary } from "./api.ts";
import { formatTokens, formatUsd } from "./api.ts";
import { costText, RoadmapCost, useGoalEstimate } from "./CostEstimate.tsx";
import { FitBanner, PlanBuilder } from "./PlanBuilder.tsx";

const STATUS: Record<ConceptView["status"], { label: string; badge: string }> = {
  mastered: { label: "Mastered", badge: "ok" },
  in_progress: { label: "In progress", badge: "soft" },
  ready: { label: "Up next", badge: "accent" },
  locked: { label: "Locked", badge: "muted" },
};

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
                      <span className={`badge ${STATUS[c.status].badge}`}>{STATUS[c.status].label}</span>
                      {(c.pack === "math" || c.pack === "science") && (c.status !== "locked" || goal.mode === "relaxed") && (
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
