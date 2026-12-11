import { useEffect, useState } from "react";
import { useAdvisor } from "./Advisor.tsx";
import * as api from "./api.ts";
import type { Goal } from "./api.ts";
import { upNext } from "./conceptRow.ts";
import { CostHint, useGoalEstimate } from "./CostEstimate.tsx";
import { InlineText } from "./MathText.tsx";

type Listed = Goal & { parentSlug?: string | null };

/** A research space, or a topic broken down from one (it belongs with its space). */
export function inSpace(goals: Listed[]): (g: Listed) => boolean {
  const bySlug = new Map(goals.map((g) => [g.slug, g]));
  return (g) => {
    for (let at: Listed | undefined = g, n = 0; at && n < 8; at = at.parentSlug ? bySlug.get(at.parentSlug) : undefined, n++) if (at.space) return true;
    return false;
  };
}

/**
 * Home (HM1): the next lesson in each of the learner's active goals, one card each, to start from here. A goal whose
 * next step is studied in another goal (its sub-goal, or the goal that teaches the same concept) shows no card: that
 * goal has its own. Beside them, the advisor (AD1, AD2) in the docked panel, to plan what to learn next; New goal
 * makes one by hand.
 */
export function Home({ goals, onOpenGoal, onStart, onNewGoal, onGoalStarted }: { goals: Listed[]; onOpenGoal: (slug: string) => void; onStart: (goal: Goal) => void; onNewGoal: () => void; onGoalStarted: () => void }) {
  const space = inSpace(goals);
  const active = goals.filter((g) => g.status === "active" && !space(g));
  const advisor = useAdvisor({ goals, onOpenGoal, onGoalStarted });
  return (
    <section className={`page home workspace ${advisor.open ? "with-tutor" : ""}`}>
      {advisor.node}
      <div className="page-head home-head">
        <div>
          <h1>Up next</h1>
          <p className="lede">The next lesson in each of your goals.</p>
        </div>
        <button type="button" className="btn secondary" onClick={onNewGoal}>New goal</button>
      </div>
      {active.length === 0 ? (
        <p className="muted">No active goals. Plan one with your advisor, or make one with New goal.</p>
      ) : (
        <div className="home-cards">
          {active.map((g) => (
            <NextLesson key={g.id} goal={g} onOpen={() => onOpenGoal(g.slug)} onStart={() => onStart(g)} />
          ))}
        </div>
      )}
    </section>
  );
}

function NextLesson({ goal, onOpen, onStart }: { goal: Goal; onOpen: () => void; onStart: () => void }) {
  const [summary, setSummary] = useState<api.GoalSummary | null | "failed">(null);
  useEffect(() => {
    let live = true;
    api
      .getGoal(goal.slug)
      .then((s) => live && setSummary(s))
      .catch(() => live && setSummary("failed"));
    return () => {
      live = false;
    };
  }, [goal.slug]);
  const estimate = useGoalEstimate(goal.slug, summary);
  if (summary === "failed") return null;
  const required = summary ? summary.concepts.filter((c) => !c.optional) : [];
  const next = upNext(required);
  // Studied in another goal: that goal's card shows it.
  if (next?.subgoal || next?.sameAs) return null;
  const head = (
    <button type="button" className="home-goal" title={goal.statement} onClick={onOpen}>
      {goal.statement}
    </button>
  );
  if (!summary) return <article className="home-card loading" aria-busy="true">{head}</article>;
  // (A roadmap still to approve, or reopened to plan again, has no lesson yet.)
  if (summary.concepts.length === 0 || summary.plan?.status !== "approved") {
    const drafted = summary.plan?.status === "draft";
    return (
      <article className="home-card">
        {head}
        <h2>{drafted ? "Roadmap to approve" : "No roadmap yet"}</h2>
        <p className="muted">{drafted ? "Look it over and approve it on its page." : "Its roadmap is planned on its page, with the cost shown first."}</p>
        <div className="home-cta">
          <button type="button" className="btn secondary" onClick={onOpen}>Open goal</button>
        </div>
      </article>
    );
  }
  if (!next) {
    const mastered = required.length > 0 && required.every((c) => c.status === "mastered");
    return (
      <article className="home-card">
        {head}
        <h2>{mastered ? "Every concept mastered" : "Nothing to start yet"}</h2>
        <p className="muted">{mastered ? "Open it to review or extend it." : "The next concepts wait on a checkpoint."}</p>
        <div className="home-cta">
          <button type="button" className="btn secondary" onClick={onOpen}>Open goal</button>
        </div>
      </article>
    );
  }
  if (next.big) {
    return (
      <article className="home-card">
        {head}
        <h2>{next.title}</h2>
        <p className="muted">A big topic: it gets a roadmap of its own, planned on the goal's page.</p>
        <div className="home-cta">
          <button type="button" className="btn secondary" onClick={onOpen}>Open goal</button>
        </div>
      </article>
    );
  }
  return (
    <article className="home-card">
      {head}
      <h2>{next.title}</h2>
      <p className="muted home-criteria"><InlineText text={next.masteryCriteria} /></p>
      <div className="home-cta">
        <button type="button" className="btn" onClick={onStart}>{next.status === "in_progress" ? "Continue lesson" : "Start lesson"}</button>
        {estimate && <CostHint estimate={estimate.session} per="a lesson" />}
      </div>
    </article>
  );
}
