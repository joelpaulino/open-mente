import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { FinishedLesson, PastLessonView } from "./api.ts";
import { InlineText, MathText } from "./MathText.tsx";
import { LessonView } from "./Session.tsx";

const dayOf = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");
/** The day and time: two lessons finished on one day are told apart. */
const whenOf = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");

/**
 * A finished lesson, read again as it was taken (LS1): its explanation and worked examples, and the check
 * questions with the answers given. Nothing is written again and no model is asked: reading it is free.
 */
export function PastLesson({ sessionId, backTo = null, onBack, onOpen }: { sessionId: string; /** Where Back goes, when not the lesson's goal. */ backTo?: string | null; onBack: () => void; /** Another lesson on the same concept. */ onOpen: (sessionId: string) => void }) {
  const [view, setView] = useState<PastLessonView | null>(null);
  const [others, setOthers] = useState<FinishedLesson[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .getPastLesson(sessionId)
      .then((v) => {
        if (!live) return;
        setView(v);
        const concept = v.session.blueprint.focus?.conceptId;
        void api
          .getFinishedLessons(v.goal.slug)
          .then((r) => live && setOthers(r.lessons.filter((l) => l.conceptId === concept)))
          .catch(() => {});
      })
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [sessionId]);

  if (error)
    return (
      <section className="past-lesson">
        <button type="button" className="link back" onClick={onBack}>← Back</button>
        <p className="error-text" role="alert">{error}</p>
      </section>
    );
  if (!view) return <p className="muted thinking">Opening the lesson</p>;

  const s = view.session;
  const lesson = s.lesson!;
  // The answer that counts for each question: the latest one given.
  const answered = new Map(s.progress.checks.map((c) => [c.index, c]));
  return (
    <section className="past-lesson">
      <button type="button" className="link back" onClick={onBack}>← {backTo ?? view.goal.statement}</button>
      <h1>{s.blueprint.focus?.title ?? lesson.title}</h1>
      <p className="muted past-lesson-meta">
        The lesson you took{view.endedAt ? ` on ${dayOf(view.endedAt)}` : ""}, as it was. Reading it again is free: nothing is written again.
      </p>
      {others.length > 1 && (
        <label className="past-lesson-pick">
          <span className="muted">Lessons on this concept</span>{" "}
          <select value={sessionId} onChange={(e) => onOpen(e.target.value)}>
            {others.map((l, i) => (
              <option key={l.id} value={l.id}>
                {whenOf(l.endedAt)}{i === 0 ? " (latest)" : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      <LessonView lesson={lesson} sources={s.sources ?? []} reading={s.reading ?? null} band={s.band ?? null} />
      {lesson.checkQuestions.length > 0 && (
        <section className="page past-checks">
          <h2>Check</h2>
          <ol className="past-check-list">
            {lesson.checkQuestions.map((q, i) => {
              const a = answered.get(i);
              return (
                <li key={i} className="past-check">
                  <MathText text={q.question} />
                  {q.options && (
                    <ul className="past-options">
                      {q.options.map((o, k) => (
                        <li key={k} className={k === q.correctIndex ? "right" : a && String(k) === a.answer ? "picked" : ""}>
                          <InlineText text={o} />
                          {k === q.correctIndex && <span className="muted"> (the answer)</span>}
                          {a && String(k) === a.answer && <span className="muted"> (yours)</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {a ? (
                    <div className="past-answer">
                      {!q.options && (
                        <div className="past-line">
                          <span className="muted">Your answer</span>
                          <MathText text={a.answer} />
                        </div>
                      )}
                      <div className="past-line">
                        <span className="muted">{Math.round(a.score * 100)}%</span>
                        {a.feedback && <MathText text={a.feedback} />}
                      </div>
                      {q.answer && (
                        <div className="past-line">
                          <span className="muted">The answer</span>
                          <MathText text={q.answer} />
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="hint">Not answered.</p>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </section>
  );
}
