import { useEffect, useState, type ReactNode } from "react";
import type { AssessmentStart } from "./Assessment.tsx";
import * as api from "./api.ts";
import type { ConceptView, GoalSummary } from "./api.ts";
import { formatTokens, formatUsd } from "./api.ts";
import { CostHint, costText, RoadmapCost, useGoalEstimate, roadmapCostShort } from "./CostEstimate.tsx";
import { FitBanner, fitHeadline, PlanBuilder } from "./PlanBuilder.tsx";
import { GoalTutor } from "./GoalTutor.tsx";
import { PanelResizer, useLessonPanel } from "./LessonPanel.tsx";
import { LuClipboardList, LuMessageCircleQuestion, LuNotebookPen } from "react-icons/lu";
import { NotebookPane } from "./Notebooks.tsx";
import { Library } from "./Library.tsx";
import { SpaceAssumes, SpaceStart } from "./Space.tsx";
import { SpaceSummary } from "./SpaceSummary.tsx";
import { levelLabel } from "./RaiseTarget.tsx";
import { EstimateNote } from "./FeatureUsage.tsx";
import { Modal } from "./Modal.tsx";
import { Explanations } from "./Explanations.tsx";
import { RowMenu } from "./RowMenu.tsx";
import { Reviews } from "./Reviews.tsx";
import { ordinal, rowState, upNext, type RowFacts } from "./conceptRow.ts";

/** What a lesson being built in the queue is doing, on its concept's row. */
const BUILD_STAGE: Record<string, string> = { planning: "choosing what to cover", lesson: "writing the explanation", practice: "making practice" };
import { WorksheetMaker, WorksheetsPanel } from "./Worksheets.tsx";

/**
 * A concept's label on the roadmap. Exactly one concept is "Up next" (what a session will teach), shown above
 * its title; other unlocked ones have no label, as their row's button says what to do. A locked one names what it
 * waits for ("After: Limits"); in relaxed mode, where you may skip ahead, it's a softer "Not yet" with the same hint on hover.
 */
export function conceptLabel(
  c: ConceptView,
  next: ConceptView | undefined,
  byId: Map<string, ConceptView>,
  mode: "relaxed" | "strict",
): { label: string; badge: string; title?: string } | null {
  if (c.subgoal && c.status !== "mastered") {
    return c.subgoal.planned
      ? { label: `${c.subgoal.mastered} of ${c.subgoal.total} in ${c.subgoal.shared ? "that goal" : "its roadmap"}`, badge: "soft", title: c.subgoal.shared ? `Covered by your goal "${c.subgoal.statement}"; it's mastered when that goal's roadmap is` : "This topic has its own roadmap; it's mastered when that roadmap is" }
      : { label: "Own roadmap, not planned yet", badge: "soft" };
  }
  if (c.big && c.status !== "mastered") return { label: "Big topic", badge: "soft", title: "A whole subject in itself: it gets its own roadmap when you reach it" };
  if (c.sameAs && c.status !== "mastered") return { label: "In another goal", badge: "soft", title: `The same concept as "${c.sameAs.title}" in "${c.sameAs.goalStatement}": studied there, and mastered here when it is there` };
  if (c.optional && c.status !== "mastered") return { label: "Optional", badge: "muted", title: "Beyond your target since you lowered it. Study it any time; it's not required." };
  if (c.status === "mastered") return c.placed ? { label: "Placed out", badge: "ok", title: "You showed you know this in the starting-point check" } : { label: "Mastered", badge: "ok" };
  if (c.status === "locked" && c.gatedBy) return { label: `After checkpoint: ${c.gatedBy}`, badge: "muted", title: `Pass the "${c.gatedBy}" checkpoint first (strict mode)` };
  if (c.id === next?.id) return { label: "Up next", badge: "accent" };
  if (c.status === "in_progress") return { label: "In progress", badge: "soft" };
  if (c.status === "ready") return null;
  const waiting = c.prereqs.map((id) => byId.get(id)).filter((p): p is ConceptView => !!p && p.status !== "mastered");
  const after = waiting.length ? `After: ${waiting[0]!.title}${waiting.length > 1 ? ` +${waiting.length - 1}` : ""}` : "Not yet";
  const title = waiting.length ? `Comes after ${waiting.map((p) => p.title).join(", ")}` : undefined;
  return mode === "relaxed" ? { label: "Not yet", badge: "muted", ...(title ? { title } : {}) } : { label: after, badge: "muted", ...(title ? { title } : {}) };
}

/** A concept counts as mastered when the work on it reaches this (and there is enough of it to be sure). */
export const MASTERED_AT = 80;

/**
 * What has been done on a concept that isn't mastered yet, in a line: lessons finished and the
 * work so far against what mastery takes. Null when there is nothing to show (not started, or
 * mastered, where the label says it all).
 */
export function conceptProgress(c: ConceptView): { text: string; percent: number | null } | null {
  // Studied in another goal (D93): where it stands there, since that is where it stands here.
  if (c.sameAs && c.status !== "mastered") {
    const where = `Studied in "${c.sameAs.goalStatement.length > 46 ? `${c.sameAs.goalStatement.slice(0, 45)}…` : c.sameAs.goalStatement}"`;
    return c.mastery.estimate === null ? { text: `${where}: not started there yet`, percent: null } : { text: `${where}: ${standing(c.mastery.estimate, false)}`, percent: Math.round(c.mastery.estimate * 100) };
  }
  if (c.status === "mastered" || c.subgoal || (!c.lessons && !c.mastery.evidenceCount)) return null;
  const percent = c.mastery.estimate === null ? null : Math.round(c.mastery.estimate * 100);
  const lessons = c.lessons ? `${c.lessons} lesson${c.lessons === 1 ? "" : "s"} done` : null;
  if (percent === null) return lessons ? { text: lessons, percent } : null;
  // Graded work without a lesson: practice, or a question of a check.
  return { text: `${lessons ? `${lessons} · your work so far` : "Your graded work so far"}: ${standing(c.mastery.estimate!, false)}`, percent };
}

/**
 * Where work on a concept stands against what mastery takes, in a few words: "71% (80% masters it)".
 * At the mark without being mastered means there isn't yet enough graded work to be sure of it.
 */
export function standing(estimate: number, mastered: boolean): string {
  const percent = Math.round(estimate * 100);
  if (mastered) return `${percent}%, mastered`;
  return estimate * 100 >= MASTERED_AT ? `${percent}%, on too little graded work to count as mastered yet` : `${percent}% (${MASTERED_AT}% masters it)`;
}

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
  /** Open a worksheet. */
  onWorksheet: (id: string) => void;
  /** Open another goal (a sub-goal, or one above this). */
  onOpenGoal: (slug: string) => void;
  /** Start a session about this concept: a lesson, a check and practice, on the spot. */
  onStudy: (concept: { id: string; title: string }) => void;
  /** A lesson was added to the lesson queue (QU1). */
  onQueued?: () => void;
  /** Opens a lesson the queue built (as the Queue page does). */
  onStartQueued?: (item: api.QueueItem) => void;
  /** Read a finished lesson again, as it was taken (LS1). */
  onReadLesson?: (sessionId: string) => void;
  /** Start the next session, optionally with what it should focus on (H1). */
  onSession: (context?: string) => void;
  onAssessment: (start: AssessmentStart) => void;
  /** Open a resource's saved copy in the reader (RD1). */
  onRead: (sourceId: number, passage?: string) => void;
  onNotebooks: () => void;
}

