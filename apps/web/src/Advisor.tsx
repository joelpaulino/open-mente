import { useEffect, useRef, useState, type ReactNode } from "react";
import { LuCompass } from "react-icons/lu";
import * as api from "./api.ts";
import { PanelResizer, panelFitsBesideSidebar, useLessonPanel } from "./LessonPanel.tsx";
import { TutorDrawer, type TutorSend } from "./TutorDrawer.tsx";

/** A goal's name as a GOAL line's title is read. */
const goalName = (s: string) => s.replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim();

/**
 * The advisor beside Home (AD1, AD2): a tutor for planning what to learn, in the strip and docked panel every tutor
 * has. It replies as a tutor does (streamed, math drawn), tuned to design courses and advise on them; a course it
 * proposes comes with Start goal, which calls no model. Its conversation is kept, per learner. Open when Home opens,
 * where the panel fits beside the sidebar.
 */
export function useAdvisor({ goals, onOpenGoal, onGoalStarted }: { goals: { statement: string; slug: string; status: string; space?: unknown }[]; onOpenGoal: (slug: string) => void; onGoalStarted: () => void }): { open: boolean; node: ReactNode; /** Open the panel. */ show: () => void } {
  const [open, setOpen] = useState(panelFitsBesideSidebar);
  const [view, setView] = useState<api.AdvisorView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const panel = useLessonPanel(open);
  // A reply still being written when Home is left is stopped: it would be paid for and thrown away.
  const leaving = useRef(new AbortController());
  useEffect(() => {
    const ctrl = new AbortController();
    leaving.current = ctrl;
    let live = true;
    api.advisor().then((v) => live && setView(v), (e: Error) => live && setError(e.message));
    return () => {
      live = false;
      ctrl.abort();
    };
  }, []);
  const send: TutorSend = (question, onDelta) => api.askAdvisor(question, onDelta, leaving.current.signal);
  // What it proposes and the learner already has (a goal still being studied) offers Open goal: names compared as a
  // GOAL line's are read (spaces and a closing full stop aside), as the gateway compares them.
  const started = goals.filter((g) => g.status !== "done" && !g.space).map((g) => ({ title: goalName(g.statement), slug: g.slug }));
  const node = (
    <>
      <nav className="lesson-rail" aria-label="Tools for this page">
        <button type="button" className={open ? "active" : ""} aria-pressed={open} onClick={() => setOpen(!open)}>
          <LuCompass aria-hidden="true" />
          <span>Advisor</span>
        </button>
      </nav>
      {open && <PanelResizer {...panel} />}
      {open && error && !view && (
        <aside className="tutor" aria-label="Your advisor">
          <p className="error-text" role="alert">{error}</p>
        </aside>
      )}
      {view && (
        <TutorDrawer
          initial={view.messages}
          send={send}
          gradedOption={false}
          title="Your advisor"
          intro={view.ask ? "Tell your advisor what you're curious about, or what you want to be able to do. It asks a few questions, then designs courses that fit; you choose which to start. Ask it for advice on your goals too." : "Connect a model in Settings to talk with your advisor."}
          canAsk={!!view.ask}
          {...(view.ask?.estimate ? { estimate: view.ask.estimate } : {})}
          slug=""
          goalsFrom={{ started, start: (g) => api.startAdvisedGoal(g) }}
          onGoalStarted={onGoalStarted}
          onOpenGoal={onOpenGoal}
          onClear={() => api.clearAdvisor().then(() => {})}
          open={open}
          onClose={() => setOpen(false)}
          quote={null}
          onClearQuote={() => {}}
          onRestoreQuote={() => {}}
        />
      )}
    </>
  );
  const show = () => {
    setOpen(true);
    // Where to type, also when it was already open.
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('aside.tutor[aria-label="Your advisor"] textarea')?.focus());
  };
  return { open, node, show };
}
