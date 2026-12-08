import { useEffect, useRef, useState, type ReactNode } from "react";
import { LuMessageCircleQuestion } from "react-icons/lu";
import * as api from "./api.ts";
import { PanelResizer, useLessonPanel } from "./LessonPanel.tsx";
import { TutorDrawer, type TutorSend } from "./TutorDrawer.tsx";

/**
 * The tutor beside practice, outside a lesson (PT2): on a concept's practice page and on a
 * worksheet. The same strip and docked panel as in a lesson, and the same tutor, with no lesson
 * behind it; the conversation lasts while the page is open. A problem's Ask the tutor opens it
 * with the problem quoted.
 */
export function usePracticeTutor({
  slug,
  conceptId = null,
  concept = null,
  formulas = false,
  onOpenGoal,
}: {
  /** The goal being practised. */
  slug: string;
  /** The concept the page is about, when it is about one. */
  conceptId?: string | null;
  concept?: string | null;
  /** Math or science problems: the tutor's question box has the formula editor and symbols. */
  formulas?: boolean;
  onOpenGoal: (slug: string) => void;
}): { /** The panel is showing: the page makes room for it. */ open: boolean; /** The strip and the panel, to put in the page. */ node: ReactNode; /** Put a problem to the tutor. */ askAbout: (text: string) => void } {
  const [open, setOpen] = useState(false);
  const [quote, setQuote] = useState<string | null>(null);
  const [isProblem, setIsProblem] = useState(false);
  const panel = useLessonPanel(open);
  // A reply still being written when the page is left is stopped: it would be paid for and thrown away.
  const leaving = useRef(new AbortController());
  useEffect(() => {
    const ctrl = new AbortController();
    leaving.current = ctrl;
    return () => ctrl.abort();
  }, []);
  const askAbout = (text: string) => {
    // (As long as the tutor's request takes; a longer problem is put to it from its start.)
    setQuote(text.slice(0, 6000));
    setIsProblem(true);
    setOpen(true);
  };
  const send: TutorSend = (question, onDelta, o) =>
    api.askPracticeTutor(
      slug,
      {
        question,
        quote: o.quote,
        problem: o.problem,
        conceptId,
        // What was said before, as the gateway takes it: the last ten messages that have text.
        history: o.history.filter((m) => m.text.trim()).slice(-10).map((m) => ({ role: m.role, text: m.text.slice(0, 8000) })),
      },
      onDelta,
      leaving.current.signal,
    );
  const node = (
    <>
      <nav className="lesson-rail" aria-label="Tools for this page">
        <button type="button" className={open ? "active" : ""} aria-pressed={open} onClick={() => setOpen(!open)}>
          <LuMessageCircleQuestion aria-hidden="true" />
          <span>Ask the tutor</span>
        </button>
      </nav>
      {open && <PanelResizer {...panel} />}
      <TutorDrawer
        initial={[]}
        send={send}
        concept={concept}
        gradedOption={false}
        formulas={formulas}
        intro="Stuck on a problem? Ask. The tutor gives hints, not answers."
        slug={slug}
        onGoalStarted={() => {}}
        onOpenGoal={onOpenGoal}
        open={open}
        onClose={() => setOpen(false)}
        quote={quote}
        quoteIsProblem={isProblem}
        onClearQuote={() => setQuote(null)}
        onRestoreQuote={setQuote}
      />
    </>
  );
  return { open, node, askAbout };
}