export function GoalHome({ summary, onChanged, onEdit, onEditStudyTimes, onPractice, onWorksheet, onOpenGoal, onStudy, onQueued, onStartQueued, onReadLesson, onSession, onAssessment, onRead, onNotebooks }: Props) {
  const { goal, concepts, dueCards, totalCards, workspaceDisplay, milestones, plan } = summary;
  const byId = new Map(concepts.map((c) => [c.id, c]));
  const order = new Map(concepts.map((c, i) => [c.id, i + 1]));
  const groups = milestones.length
    ? milestones.map((m) => ({ id: m.id as string | null, title: m.title, checkpoint: m.checkpoint, items: m.conceptIds.map((id) => byId.get(id)!).filter(Boolean) }))
    : [{ id: null as string | null, title: "", checkpoint: "", items: concepts }];
  const [copied, setCopied] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const [focusOpen, setFocusOpen] = useState(false);
  // "Start the roadmap over" (destructive): what it would remove and cost, shown before confirming.
  // The dialog remembers which goal it was opened for, and only ever acts on that one.
  const [redo, setRedo] = useState<{ slug: string; info: api.RedoImpact | null; busy: boolean; error: string | null } | null>(null);
  async function openRedo() {
    const slug = goal.slug;
    setRedo({ slug, info: null, busy: false, error: null });
    try {
      const info = await api.getRedoImpact(slug);
      setRedo((r) => (r?.slug === slug ? { ...r, info } : r));
    } catch (e) {
      setRedo((r) => (r?.slug === slug ? { ...r, error: (e as Error).message } : r));
    }
  }
  async function startOver() {
    if (!redo || redo.slug !== goal.slug) return;
    setRedo((r) => (r ? { ...r, busy: true, error: null } : r));
    try {
      await api.redoRoadmap(redo.slug);
      setRedo(null);
      onChanged();
    } catch (e) {
      setRedo((r) => (r ? { ...r, busy: false, error: (e as Error).message } : r));
    }
  }
  // "Break this down": the concept being given its own roadmap, and what the learner says it should cover.
  const [breaking, setBreaking] = useState<{ id: string; context: string; busy: boolean; error: string | null } | null>(null);
  // A big topic that's up next: plan its roadmap (with what the learner says it should cover), or study it as one concept.
  const [topicContext, setTopicContext] = useState("");
  const [topicBusy, setTopicBusy] = useState(false);
  const [topicError, setTopicError] = useState<string | null>(null);
  async function planTopic(conceptId: string) {
    setTopicBusy(true);
    setTopicError(null);
    try {
      const sub = await api.createSubgoal(conceptId, topicContext.trim() || null);
      onOpenGoal(sub.goal.slug);
    } catch (e) {
      setTopicError((e as Error).message);
      setTopicBusy(false);
    }
  }
  /** Returns whether it worked. */
  async function asOneConcept(conceptId: string): Promise<boolean> {
    setTopicBusy(true);
    setTopicError(null);
    try {
      await api.setConceptSize(conceptId, false);
      onChanged();
      return true;
    } catch (e) {
      setTopicError((e as Error).message);
      setBreaking((b) => (b ? { ...b, error: (e as Error).message } : b));
      return false;
    } finally {
      setTopicBusy(false);
    }
  }
  /** A concept being said to be the same as one in another goal (D93): the others to pick from, once read. */
  const [linking, setLinking] = useState<{ id: string; candidates: api.SameAsCandidates[] | null; choice: string; busy: boolean; error: string | null } | null>(null);
  async function openLinking(id: string) {
    setBreaking(null);
    setRowError(null);
    setLinking({ id, candidates: null, choice: "", busy: false, error: null });
    try {
      const candidates = await api.sameAsCandidates(id);
      setLinking((l) => (l?.id === id ? { ...l, candidates } : l));
    } catch (e) {
      setLinking((l) => (l?.id === id ? { ...l, candidates: [], error: (e as Error).message } : l));
    }
  }
  async function link() {
    if (!linking?.choice) return;
    setLinking({ ...linking, busy: true, error: null });
    try {
      await api.linkSameAs(linking.id, linking.choice);
      setLinking(null);
      onChanged();
    } catch (e) {
      setLinking((l) => (l ? { ...l, busy: false, error: (e as Error).message } : l));
    }
  }
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  // A topic's own goal with no roadmap yet: use a goal the learner already has for the topic instead (D96).
  const [covering, setCovering] = useState<string | null>(null);
  const [coverError, setCoverError] = useState<string | null>(null);
  const [allFits, setAllFits] = useState(false);
  // What asking the tutor to judge them costs, read when the offer is up.
  const [fitCheck, setFitCheck] = useState<{ estimate: api.Estimate | null; model: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const offering = concepts.length === 0 && !!goal.parentConceptId && (summary.fits?.length ?? 0) > 0;
  useEffect(() => {
    if (!offering || !goal.parentConceptId) return;
    let current = true;
    api.topicFitCheck(goal.parentConceptId).then((c) => current && setFitCheck(c), () => {});
    return () => {
      current = false;
    };
  }, [offering, goal.parentConceptId]);
  async function askTutorFit() {
    if (!goal.parentConceptId) return;
    setChecking(true);
    setCoverError(null);
    try {
      await api.checkTopicFit(goal.parentConceptId);
      setAllFits(false);
      onChanged();
    } catch (e) {
      setCoverError((e as Error).message);
    } finally {
      setChecking(false);
    }
  }
  async function cover(slug: string) {
    if (!goal.parentConceptId) return;
    setCovering(slug);
    setCoverError(null);
    try {
      // This page's goal was made for the topic and goes: the goal the topic is in is where to be next.
      const parent = await api.coverTopic(goal.parentConceptId, slug);
      onOpenGoal(parent.goal.slug);
    } catch (e) {
      setCoverError((e as Error).message);
      setCovering(null);
    }
  }
  async function ownRoadmap(id: string) {
    setRowError(null);
    try {
      await api.uncoverTopic(id);
      onChanged();
    } catch (e) {
      setRowError({ id, message: (e as Error).message });
    }
  }
  async function studyHere(id: string) {
    setRowError(null);
    try {
      await api.unlinkSameAs(id);
      onChanged();
    } catch (e) {
      setRowError({ id, message: (e as Error).message });
    }
  }
  async function breakDown() {
    if (!breaking) return;
    setBreaking({ ...breaking, busy: true, error: null });
    try {
      const sub = await api.createSubgoal(breaking.id, breaking.context.trim() || null);
      onOpenGoal(sub.goal.slug);
    } catch (e) {
      setBreaking((b) => (b ? { ...b, busy: false, error: (e as Error).message } : b));
    }
  }
  const [focus, setFocus] = useState("");
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuildError, setRebuildError] = useState<string | null>(null);

  async function rebuild() {
    setRebuilding(true);
    setRebuildError(null);
    try {
      await api.reopenPlan(goal.slug);
      onChanged();
    } catch (e) {
      setRebuildError((e as Error).message);
      setRebuilding(false);
    }
  }
  const estimate = useGoalEstimate(goal.slug, summary);
  // The latest finished lesson on each concept (LS1): read again from its row, at no cost.
  const [lastLesson, setLastLesson] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    let live = true;
    api
      .getFinishedLessons(goal.slug)
      .then((r) => {
        if (!live) return;
        const latest = new Map<string, string>();
        for (const l of r.lessons) if (!latest.has(l.conceptId)) latest.set(l.conceptId, l.id);
        setLastLesson(latest);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [goal.slug, summary]);
  // What each concept row shows (T4): the lesson queue (QU1), the goal's own lesson (under way or prepared ahead),
  // and the flashcards due on each concept. Looked at again every few seconds while a lesson of this goal is being built.
  const [queueItems, setQueueItems] = useState<api.QueueItem[]>([]);
  const [ownLesson, setOwnLesson] = useState<RowFacts["session"]>(null);
  const [dueByConcept, setDueByConcept] = useState<Map<string, api.DueCard[]>>(new Map());
  const [queueError, setQueueError] = useState<{ id: string; message: string } | null>(null);
  const [lookAgain, setLookAgain] = useState(0);
  // The goal's own lesson being written ("Build and start now"): its row is built once it's done.
  const [preparing, setPreparing] = useState(false);
  // Lessons set aside when another was opened (PK1): their rows go back to them.
  const [parked, setParked] = useState<api.SessionState["parked"]>([]);
  useEffect(() => {
    let live = true;
    void api
      .getLessonQueue()
      .then((q) => live && setQueueItems(q.items))
      .catch(() => {});
    void api
      .getSession(goal.slug)
      .then((s) => {
        if (!live) return;
        setPreparing(!!s.preparing);
        setParked(s.parked ?? []);
        setOwnLesson(s.session ? { status: s.session.status, fresh: s.session.fresh, focusId: s.session.blueprint.focus?.conceptId ?? null } : null);
        const due = new Map<string, api.DueCard[]>();
        for (const card of s.dueCards) due.set(card.conceptId, [...(due.get(card.conceptId) ?? []), card]);
        setDueByConcept(due);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [goal.slug, summary, lookAgain]);
  const building = preparing || queueItems.some((i) => i.goalSlug === goal.slug && (i.state === "waiting" || i.state === "building"));
  useEffect(() => {
    if (!building) return;
    const t = setInterval(() => setLookAgain((n) => n + 1), 4000);
    return () => clearInterval(t);
  }, [building]);
  const queue = (c: { id: string; title: string }) => {
    setQueueError(null);
    // Shown as queued at once; the queue's own answer replaces it.
    setQueueItems((q) => [...q, { id: `new-${c.id}`, goalSlug: goal.slug, goalStatement: goal.statement, learnerId: "", learnerName: null, conceptId: c.id, conceptTitle: c.title, context: null, state: "waiting", stage: null, message: null }]);
    api
      .queueLesson(goal.slug, c.id)
      .then((q) => {
        setQueueItems(q.items);
        onQueued?.();
      })
      .catch((e: Error) => {
        setQueueItems((q) => q.filter((i) => i.id !== `new-${c.id}`));
        setQueueError({ id: c.id, message: e.message });
      });
  };
  const queueChange = (c: { id: string }, change: Promise<api.LessonQueueView>) => {
    setQueueError(null);
    change.then((q) => setQueueItems(q.items)).catch((e: Error) => setQueueError({ id: c.id, message: e.message }));
  };
  // A concept whose due cards are being reviewed on its row.
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [assess, setAssess] = useState<Awaited<ReturnType<typeof api.listAssessments>> | null>(null);
  useEffect(() => {
    if (concepts.length) api.listAssessments(goal.slug).then(setAssess).catch(() => setAssess(null));
  }, [goal.slug, summary, concepts.length]);
  const openOf = (kind: "diagnostic" | "checkpoint", milestoneId: string | null = null) =>
    assess?.assessments.find((a) => a.kind === kind && a.status === "open" && (a.milestoneId ?? null) === milestoneId);
  // A check finished without answering anything can be taken again.
  const diagnosticDone = assess?.assessments.some((a) => a.kind === "diagnostic" && a.status === "done" && (a.result?.concepts.some((c) => c.answered > 0) ?? false));
  // Optional concepts (beyond a lowered target) aren't tested, counted or suggested next.
  const required = concepts.filter((c) => !c.optional);
  const optionalCount = concepts.length - required.length;
  const testable = required.some((c) => c.practice && !c.subgoal && !c.big && !c.sameAs && c.status !== "mastered");
  const usage = estimate?.spent ?? null;
  // The tutor that can be asked about the plan and to change the roadmap (D94): once there is a roadmap, and not in a
  // research space, which has its own beside its document.
  const hasTutor = plan?.status === "approved" && !goal.space && concepts.length > 0;
  const [tutorOpen, setTutorOpen] = useState(false);
  // The goal's notebook, beside its page as beside its lessons: the same notes.
  const [notesOpen, setNotesOpen] = useState(false);
  const [notebookId, setNotebookId] = useState<number | null>(null);
  useEffect(() => {
    if (!hasTutor) return; // no tool strip (a space, a plan not yet approved): nothing to open it from
    let live = true;
    api
      .getGoalNotebook(goal.slug)
      .then((r) => live && setNotebookId(r.notebook.id))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [goal.slug, hasTutor]);
  const notesShown = hasTutor && notesOpen && notebookId !== null;
  const tutorPanel = useLessonPanel(hasTutor && (tutorOpen || notesShown));
  // Concepts that can be on a worksheet (D103): they have practice of their own.
  const sheetConcepts = hasTutor ? concepts.filter((c) => c.practice && !c.subgoal && !c.big && !c.sameAs).map((c) => ({ id: c.id, title: c.title })) : [];
  // Read the page's worksheets again after one is deleted in the Worksheets dialog (WS7).
  const [sheetsRead, setSheetsRead] = useState(0);
  const [makingSheet, setMakingSheet] = useState(false);
  // The plan's facts in a line each (the detail opens under it).
  const tf = plan?.status === "approved" ? plan.plan.timeFit : null;
  const fitFlag = !tf ? null : tf.fit === "infeasible" ? "Needs a decision" : tf.fit === "tight" ? "Little slack" : tf.overcommitted ? "Study times fall short" : null;
  const costLine =
    [
      usage && usage.calls > 0 ? (usage.costUsd > 0 ? `${formatUsd(usage.costUsd)} so far` : `${formatTokens(usage.tokens)} tokens so far`) : null,
      roadmapCostShort(estimate),
    ]
      .filter(Boolean)
      .join(" · ") || null;
  const mastered = required.filter((c) => c.status === "mastered").length;
  const pct = required.length ? Math.round((mastered / required.length) * 100) : 0;
  // Work that doesn't show in "mastered" yet: lessons finished, and concepts worked on but not there.
  // (A concept studied in another goal shows that goal's work on it: counted there, not here.)
  const lessonsDone = concepts.reduce((n, c) => n + (c.sameAs ? 0 : (c.lessons ?? 0)), 0);
  const underway = required.filter((c) => c.status !== "mastered" && !c.subgoal && !c.sameAs && ((c.lessons ?? 0) > 0 || c.mastery.evidenceCount > 0)).length;
  const next = upNext(required);
  // A concept another goal teaches (D93) that comes next here: a prerequisite, when something still to be learned in this goal needs it.
  const neededHere = !!next?.sameAs && required.some((c) => c.status !== "mastered" && c.prereqs.includes(next.id));
  // What was typed for one big topic isn't sent for the next.
  useEffect(() => {
    setTopicContext("");
    setTopicError(null);
  }, [next?.id]);

  async function reveal() {
    setRevealError(null);
    try {
      await api.revealGoal(goal.slug);
    } catch (e) {
      setRevealError((e as Error).message);
    }
  }

  return (
    <section className={`page ${hasTutor ? `workspace ${tutorOpen || notesShown ? "with-tutor" : ""}` : ""}`}>
      {/* The goal's tutor is where every tutor is (D88): a tool in the strip down the right edge, its conversation in the panel docked beside it. */}
      {hasTutor && (
        <>
          <nav className="lesson-rail" aria-label="Tools for this goal">
            <button
              type="button"
              className={tutorOpen ? "active" : ""}
              aria-pressed={tutorOpen}
              onClick={() => {
                setNotesOpen(false);
                setTutorOpen(!tutorOpen);
              }}
            >
              <LuMessageCircleQuestion aria-hidden="true" />
              <span>Ask the tutor</span>
            </button>
            {notebookId !== null && (
              <button
                type="button"
                className={notesOpen ? "active" : ""}
                aria-pressed={notesOpen}
                onClick={() => {
                  setTutorOpen(false);
                  setNotesOpen(!notesOpen);
                }}
              >
                <LuNotebookPen aria-hidden="true" />
                <span>Notes</span>
              </button>
            )}
            {sheetConcepts.length > 0 && (
              <button type="button" onClick={() => setMakingSheet(true)}>
                <LuClipboardList aria-hidden="true" />
                <span>Worksheet</span>
              </button>
            )}
          </nav>
          {makingSheet && <WorksheetMaker slug={goal.slug} concepts={sheetConcepts} onOpen={onWorksheet} onClose={() => setMakingSheet(false)} onDeleted={() => setSheetsRead((n) => n + 1)} />}
          {(tutorOpen || notesShown) && <PanelResizer {...tutorPanel} />}
          {notesShown && (
            <aside className="tutor notes-drawer" aria-label="Notes">
              <div className="head-row">
                <h2>Notes</h2>
                <button type="button" className="icon-btn" aria-label="Close" onClick={() => setNotesOpen(false)}>×</button>
              </div>
              <div className="notes-drawer-body">
                <NotebookPane
                  notebookId={notebookId!}
                  compact
                  footer
                  onShow={(note) =>
                    note.origin?.kind === "session" ? "That passage is in a lesson: open the lesson to see it." : "That passage is in a document: open it from the Notebooks page or the goal's resources."
                  }
                />
              </div>
            </aside>
          )}
          {/* Hidden, not removed, when closed: a question half typed stays as it was. */}
          <aside className="tutor" hidden={!tutorOpen} aria-label="Ask the tutor">
            <div className="head-row">
              <h2>Ask the tutor</h2>
              <button type="button" className="icon-btn" aria-label="Close" onClick={() => setTutorOpen(false)}>×</button>
            </div>
            <GoalTutor slug={goal.slug} open={tutorOpen} onChanged={onChanged} />
          </aside>
        </>
      )}
      <div className="page-head">
        <div className="head-row">
          <div className="meta">
          <span className="badge soft">{KIND[goal.kind]}</span>
          <span className="badge muted">{goal.mode === "strict" ? "Strict" : "Relaxed"}</span>
          <span className="badge muted">{goal.weeklyHours} h/week</span>
          {goal.deadline && <span className="badge muted">By {formatDate(goal.deadline)}</span>}
          </div>
          <span className="row-end">
            {!summary.canRebuild && concepts.length > 0 && (
              <button type="button" className="btn ghost small icon-btn" aria-label="Start the roadmap over…" title="Start the roadmap over…" onClick={() => void openRedo()}>
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <path d="M21 3v6h-6" />
                </svg>
              </button>
            )}
            {/* A space's depth can be raised from here: the same review as raising any goal's target, planned from the material (RS3b). */}
            {/* Only once the path is started: before that, Edit goal changes the plan itself instead of adding to it. */}
            {goal.space && concepts.length > 0 && !summary.canRebuild && goal.targetLevel !== "expert" && (
              <button type="button" className="btn secondary small" onClick={onEdit} title={`You're at ${levelLabel(goal, goal.targetLevel)}`}>Go deeper</button>
            )}
            <button type="button" className="btn ghost small" onClick={onEdit}>Edit goal</button>
          </span>
        </div>
        {/* The course document the goal was built with (D97). */}
        {summary.document && (
          <p className="hint covers-line">
            Built from your document <strong>{summary.document.title}</strong>: {summary.document.pages} {summary.document.pages === 1 ? "page" : "pages"}
            {summary.document.figures > 0 ? `, ${summary.document.figures} ${summary.document.figures === 1 ? "figure" : "figures"}` : ""}. Lessons teach from its pages{summary.document.figures > 0 ? " and show its figures" : ""}.
          </p>
        )}
        {/* This goal is also how topics of other goals are studied (D96). */}
        {(summary.covers?.length ?? 0) > 0 && (
          <p className="hint covers-line">
            Also covers{" "}
            {summary.covers!.map((c, i) => (
              <span key={`${c.goalSlug}|${c.conceptTitle}`}>
                {i > 0 && "; "}"{c.conceptTitle}" in <button type="button" className="link" onClick={() => onOpenGoal(c.goalSlug)}>{c.goalStatement}</button>
              </span>
            ))}
          </p>
        )}
        {summary.ancestors && summary.ancestors.length > 0 && (
          <nav className="breadcrumb" aria-label="Part of">
            {summary.ancestors.map((a) => (
              <span key={a.slug}>
                <button type="button" className="link" onClick={() => onOpenGoal(a.slug)}>{a.statement}</button>
                <span aria-hidden="true"> › </span>
              </span>
            ))}
          </nav>
        )}
        <h1>{goal.statement}</h1>
        {goal.why && <p className="lede">{goal.why}</p>}
      </div>
      {summary.extension && (
        <div className="panel next">
          <div>
            <h2>{goal.space ? "Additions for going deeper are ready" : "Additions for a higher target are ready"}</h2>
            <p className="muted">
              {summary.extension.extension.concepts.length} new concepts (about {summary.extension.addedHours} hours) to reach {levelLabel(goal, summary.extension.targetLevel)}. Nothing changes until you
              approve them.
            </p>
          </div>
          <button type="button" className="btn secondary" onClick={onEdit}>Review</button>
        </div>
      )}

      {/* A goal you already have may be this topic (D96): offered before a new roadmap is built for it. Nothing is spent. */}
      {concepts.length === 0 && plan?.status !== "draft" && goal.parentConceptId && (summary.fits?.length ?? 0) > 0 && (
        <div className="panel cover-offer">
          <div>
            <h2>{summary.fits!.some((f) => (f.tutor ? f.tutor.fit === "yes" : f.fit)) ? "You already have a goal for this" : summary.fits!.some((f) => f.fit) ? "A goal of yours covers part of this" : summary.fitsJudged ? "None of your goals covers this topic" : "Already studying this in another goal?"}</h2>
            <p className="muted">
              Use a goal you already have for this topic instead of building a new roadmap. It is studied there, as its own goal, and counts here when its roadmap is mastered. One goal can
              cover topics in several goals.
            </p>
          </div>
          <ul className="cover-list">
            {(summary.fits!.some((f) => f.fit) && !allFits ? summary.fits!.filter((f) => f.fit) : summary.fits!).map((f) => (
              <li key={f.slug}>
                <span>
                  <strong>{f.statement}</strong>
                  <span className="hint"> {f.mastered} of {f.total} concepts mastered{f.fit && !f.tutor ? " · looks like the same subject" : ""}</span>
                  {/* Why: what in that goal is about this topic. */}
                  {f.tutor ? (
                    <span className="hint cover-why">
                      <strong>{f.tutor.fit === "yes" ? "Your tutor: a fit." : f.tutor.fit === "partly" ? "Your tutor: fits in part." : "Your tutor: not a fit."}</strong> {f.tutor.why}
                    </span>
                  ) : (
                    f.matches.length > 0 && <span className="hint cover-why">It teaches: {f.matches.join("; ")}</span>
                  )}
                </span>
                <button type="button" className={f.fit ? "btn small" : "btn secondary small"} disabled={covering !== null} onClick={() => void cover(f.slug)}>
                  {covering === f.slug ? "Linking…" : "Use this goal"}
                </button>
              </li>
            ))}
          </ul>
          {summary.fits!.some((f) => f.fit) && summary.fits!.some((f) => !f.fit) && !allFits && (
            <button type="button" className="link" onClick={() => setAllFits(true)}>Show my other goals…</button>
          )}
          {/* The tutor's own look: the goals' names first, then the content of those that could match. */}
          {fitCheck && (
            <div className="cover-check">
              <button type="button" className="btn secondary small" disabled={checking || covering !== null} onClick={() => void askTutorFit()}>
                {checking ? "Your tutor is reading your goals…" : summary.fitsJudged ? "Ask your tutor again" : "Ask your tutor which fits"}
              </button>
              {fitCheck.estimate && <CostHint estimate={fitCheck.estimate} />}
              <span className="hint">{summary.fitsJudged ? "Checked by your tutor." : "So far this goes by the words in their names and concepts."}</span>
            </div>
          )}
          {coverError && <p className="error-text" role="alert">{coverError}</p>}
        </div>
      )}

      {concepts.length === 0 ? (
        <PlanBuilder summary={summary} onChanged={onChanged} onEditStudyTimes={onEditStudyTimes} {...(goal.space ? { start: <SpaceStart summary={summary} onRead={onRead} /> } : {})} />
) : (
        <>
          <div className="stats goal-stats">
            <div className="stat">
              <strong>{pct}%</strong>
              <span>
                {mastered} of {required.length} concepts mastered{optionalCount ? ` (+${optionalCount} optional)` : ""}
                {/* Mastery is the measure, but work on a concept shows before it gets there. */}
                {underway > 0 && ` · ${underway} under way`}
              </span>
              <div className="bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
            </div>
            <div className="stat">
              <strong>{lessonsDone}</strong>
              <span>{lessonsDone === 1 ? "lesson done" : "lessons done"}</span>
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
          {next?.sameAs ? (
            <div className="panel next">
              <div>
                {/* Said for what it is here: something this goal's concepts need first (when any does), which another goal of the learner's teaches. */}
                <h2>{neededHere ? "Prerequisite" : "Up next"}: {next.title}</h2>
                <p className="muted">
                  {neededHere ? "A prerequisite for this goal. You're" : "You're"} studying it in <strong>{next.sameAs.goalStatement}</strong>
                  {next.sameAs.title !== next.title ? `, as "${next.sameAs.title}"` : ""}
                  {next.mastery.estimate !== null ? `, where your work on it is at ${standing(next.mastery.estimate, false)}` : ""}. It counts here once it is mastered there.
                </p>
              </div>
              <div className="cta">
                <button type="button" className="btn" onClick={() => onOpenGoal(next.sameAs!.goalSlug)}>Open that goal</button>
              </div>
            </div>
          ) : next?.subgoal ? (
            <div className="panel next">
              <div>
                <h2>Up next: {next.title}</h2>
                <p className="muted">
                  {next.subgoal.shared ? <>This topic is covered by your goal <strong>{next.subgoal.statement}</strong></> : "This topic has its own roadmap"}{next.subgoal.planned ? ` (${next.subgoal.mastered} of ${next.subgoal.total} concepts mastered)` : ", which isn't planned yet"}. It's
                  studied there, and counts here once that roadmap is mastered.
                </p>
              </div>
              <div className="cta">
                <button type="button" className="btn" onClick={() => onOpenGoal(next.subgoal!.slug)}>{next.subgoal.shared ? "Open that goal" : next.subgoal.planned ? "Open its roadmap" : "Plan its roadmap"}</button>
              </div>
            </div>
          ) : next?.big ? (
            <div className="panel next">
              <div>
                <h2>Up next: {next.title}</h2>
                <p className="muted">
                  This is a big topic: a whole subject in itself, too big for a few lessons. It gets its own roadmap, planned now that you've reached it,
                  and counts here once that roadmap is mastered.
                </p>
                <label className="field focus-box">
                  <span>What should it cover? <em>optional: your planner reads this</em></span>
                  <textarea rows={2} value={topicContext} maxLength={1000} placeholder="e.g. what you already know, what you need it for, a book you're following" onChange={(e) => setTopicContext(e.target.value)} />
                </label>
                {topicError && <p className="error-text" role="alert">{topicError}</p>}
              </div>
              <div className="cta">
                <button type="button" className="btn" disabled={topicBusy} onClick={() => void planTopic(next.id)}>{topicBusy ? "Creating…" : "Plan this topic"}</button>
                <span className="hint">Its estimate shows on the next page.</span>
                <button type="button" className="link" disabled={topicBusy} onClick={() => void asOneConcept(next.id)}>Study it as one concept instead</button>
              </div>
            </div>
          ) : next && (
            <div className="panel next">
              <div>
                <h2>Up next: {next.title}</h2>
                <p className="muted">
                  {next.lessons > 0 && next.mastery.estimate !== null
                    ? `You've done ${next.lessons} lesson${next.lessons === 1 ? "" : "s"} on this, and your work on it so far is at ${standing(next.mastery.estimate, false)}. Until it is mastered the next lesson stays on it, as a new lesson that goes back over what was shaky.`
                    : next.status === "in_progress" ? "Keep going where you left off." : "All of its prerequisites are mastered."}{" "}
                  {/* What a lesson is, until the first one is done: after that it is known, and only adds to the card. */}
                  {lessonsDone === 0 && "A lesson is a short warm-up, an explanation, a few questions in your own words, and practice."}
                </p>
                {focusOpen ? (
                  <label className="field focus-box">
                    <span>What should it focus on? <em>optional</em></span>
                    <textarea rows={2} value={focus} maxLength={1000} placeholder="e.g. constrained optimization; I know single-variable calculus; use NumPy" onChange={(e) => setFocus(e.target.value)} />
                  </label>
                ) : (
                  <button type="button" className="link" onClick={() => setFocusOpen(true)}>Add a focus for this lesson…</button>
                )}
              </div>
              <div className="cta">
                <button type="button" className="btn" onClick={() => onSession(focus)}>Start lesson</button>
                {dueCards > 0 && <span className="hint">{dueCards} review{dueCards === 1 ? "" : "s"} due</span>}
                {estimate && <CostHint estimate={estimate.session} per="a lesson" />}
              </div>
            </div>
          )}

          {goal.mode === "strict" && summary.missed?.nudge && (
            <div className="alert muted-alert missed" role="status">
              You've missed {summary.missed.missed} of your last {summary.missed.scheduled} study times. Want to adjust the plan so it fits your weeks?{" "}
              <button type="button" className="link" onClick={onEditStudyTimes}>Change study times</button>
              {" · "}
              <button type="button" className="link" onClick={onEdit}>Change hours or deadline</button>
            </div>
          )}

          {/* The plan's facts, each in a line: what matters is read at a glance, the detail and its actions open on request.
              One thing to do (Up next) stays above; this is what the plan will take, in time and in money. */}
          <section className="panel plan-facts" aria-label="About this plan">
            {plan?.status === "approved" && (
              <details className="fact" open={fitFlag !== null}>
                <summary>
                  <span className="fact-label">Time</span>
                  <span className="fact-value">{fitHeadline(plan.plan.timeFit)}</span>
                  {fitFlag && <span className={`fact-flag ${plan.plan.timeFit.fit === "infeasible" ? "error" : "warn"}`}>{fitFlag}</span>}
                </summary>
                <FitBanner
                  tf={plan.plan.timeFit}
                  approved
                  bare
                  actions={{
                    goal,
                    onApply: async (patch) => {
                      await api.updateGoal(goal.slug, patch);
                      onChanged();
                    },
                    onEditStudyTimes,
                  }}
                />
              </details>
            )}
            {(costLine || estimate) && (
              <details className="fact">
                <summary>
                  <span className="fact-label">Cost</span>
                  <span className="fact-value">
                  {costLine}
                  {/* What "Study" on any row costs: in sight whatever is up next. */}
                  {estimate && concepts.length > 0 && <>{costLine ? " · " : ""}<CostHint estimate={estimate.session} per="a lesson" /></>}
                </span>
                </summary>
              {usage && usage.calls > 0 && (
                <p className="hint usage-inline">
                  Model use for this goal so far: {formatTokens(usage.tokens)} tokens
                  {usage.unpricedCalls < usage.calls && <> · {formatUsd(usage.costUsd)}{usage.unpricedCalls > 0 ? " + calls without a price" : ""}</>}
                </p>
              )}
              <RoadmapCost estimate={estimate} remaining />
              {estimate && concepts.length > 0 && (
                <p className="hint">
                  <strong>Build lesson</strong> on any concept writes its lesson in the background, to start when you like: <CostHint estimate={estimate.session} per="a lesson" />.
                </p>
              )}
              </details>
            )}
            {assess && !diagnosticDone && testable && (
              <div className="fact fact-row diagnostic">
                <span className="fact-label">Starting point</span>
                <span className="fact-value">
                  {openOf("diagnostic") ? "Your starting-point check is waiting to be finished." : "A 10-minute check: concepts you already know are placed out, and lessons start past them."}
                </span>
                <span className="fact-cta">
                  {!openOf("diagnostic") && <EstimateNote estimate={assess?.estimates?.diagnostic} />}
                  <button type="button" className="btn secondary small" onClick={() => onAssessment(openOf("diagnostic") ? { id: openOf("diagnostic")!.id } : { kind: "diagnostic" })}>
                    {openOf("diagnostic") ? "Continue" : "Start the check"}
                  </button>
                </span>
              </div>
            )}
            {summary.canRebuild && (
              <div className="fact rebuild">
                {confirmRebuild ? (
                  <>
                    <p>
                      The roadmap goes back to a draft. You can ask for changes, build a new one, or approve it again. Lessons and practice already
                      prepared for it are removed (what they cost stays on the Usage page).
                    </p>
                    <div className="actions">
                      <button type="button" className="btn secondary small" disabled={rebuilding} onClick={() => void rebuild()}>
                        {rebuilding ? "Reopening…" : "Rebuild roadmap"}
                      </button>
                      <button type="button" className="btn ghost small" disabled={rebuilding} onClick={() => setConfirmRebuild(false)}>Keep it</button>
                    </div>
                  </>
                ) : (
                  <div className="head-row">
                    <p className="muted">Not quite right? You haven't started yet, so you can still change this roadmap.</p>
                    <button type="button" className="btn ghost small" onClick={() => setConfirmRebuild(true)}>Rebuild roadmap…</button>
                  </div>
                )}
                {rebuildError && <p className="error-text" role="alert">{rebuildError}</p>}
              </div>
            )}
          </section>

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
                  <li key={c.id} className={`${c.status} goal-row`}>
                    <span className="idx">{order.get(c.id)}</span>
                    <span className="title">
                      {c.id === next?.id && conceptLabel(c, next, byId, goal.mode)?.label === "Up next" && <span className="concept-label up-next">Up next</span>}
                      {c.title}
                      {(() => {
                        const p = conceptProgress(c);
                        return p && (
                          <span className="concept-progress">
                            {p.percent !== null && <span className="mini-bar mastery" role="img" aria-label={`${p.percent}% of the way; ${MASTERED_AT}% masters it`}><span style={{ width: `${Math.min(100, p.percent)}%` }} /></span>}
                            <span>{p.text}</span>
                          </span>
                        );
                      })()}
                    </span>
                    <span className="row-end">
                      {(() => {
                        const l = conceptLabel(c, next, byId, goal.mode);
                        // "Up next" is above the title, away from the row's button.
                        if (!l || l.label === "Up next") return null;
                        return <span className={`badge ${l.badge} concept-label`} {...(l.title ? { title: l.title } : {})}>{l.label}</span>;
                      })()}
                      {c.subgoal && (
                        <button type="button" className="btn secondary small" {...(c.subgoal.shared ? { title: `Covered by your goal "${c.subgoal.statement}"` } : {})} onClick={() => onOpenGoal(c.subgoal!.slug)}>{c.status === "mastered" ? "Review" : c.subgoal.shared ? "Open that goal" : "Open roadmap"}</button>
                      )}
                      {c.sameAs && (
                        <button type="button" className="btn secondary small" title={`"${c.sameAs.title}" in "${c.sameAs.goalStatement}"`} onClick={() => onOpenGoal(c.sameAs!.goalSlug)}>{c.status === "mastered" ? "Review" : "Open that goal"}</button>
                      )}
                      {/* A big topic's roadmap is its next step, so that stays on the row; breaking an ordinary concept down is in the menu at the end. */}
                      {!c.subgoal && c.big && c.status !== "mastered" && (
                        <button type="button" className="btn secondary small" title="Plan this topic's own roadmap" onClick={() => setBreaking(breaking?.id === c.id ? null : { id: c.id, context: "", busy: false, error: null })}>
                          Plan this topic
                        </button>
                      )}
                      {(() => {
                        // One main action for where the concept's lesson stands, the rest in the menu (T4).
                        const cost = estimate ? ` (${costText(estimate.session, "a lesson")})` : "";
                        const read = onReadLesson && lastLesson.has(c.id) ? () => onReadLesson(lastLesson.get(c.id)!) : null;
                        type Item = { label: string; hint?: string; onSelect: () => void };
                        const links: Item[] =
                          c.status !== "mastered"
                            ? [
                                { label: "Break down", hint: "Too big for a few lessons? Give it its own roadmap", onSelect: () => (setLinking(null), setBreaking({ id: c.id, context: "", busy: false, error: null })) },
                                { label: "Same as a concept in another goal…", hint: "Studying this in another goal too? Study it once: it counts in both", onSelect: () => void openLinking(c.id) },
                              ]
                            : [];
                        if (c.subgoal?.shared) return <RowMenu label={`More for ${c.title}`} items={[{ label: "Stop using that goal for this topic", hint: `It is this roadmap's own again, to plan or study here. "${c.subgoal.statement}" and everything in it stay as they are`, onSelect: () => void ownRoadmap(c.id) }]} />;
                        if (c.sameAs) return <RowMenu label={`More for ${c.title}`} items={[{ label: "Study it here instead", hint: "This goal gets its own lessons on it again. What you've done stays with the other goal's concept", onSelect: () => void studyHere(c.id) }]} />;
                        // No menu: the same space, so this row's button lines up with the others'.
                        if (c.subgoal) return <span className="row-menu-space" aria-hidden="true" />;
                        const readItem: Item[] = read ? [{ label: c.status === "mastered" ? "Read lesson" : "Read last lesson", hint: "The lesson you took, as it was: free, nothing is written again", onSelect: read }] : [];
                        if (c.big)
                          return (
                            <>
                              {c.status === "mastered" && read && (
                                <button type="button" className="btn secondary small" title="Read the lesson you took, as it was: free, nothing is written again" onClick={read}>
                                  Review
                                </button>
                              )}
                              <RowMenu label={`More for ${c.title}`} items={readItem} />
                            </>
                          );
                        const state = rowState(c, { session: ownLesson, parked, queue: queueItems, dueCards: dueByConcept.get(c.id)?.length ?? 0, relaxed: goal.mode === "relaxed" });
                        const study = () => {
                          onStudy({ id: c.id, title: c.title });
                          // Its lesson is being written now: look again, so the row follows it.
                          setTimeout(() => setLookAgain((n) => n + 1), 1000);
                        };
                        const practice: Item[] = c.practice && state.kind !== "locked" ? [{ label: "Practice", hint: "Problems on this concept, without a lesson", onSelect: () => onPractice(c.id) }] : [];
                        const refresher: Item = { label: "Build a refresher lesson", hint: `A new lesson on it, built in the background${cost}`, onSelect: () => queue(c) };
                        // A lesson set aside on this concept (PK1), not the goal's current one: it can be thrown away.
                        const parkedHere = ownLesson?.focusId !== c.id ? (parked.find((p) => p.conceptId === c.id && p.status === "active") ?? parked.find((p) => p.conceptId === c.id)) : undefined;
                        const removeParked: Item[] = parkedHere
                          ? [
                              {
                                label: "Remove this lesson",
                                hint: parkedHere.status === "active" ? "Thrown away; what you answered stays counted" : "Thrown away; you can build it again later",
                                onSelect: () => {
                                  setRowError(null);
                                  api
                                    .removeParkedLesson(goal.slug, c.id)
                                    .then(() => setLookAgain((n) => n + 1))
                                    .catch((e: Error) => setRowError({ id: c.id, message: e.message }));
                                },
                              },
                            ]
                          : [];
                        let main: ReactNode = null;
                        let items: Item[] = [];
                        switch (state.kind) {
                          case "new":
                            main = (
                              <span className="row-build">
                                <button type="button" className="btn secondary small" title={`Write this lesson in the background, then start it when you like${cost}`} onClick={() => queue(c)}>Build lesson</button>
                                {estimate && <CostHint estimate={estimate.session} />}
                              </span>
                            );
                            items = [{ label: "Build and start now", hint: `Write it now and open it when it's ready${cost}`, onSelect: study }, ...practice, ...readItem, ...links];
                            break;
                          case "queued":
                          case "building":
                            main = (
                              <span className="row-status" role="status">
                                {state.kind === "queued" ? `Queued · ${ordinal(state.position)} in line` : <><span className="row-dot" aria-hidden="true" />Building · {BUILD_STAGE[state.item.stage ?? ""] ?? "starting"}…</>}
                              </span>
                            );
                            items = [{ label: state.kind === "queued" ? "Remove from queue" : "Cancel", hint: "Nothing is built; you can build it again later", onSelect: () => queueChange(c, api.unqueueLesson(state.item.id)) }, ...practice, ...readItem];
                            break;
                          case "failed":
                            main = <button type="button" className="btn secondary small" title={`${state.item.message ?? "It couldn't be built"}${cost}`} onClick={() => queueChange(c, api.retryQueuedLesson(state.item.id))}>Try again</button>;
                            items = [{ label: "Remove from queue", onSelect: () => queueChange(c, api.unqueueLesson(state.item.id)) }, ...practice, ...readItem];
                            break;
                          case "built": {
                            const item = state.item;
                            main = (
                              <button type="button" className="btn small" title="Opens the lesson as it was built: nothing is written again" onClick={() => (item && onStartQueued ? onStartQueued(item) : study())}>
                                Start lesson
                              </button>
                            );
                            const dueHere = dueByConcept.get(c.id)?.length ?? 0;
                            items = [
                              // A refresher on a mastered concept: its due cards are reviewed from here.
                              ...(dueHere ? [{ label: "Review", hint: `${dueHere} card${dueHere === 1 ? "" : "s"} due`, onSelect: () => setReviewing(c.id) }] : []),
                              ...practice,
                              ...(item ? [{ label: "Build it again", hint: `A new lesson in place of this one${cost}`, onSelect: () => queueChange(c, api.unqueueLesson(item.id).then(() => api.queueLesson(goal.slug, c.id))) }] : []),
                              ...(item ? [] : removeParked),
                              ...readItem,
                              ...links,
                            ];
                            break;
                          }
                          case "open":
                            main = <button type="button" className="btn small" onClick={study}>Continue lesson</button>;
                            items = [...practice, ...removeParked, ...readItem];
                            break;
                          case "due":
                          case "mastered":
                            // Its button, Review, is set below.
                            items = [...readItem, refresher, ...practice];
                            break;
                          case "locked":
                            items = [...readItem, ...links];
                            break;
                        }
                        // A mastered lesson always says just "Review" (RV3). What it does: the cards due, else the refresher
                        // lesson (continued, or started once built), else the lesson taken, else practice, else a refresher
                        // built in the background. The rest stays in the menu.
                        if (c.status === "mastered") {
                          const busy = state.kind === "queued" || state.kind === "building";
                          const status = state.kind === "queued" ? `Refresher queued, ${ordinal(state.position)} in line` : state.kind === "building" ? "Building a refresher lesson" : null;
                          // Cards due come first, even with a refresher lesson open, queued or built.
                          const due = dueByConcept.get(c.id)?.length ?? 0;
                          const [onReview, title]: [(() => void) | null, string] =
                            due
                              ? [() => setReviewing(reviewing === c.id ? null : c.id), `${due} card${due === 1 ? "" : "s"} due`]
                              : state.kind === "open"
                                ? [study, "Continue your refresher lesson"]
                                : state.kind === "built"
                                  ? [() => (state.item && onStartQueued ? onStartQueued(state.item) : study()), "Start your refresher lesson: it is built, nothing is written again"]
                                  : read
                                    ? [read, "Read the lesson you took, as it was: free, nothing is written again"]
                                    : c.practice
                                      ? [() => onPractice(c.id), "Problems on this concept, without a lesson"]
                                      : busy
                                        ? [null, status ?? ""]
                                        : [() => queue(c), `Build a refresher lesson in the background${cost}`];
                          const willBuild = onReview !== null && !due && !read && !c.practice && !["open", "built"].includes(state.kind);
                          main = (
                            <span className={willBuild ? "row-build" : undefined}>
                              <button
                                type="button"
                                className="btn secondary small"
                                title={busy && onReview ? `${title} · ${status}` : title}
                                disabled={!onReview}
                                {...(due ? { "aria-expanded": reviewing === c.id } : {})}
                                onClick={() => onReview?.()}
                              >
                                Review
                              </button>
                              {willBuild && estimate && <CostHint estimate={estimate.session} />}
                            </span>
                          );
                        }
                        return (
                          <>
                            {main}
                            <RowMenu label={`More for ${c.title}`} items={items} />
                          </>
                        );
                      })()}
                    </span>
                    {rowError?.id === c.id && <p className="error-text break-down" role="alert">{rowError.message}</p>}
                    {queueError?.id === c.id && <p className="error-text break-down" role="alert">{queueError.message}</p>}
                    {reviewing === c.id && (
                      <div className="break-down row-reviews">
                        <Reviews
                          slug={goal.slug}
                          cards={dueByConcept.get(c.id) ?? []}
                          doneTitle="Reviews done"
                          onDone={() => {
                            setReviewing(null);
                            onChanged();
                          }}
                        />
                      </div>
                    )}
                    {linking?.id === c.id && (
                      <div className="break-down">
                        <p className="muted">
                          If <strong>{c.title}</strong> is the same concept as one in another goal, study it once: it is studied there, and counts here when it is
                          mastered there. What you've done on it here (graded answers, flashcards) goes with it. No model is called.
                        </p>
                        {linking.candidates === null ? (
                          <p className="hint" role="status">Looking at your other goals…</p>
                        ) : linking.candidates.length === 0 ? (
                          !linking.error && <p className="hint">Your other goals have no concepts to pick from yet.</p>
                        ) : (
                          <label className="field">
                            <span>Which concept is it?</span>
                            <select value={linking.choice} onChange={(e) => setLinking({ ...linking, choice: e.target.value })}>
                              <option value="" disabled>Choose a concept…</option>
                              {linking.candidates.map((g) => (
                                <optgroup key={g.goal.slug} label={g.goal.statement.length > 70 ? `${g.goal.statement.slice(0, 69)}…` : g.goal.statement}>
                                  {g.concepts.map((o) => (
                                    <option key={o.id} value={o.id}>
                                      {o.title} · {o.status === "mastered" ? "mastered" : o.estimate === null ? "not started" : `${Math.round(o.estimate * 100)}%`}
                                    </option>
                                  ))}
                                </optgroup>
                              ))}
                            </select>
                          </label>
                        )}
                        {linking.error && <p className="error-text" role="alert">{linking.error}</p>}
                        <div className="actions">
                          <button type="button" className="btn secondary small" disabled={linking.busy || !linking.choice} onClick={() => void link()}>
                            {linking.busy ? "Linking…" : "It's the same concept"}
                          </button>
                          <button type="button" className="btn ghost small" disabled={linking.busy} onClick={() => setLinking(null)}>Cancel</button>
                        </div>
                      </div>
                    )}
                    {breaking?.id === c.id && (
                      <div className="break-down">
                        <p className="muted">
                          <strong>{c.title}</strong> gets its own roadmap: its own concepts, lessons and checkpoints, planned when you open it. It counts
                          here once that roadmap is mastered. Nothing else on this roadmap changes.
                        </p>
                        <label className="field">
                          <span>What should it cover? <em>optional: your planner reads this</em></span>
                          <textarea
                            rows={2}
                            value={breaking.context}
                            maxLength={1000}
                            placeholder="e.g. I know single-variable calculus; I need multivariable optimization and Taylor expansions for finance"
                            // Opened from the row's menu: the keyboard goes where the next thing to do is.
                            autoFocus
                            onChange={(e) => setBreaking({ ...breaking, context: e.target.value })}
                          />
                        </label>
                        {breaking.error && <p className="error-text" role="alert">{breaking.error}</p>}
                        <div className="actions">
                          <button type="button" className="btn secondary small" disabled={breaking.busy} onClick={() => void breakDown()}>
                            {breaking.busy ? "Creating…" : "Give it its own roadmap"}
                          </button>
                          <button type="button" className="btn ghost small" disabled={breaking.busy} onClick={() => setBreaking(null)}>Cancel</button>
                          <span className="hint">Free to create; planning it shows its estimate on the next page.</span>
                          {c.big && (
                            <button type="button" className="link" disabled={breaking.busy} onClick={() => void asOneConcept(c.id).then((ok) => ok && setBreaking(null))}>
                              Study it as one concept instead
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ol>
              {g.checkpoint && (
                <div className="checkpoint-row">
                  <p className="checkpoint"><strong>Checkpoint:</strong> {g.checkpoint}</p>
                  {g.id && milestones.find((m) => m.id === g.id)?.passedAt ? (
                    <span className="badge ok">Passed</span>
                  ) : g.id && assess?.checkpointReady[g.id] ? (
                    <span className="row-end">
                      {!openOf("checkpoint", g.id) && <EstimateNote estimate={assess?.estimates?.checkpoints[g.id]} />}
                      <button type="button" className="btn ghost small" onClick={() => onAssessment(openOf("checkpoint", g.id!) ? { id: openOf("checkpoint", g.id!)!.id } : { kind: "checkpoint", milestoneId: g.id! })}>
                        {openOf("checkpoint", g.id) ? "Continue checkpoint" : "Take checkpoint"}
                      </button>
                    </span>
                  ) : g.id && g.items.length > 0 && g.items.every((c) => c.optional) ? (
                    <span className="hint">Optional: beyond your target</span>
                  ) : g.id && goal.mode === "strict" ? (
                    <span className="hint">Opens when these are mastered</span>
                  ) : null}
                </div>
              )}
            </section>
          ))}
        </>
      )}

      {redo && (
        <Modal title="Start the roadmap over?" busy={redo.busy} onClose={() => setRedo(null)}>
          <p>
            <strong>This deletes your progress on this roadmap and can't be undone.</strong> A new roadmap is then planned from the goal's settings as they
            are now (you can change them first: goal, why it matters, target, starting point, document).
          </p>
          {redo.info ? (
            <ul className="rubric">
              <li>
                {redo.info.impact.concepts} concept{redo.info.impact.concepts === 1 ? " is" : "s are"} removed
                {redo.info.impact.withProgress > 0 ? `, ${redo.info.impact.withProgress} with graded work` : ""}.
              </li>
              {(redo.info.impact.attempts > 0 || redo.info.impact.cards > 0 || redo.info.impact.sessions > 0) && (
                <li>
                  {redo.info.impact.attempts} practice answer{redo.info.impact.attempts === 1 ? "" : "s"}, {redo.info.impact.cards} flashcard
                  {redo.info.impact.cards === 1 ? "" : "s"} and {redo.info.impact.sessions} lesson{redo.info.impact.sessions === 1 ? "" : "s"} go with them.
                </li>
              )}
              {redo.info.impact.subgoals.length > 0 && (
                <li>
                  {redo.info.impact.subgoals.length === 1 ? "A topic's own roadmap is" : `${redo.info.impact.subgoals.length} topics' own roadmaps are`} deleted too (counted
                  above): {redo.info.impact.subgoals.join("; ")}.
                </li>
              )}
              {(redo.info.impact.covered?.length ?? 0) > 0 && (
                <li>
                  {redo.info.impact.covered!.length === 1 ? "A topic that another of your goals covers is" : `${redo.info.impact.covered!.length} topics that other goals of yours cover are`} no
                  longer covered ({redo.info.impact.covered!.join("; ")}). Those goals and everything in them stay.
                </li>
              )}
              <li>Kept: the goal, its journal, your resources (their links to concepts are lost), and what you've spent.</li>
              <li>
                Building the new roadmap: {redo.info.estimate ? <CostHint estimate={redo.info.estimate} /> : "an estimate isn't available"}. Its lessons and practice
                are made again as you study.
              </li>
            </ul>
          ) : (
            !redo.error && <p className="muted thinking">Checking what would be removed</p>
          )}
          {redo.error && <p className="error-text" role="alert">{redo.error}</p>}
          <div className="actions">
            <button type="button" className="btn ghost" disabled={redo.busy} onClick={() => setRedo(null)} autoFocus>Keep my roadmap</button>
            <button type="button" className="btn danger" disabled={!redo.info || redo.busy} onClick={() => void startOver()}>
              {redo.busy ? "Deleting…" : "Delete progress and start over"}
            </button>
          </div>
        </Modal>
      )}

      {plan?.status === "approved" && <Explanations slug={goal.slug} />}
      {goal.space && plan?.status === "approved" && <SpaceAssumes summary={summary} onOpenGoal={onOpenGoal} />}
      {goal.space && plan?.status === "approved" && <SpaceSummary slug={goal.slug} version={summary.concepts.map((c) => c.status).join()} onNotebooks={onNotebooks} />}
      {plan?.status === "approved" && concepts.length > 0 && <Library slug={goal.slug} concepts={concepts.map((c) => ({ id: c.id, title: c.title }))} onRead={onRead} />}

      {/* Worksheets (D103) made for this goal; one is made from the strip at the right. */}
      {plan?.status === "approved" && !goal.space && <WorksheetsPanel key={sheetsRead} slug={goal.slug} onOpen={onWorksheet} />}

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
