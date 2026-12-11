import { useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import { ConfirmButton } from "./Confirm.tsx";
import { CostHint } from "./CostEstimate.tsx";
import { MathText } from "./MathText.tsx";

/**
 * The advisor on Home (AD1): talk through what you want to learn, and it proposes goals. A proposed goal
 * is started only with its button, and starting one calls no model: its roadmap is built (and its cost
 * shown) on its own page. "New goal" beside it is the way to make one yourself.
 */
export function Advisor({ onNewGoal, onOpenGoal, onGoalStarted }: { onNewGoal: () => void; onOpenGoal: (slug: string) => void; onGoalStarted: () => void }) {
  const [view, setView] = useState<api.AdvisorView | null>(null);
  const [question, setQuestion] = useState("");
  const [waiting, setWaiting] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const thread = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    api.advisor().then((v) => live && setView(v), (e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, []);
  // The newest turn in sight.
  useEffect(() => {
    thread.current?.scrollTo({ top: thread.current.scrollHeight });
  }, [view?.messages.length, waiting]);

  const ask = async () => {
    const q = question.trim();
    if (q.length < 2 || waiting) return;
    setWaiting(q);
    setQuestion("");
    setError(null);
    try {
      const turn = await api.askAdvisor(q);
      setView((v) => (v ? { ...v, messages: [...v.messages, ...turn] } : v));
    } catch (e) {
      setError((e as Error).message);
      setQuestion(q);
    } finally {
      setWaiting(null);
    }
  };
  const start = async (id: number, index: number) => {
    setStarting(`${id}:${index}`);
    setError(null);
    try {
      const { message } = await api.startAdvisedGoal(id, index);
      setView((v) => (v ? { ...v, messages: v.messages.map((m) => (m.id === id ? message : m)) } : v));
      onGoalStarted();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(null);
    }
  };
  const messages = view?.messages ?? [];

  return (
    <section className="advisor" aria-labelledby="advisor-title">
      <div className="advisor-head">
        <h2 id="advisor-title">Plan what to learn</h2>
        <button type="button" className="btn ghost small" onClick={onNewGoal}>New goal</button>
      </div>
      {view && messages.length === 0 && !waiting && <p className="hint">Tell your advisor what you're curious about, or what you want to be able to do. It asks a few questions and proposes goals that fit; you choose which to start.</p>}
      {(messages.length > 0 || waiting) && (
        <div className="advisor-thread tutor-log" ref={thread}>
          {messages.map((m) => (
            <div key={m.id} className={m.role === "user" ? "bubble user" : "bubble assistant"}>
              <MathText text={m.text} />
              {m.goals.length > 0 && (
                <ul className="tutor-goals" aria-label="Proposed goals">
                  {m.goals.map((g, i) => (
                    <li key={i}>
                      <span>
                        <strong>{g.statement}</strong>
                        {g.why && <span className="hint">{g.why}</span>}
                        <span className="hint">{g.weeklyHours} h a week · {g.targetLevel}</span>
                      </span>
                      {g.startedSlug ? (
                        <button type="button" className="btn ghost small" onClick={() => onOpenGoal(g.startedSlug!)}>Open goal</button>
                      ) : (
                        // Starting calls no model.
                        <button type="button" className="btn small" disabled={starting !== null} onClick={() => void start(m.id, i)}>{starting === `${m.id}:${i}` ? "Starting…" : "Start goal"}</button>
                      )}
                    </li>
                  ))}
                  <li className="hint">Starting a goal is free: it's added to your goals, and nothing is spent until you build its roadmap there.</li>
                </ul>
              )}
            </div>
          ))}
          {waiting && (
            <>
              <div className="bubble user">{waiting}</div>
              <p className="hint" role="status">Your advisor is thinking…</p>
            </>
          )}
        </div>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
      <form
        className="goal-tutor-ask"
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <input type="text" value={question} maxLength={2000} placeholder="What would you like to learn?" aria-label="Your message to the advisor" onChange={(e) => setQuestion(e.target.value)} />
        <button type="submit" className="btn" disabled={question.trim().length < 2 || !!waiting || !view?.ask}>Send</button>
      </form>
      <div className="tutor-ask-row tutor-foot">
        {/* What a message costs, always in sight. */}
        <span className="hint">{view?.ask?.estimate && <CostHint estimate={view.ask.estimate} per="a message" />}</span>
        {/* (Not while a reply is coming: it would bring the conversation back.) */}
        {messages.length > 0 && !waiting && (
          <ConfirmButton className="link" ask="Clear this conversation? Goals you started stay." yes="Clear it" onConfirm={() => void api.clearAdvisor().then(() => setView((v) => (v ? { ...v, messages: [] } : v)), (e: Error) => setError(e.message))}>
            Start over
          </ConfirmButton>
        )}
      </div>
      {view && !view.ask && <p className="hint">Connect a model in Settings to talk with your advisor.</p>}
    </section>
  );
}
