import { useEffect, useState } from "react";
import { useAdvisor } from "./Advisor.tsx";
import * as api from "./api.ts";
import type { ConceptView, Goal } from "./api.ts";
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

/** The lesson a goal has to start or continue now, if any: its roadmap approved, and its next concept one to study here (not a big topic, nor one studied in another goal). */
export function lessonOf(summary: api.GoalSummary): ConceptView | null {
  if (summary.plan?.status !== "approved") return null;
  const next = upNext(summary.concepts.filter((c) => !c.optional));
  return next && !next.big && !next.subgoal && !next.sameAs ? next : null;
}

/**
 * Home (HM1, HM3): the next lesson of each active course, one card each, to start from here; only courses with a
 * lesson to start or continue have one. With none, an empty state that leads to the advisor or New goal. Beside it,
 * the advisor (AD1, AD2) in the docked panel, to plan what to learn next; New goal makes one by hand.
 */
export function Home({ goals, onOpenGoal, onStart, onNewGoal, onGoalStarted }: { goals: Listed[]; onOpenGoal: (slug: string) => void; onStart: (goal: Goal) => void; onNewGoal: () => void; onGoalStarted: () => void }) {
  const space = inSpace(goals);
  const active = goals.filter((g) => g.status === "active" && !space(g));
  const advisor = useAdvisor({ goals, onOpenGoal, onGoalStarted });
  // Every active course is read first: which have a lesson is known only then, and so is whether there are none.
  const [read, setRead] = useState<{ for: string; cards: { goal: Goal; summary: api.GoalSummary; lesson: ConceptView }[]; failed: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const slugs = active.map((g) => g.slug).join(" ");
  useEffect(() => {
    let live = true;
    void Promise.all(active.map((g) => api.getGoal(g.slug).then((summary) => ({ goal: g, summary }), () => null))).then((all) => {
      if (!live) return;
      setRead({
        for: `${slugs}#${attempt}`,
        cards: all.flatMap((r) => {
          const lesson = r && lessonOf(r.summary);
          return r && lesson ? [{ ...r, lesson }] : [];
        }),
        failed: all.filter((r) => !r).length,
      });
    });
    return () => {
      live = false;
    };
    // (Read again when the courses change, not on every new list of the same ones.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slugs, attempt]);
  const cards = read?.cards ?? null;
  // What is shown was read for another set of courses: the new one is being read.
  const reading = read?.for !== `${slugs}#${attempt}`;
  return (
    <section className={`page home workspace ${advisor.open ? "with-tutor" : ""}`} aria-busy={reading}>
      {advisor.node}
      <div className="page-head home-head">
        <div>
          <h1>Up next</h1>
          <p className="lede">The next lesson in each of your courses.</p>
        </div>
        <button type="button" className="btn secondary" onClick={onNewGoal}>New goal</button>
      </div>
      {/* A course that couldn't be read isn't taken for one with nothing to start. */}
      {!!read?.failed && (
        <p className="error-text" role="alert">
          {read.failed === 1 ? "A course" : `${read.failed} courses`} couldn't be read just now.{" "}
          <button type="button" className="link" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </p>
      )}
      {cards === null ? (
        <p className="hint" role="status">Finding your next lessons…</p>
      ) : cards.length === 0 && read!.failed === active.length && active.length > 0 ? null : cards.length === 0 ? (
        <div className="home-empty">
          <h2>Nothing up next</h2>
          <p className="muted">
            {active.length === 0
              ? "You have no active courses. Talk to your advisor about what you'd like to learn, or make a goal yourself."
              : "None of your courses has a lesson ready: a roadmap to build or approve is on its course's page. Or plan something new with your advisor."}
          </p>
          <div className="home-cta">
            <button type="button" className="btn" onClick={advisor.show}>Talk to your advisor</button>
            <button type="button" className="btn secondary" onClick={onNewGoal}>New goal</button>
          </div>
        </div>
      ) : (
        <div className="home-cards">
          {cards.map((c) => (
            <NextLesson key={c.goal.id} goal={c.goal} summary={c.summary} lesson={c.lesson} onOpen={() => onOpenGoal(c.goal.slug)} onStart={() => onStart(c.goal)} />
          ))}
        </div>
      )}
    </section>
  );
}

function NextLesson({ goal, summary, lesson, onOpen, onStart }: { goal: Goal; summary: api.GoalSummary; lesson: ConceptView; onOpen: () => void; onStart: () => void }) {
  const estimate = useGoalEstimate(goal.slug, summary);
  return (
    <article className="home-card">
      <button type="button" className="home-goal" title={goal.statement} onClick={onOpen}>
        {goal.statement}
      </button>
      <h2>{lesson.title}</h2>
      <p className="muted home-criteria"><InlineText text={lesson.masteryCriteria} /></p>
      <div className="home-cta">
        <button type="button" className="btn" onClick={onStart}>{lesson.status === "in_progress" ? "Continue lesson" : "Start lesson"}</button>
        {estimate && <CostHint estimate={estimate.session} per="a lesson" />}
      </div>
    </article>
  );
}
