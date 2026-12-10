import { useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import { ConfirmButton } from "./Confirm.tsx";
import { CostHint } from "./CostEstimate.tsx";
import { InlineText, MathText } from "./MathText.tsx";

/** What a settled proposal says under its changes. */
const SETTLED: Record<Exclude<api.RoadmapProposal["status"], "proposed">, string> = {
  applied: "Applied to your roadmap.",
  discarded: "Put aside: nothing was changed.",
  stale: "Not applied: the roadmap has changed since this was proposed.",
};

/**
 * The tutor on a goal's page (D94), in the panel docked at the right as every tutor is: ask about the plan, or say what should change in the roadmap.
 * A change is proposed first, line by line; nothing changes until "Apply to my roadmap".
 */
export function GoalTutor({ slug, open, onChanged }: { slug: string; /** Its panel is showing. */ open: boolean; onChanged: () => void }) {
  const [view, setView] = useState<api.GoalTutorView | null>(null);
  const [question, setQuestion] = useState("");
  const [waiting, setWaiting] = useState<string | null>(null);
  const [settling, setSettling] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const thread = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    setView(null);
    api.goalTutor(slug).then((v) => current && setView(v), (e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [slug]);
  // The newest turn in sight.
  useEffect(() => {
    thread.current?.scrollTo({ top: thread.current.scrollHeight });
    // (Again when the panel opens: a hidden thread can't be scrolled, and loses its place when hidden.)
  }, [view?.messages.length, waiting, open]);

  const ask = async () => {
    const q = question.trim();
    if (q.length < 2 || waiting) return;
    setWaiting(q);
    setQuestion("");
    setError(null);
    try {
      const turn = await api.askGoalTutor(slug, q);
      setView((v) => (v ? { ...v, messages: [...v.messages, ...turn] } : v));
    } catch (e) {
      setError((e as Error).message);
      setQuestion(q);
    } finally {
      setWaiting(null);
    }
  };
  const settle = async (id: number, what: "apply" | "discard") => {
    setSettling(id);
    setError(null);
    try {
      const message = await api.settleRoadmapProposal(slug, id, what);
      setView((v) => (v ? { ...v, messages: v.messages.map((m) => (m.id === id ? message : m)) } : v));
      if (message.proposal?.status === "applied") onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSettling(null);
    }
  };
  const messages = view?.messages ?? [];

  return (
    <div className="goal-tutor">
      {/* The explanation is for a first look: once there is a conversation, the thread takes its place. */}
      {view && messages.length === 0 && !waiting && <p className="hint">Ask about this plan, or say what should change (add or drop a concept, reorder, rename, mark something you know). Changes are proposed first; nothing changes until you apply them.</p>}
      {/* (Always there, so the question stays at the foot of the panel.) */}
      <div className="goal-tutor-thread tutor-log" ref={thread}>
          {messages.map((m) => (
            <div key={m.id} className={m.role === "user" ? "bubble user" : "bubble assistant"}>
              <MathText text={m.text} />
              {m.couldNot && <p className="hint">No change is proposed: {m.couldNot}</p>}
              {m.proposal && (
                <div className={`roadmap-proposal ${m.proposal.status}`}>
                  <strong>{m.proposal.status === "applied" ? "Changes made" : "Proposed changes"}</strong>
                  <ul>
                    {m.proposal.lines.map((l, i) => <li key={i}><InlineText text={l} /></li>)}
                  </ul>
                  {m.proposal.status === "proposed" ? (
                    <div className="actions">
                      {/* Applying calls no model. */}
                      <button type="button" className="btn small" disabled={settling !== null} onClick={() => void settle(m.id, "apply")}>{settling === m.id ? "Applying…" : "Apply to my roadmap"}</button>
                      <button type="button" className="btn ghost small" disabled={settling !== null} onClick={() => void settle(m.id, "discard")}>Not now</button>
                    </div>
                  ) : (
                    <p className="hint" role="status">{SETTLED[m.proposal.status]}{m.proposal.problem ? ` ${m.proposal.problem} Ask again for a version that fits.` : ""}</p>
                  )}
                </div>
              )}
            </div>
          ))}
          {waiting && (
            <>
              <div className="bubble user">{waiting}</div>
              <p className="hint" role="status">The tutor is answering…</p>
            </>
          )}
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      <form
        className="goal-tutor-ask"
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <input type="text" value={question} maxLength={2000} placeholder="Ask about your plan, or say what to change" aria-label="Your question or request for the tutor" onChange={(e) => setQuestion(e.target.value)} />
        <button type="submit" className="btn" disabled={question.trim().length < 2 || !!waiting || !view?.ask}>Ask</button>
      </form>
      <div className="tutor-ask-row tutor-foot">
        {/* What a question costs, always in sight. */}
        <span className="hint">{view?.ask?.estimate && <CostHint estimate={view.ask.estimate} per="question" />}</span>
        {messages.length > 0 && (
          <ConfirmButton className="link" ask="Clear this conversation? Changes already applied stay." yes="Clear it" onConfirm={() => void api.clearGoalTutor(slug).then(() => setView((v) => (v ? { ...v, messages: [] } : v)), (e: Error) => setError(e.message))}>
            Start over
          </ConfirmButton>
        )}
      </div>
      {view && !view.ask && <p className="hint">Connect a model in Settings to ask.</p>}
    </div>
  );
}
