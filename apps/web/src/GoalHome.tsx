import { useState } from "react";
import type { ConceptView, GoalSummary } from "./api.ts";

const STATUS: Record<ConceptView["status"], string> = {
  mastered: "Mastered",
  in_progress: "In progress",
  ready: "Ready to learn",
  locked: "Needs prerequisites",
};

const KIND: Record<GoalSummary["goal"]["kind"], string> = {
  competence: "Competence",
  course: "Course",
  exam: "Exam",
  skill: "Skill practice",
  maintenance: "Maintenance",
};

interface Props {
  summary: GoalSummary;
  primaryModel: string | null;
  onNewGoal: () => void;
  onChangeModel: () => void;
}

/** A goal's home: what's set, where things stand, and where the readable files live. */
export function GoalHome({ summary, primaryModel, onNewGoal, onChangeModel }: Props) {
  const { goal, concepts, dueCards, totalCards, workspace } = summary;
  const [copied, setCopied] = useState(false);
  const mastered = concepts.filter((c) => c.status === "mastered").length;

  return (
    <section className="stack">
      <header>
        <p className="eyebrow">
          {KIND[goal.kind]} · {goal.mode === "strict" ? "Strict" : "Relaxed"} · {goal.weeklyHours} h/week
          {goal.deadline ? ` · by ${goal.deadline}` : ""}
        </p>
        <h1>{goal.statement}</h1>
        {goal.why && <p className="lede">{goal.why}</p>}
      </header>

      <div className="stats">
        <div><strong>{concepts.length ? `${mastered}/${concepts.length}` : "—"}</strong><span>concepts mastered</span></div>
        <div><strong>{dueCards}</strong><span>reviews due</span></div>
        <div><strong>{totalCards}</strong><span>review cards</span></div>
      </div>

      {concepts.length === 0 ? (
        <div className="panel">
          <h2>Your roadmap comes next</h2>
          <p className="muted">
            A short diagnostic will find where you're starting, then your tutor builds a step-by-step plan from there. That arrives in
            the next update.
          </p>
        </div>
      ) : (
        <ol className="concepts">
          {concepts.map((c) => (
            <li key={c.id} className={c.status}>
              <span>{c.title}</span>
              <span className="muted">{STATUS[c.status]}</span>
            </li>
          ))}
        </ol>
      )}

      <div className="panel">
        <h2>Your files</h2>
        <p className="muted">
          Everything about this goal is also kept as plain text you can read: the goal, the plan, your progress, and a daily journal.
        </p>
        <div className="path">
          <code>{workspace}</code>
          <button
            type="button"
            className="secondary"
            onClick={() => void navigator.clipboard.writeText(workspace).then(() => setCopied(true))}
          >
            {copied ? "Copied" : "Copy path"}
          </button>
        </div>
      </div>

      <div className="actions">
        <button type="button" className="secondary" onClick={onNewGoal}>New goal</button>
        <button type="button" className="link" onClick={onChangeModel}>Model: {primaryModel ?? "not set"} · Change</button>
      </div>
    </section>
  );
}
