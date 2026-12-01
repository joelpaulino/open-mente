import { useState } from "react";
import * as api from "./api.ts";
import type { ConceptView, GoalSummary } from "./api.ts";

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
export function GoalHome({ summary }: { summary: GoalSummary }) {
  const { goal, concepts, dueCards, totalCards, workspaceDisplay } = summary;
  const [copied, setCopied] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);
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
        <div className="meta">
          <span className="badge soft">{KIND[goal.kind]}</span>
          <span className="badge muted">{goal.mode === "strict" ? "Strict" : "Relaxed"}</span>
          <span className="badge muted">{goal.weeklyHours} h/week</span>
          {goal.deadline && <span className="badge muted">By {formatDate(goal.deadline)}</span>}
        </div>
        <h1>{goal.statement}</h1>
        {goal.why && <p className="lede">{goal.why}</p>}
      </div>

      {concepts.length === 0 ? (
        <div className="panel next">
          <div>
            <h2>Next: find where you're starting</h2>
            <p className="muted">
              A short diagnostic checks what you already know. Then your tutor builds a step-by-step roadmap from there.
            </p>
          </div>
          <div className="cta">
            <button type="button" className="btn" disabled>Start diagnostic</button>
            <span className="hint">Coming soon</span>
          </div>
        </div>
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

          {next && (
            <div className="panel next">
              <div>
                <h2>Up next: {next.title}</h2>
                <p className="muted">{next.status === "in_progress" ? "Keep going where you left off." : "All of its prerequisites are mastered."}</p>
              </div>
              <div className="cta">
                <button type="button" className="btn" disabled>Start session</button>
                <span className="hint">Coming soon</span>
              </div>
            </div>
          )}

          <ol className="concepts">
            {concepts.map((c, i) => (
              <li key={c.id} className={c.status}>
                <span className="idx">{i + 1}</span>
                <span className="title">{c.title}</span>
                <span className={`badge ${STATUS[c.status].badge}`}>{STATUS[c.status].label}</span>
              </li>
            ))}
          </ol>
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
