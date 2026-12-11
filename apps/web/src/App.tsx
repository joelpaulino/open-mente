import { useEffect, useRef, useState, type ReactNode } from "react";
import { LuPlus } from "react-icons/lu";
import * as api from "./api.ts";
import type { BudgetStatus, Goal, GoalSummary, Profile, SetupState } from "./api.ts";
import { ConnectModel } from "./ConnectModel.tsx";
import { GoalForm } from "./GoalForm.tsx";
import { GoalHome } from "./GoalHome.tsx";
import { ModelSettings } from "./ModelSettings.tsx";
import { Practice } from "./Practice.tsx";
import { prepText, Session } from "./Session.tsx";
import { JobsContext, JobToast, type Job } from "./jobs.tsx";
import { progressText } from "./PlanBuilder.tsx";
import { Usage } from "./Usage.tsx";
import { Standing } from "./Standing.tsx";
import { LearningMap } from "./LearningMap.tsx";
import { Notebooks } from "./Notebooks.tsx";
import { LessonQueue, QueueToast, toastItem } from "./LessonQueue.tsx";
import { PastLesson } from "./PastLesson.tsx";
import { Reader } from "./Reader.tsx";
import { SpaceNew } from "./Space.tsx";
import { SpaceRoom } from "./SpaceRoom.tsx";
import { StandingExam, type StandingExamStart } from "./StandingExam.tsx";
import { Assessment, type AssessmentStart } from "./Assessment.tsx";
import { ProfileForm } from "./ProfileForm.tsx";
import { WorksheetPage } from "./Worksheets.tsx";
import { Home, inSpace } from "./Home.tsx";

type View = "loading" | "home" | "queue" | "past-lesson" | "welcome" | "connect" | "profile" | "learner-new" | "worksheet" | "goal-new" | "goal-edit" | "goal" | "models" | "practice" | "session" | "usage" | "assessment" | "standing" | "standing-exam" | "map" | "notebooks" | "reader" | "space-new";

const STEPS = ["Connect a model", "About you", "First goal"];

const WELCOME_STEPS = [
  { title: "Connect a model", body: "Use an API key, or a model running on this computer." },
  { title: "Tell us about you", body: "Your language, time zone, and when you can study each week." },
  { title: "Set your first goal", body: "What you want to learn, why, and how good you want to get. You review the plan before anything starts." },
];

function Brand() {
  return (
    <div className="brand">
      <img src="/logo.svg" alt="" />
      <span>OpenMente</span>
    </div>
  );
}

function Stepper({ current }: { current: number }) {
  return (
    <ol className="stepper" aria-label="Setup progress">
      {STEPS.map((label, i) => (
        <li key={label} className={i === current ? "current" : i < current ? "done" : ""} aria-current={i === current ? "step" : undefined}>
          <span className="n">{i < current ? "✓" : i + 1}</span>
          <span>{label}</span>
        </li>
      ))}
    </ol>
  );
}

function Onboarding({ step, children }: { step?: number; children: ReactNode }) {
  return (
    <main className="onboarding">
      <div className="onboarding-top">
        <Brand />
        {step !== undefined && <Stepper current={step} />}
      </div>
      {children}
    </main>
  );
}

interface ShellProps {
  /** Everyone who learns here (D99); the one marked current is who the page shows. */
  learners: api.LearnerRef[];
  onShowLearner: (id: string) => void;
  onAddLearner: () => void;
  goals: Goal[];
  progress: Record<string, number>;
  activeSlug: string | null;
  primary: string | null;
  onOpenGoal: (slug: string) => void;
  onNewGoal: () => void;
  onNewSpace: () => void;
  onModel: () => void;
  onProfile: () => void;
  onUsage: () => void;
  onStanding: () => void;
  onMap: () => void;
  onNotebooks: () => void;
  onQueue: () => void;
  /** The home page (HM1), and whether it is the page shown. */
  onHome: () => void;
  home: boolean;
  /** Lessons in the queue (waiting, being built, ready, or failed), for the count beside its link. */
  queued: number;
  children: ReactNode;
}

/** Goals with their sub-goals right under them, each with its depth (H2). */
function nested<G extends { slug: string; parentSlug?: string | null }>(goals: G[]): { g: G; depth: number }[] {
  const slugs = new Set(goals.map((g) => g.slug));
  const out: { g: G; depth: number }[] = [];
  const add = (parent: string | null, depth: number) => {
    for (const g of goals) {
      const p = g.parentSlug && slugs.has(g.parentSlug) ? g.parentSlug : null;
      if (p !== parent) continue;
      out.push({ g, depth });
      if (depth < 6) add(g.slug, depth + 1);
    }
  };
  add(null, 0);
  return out;
}

function AppShell({ learners, onShowLearner, onAddLearner, goals, progress, activeSlug, primary, onOpenGoal, onNewGoal, onNewSpace, onModel, onProfile, onUsage, onStanding, onMap, onNotebooks, onQueue, onHome, home, queued, children }: ShellProps) {
  const space = inSpace(goals);
  /** A space is named for its material: "Understand "X"" reads as X here. */
  const navName = (g: Goal) => (g.space ? g.statement.replace(/^Understand "(.*)"$/, "$1") : g.statement);
  const list = (rows: { g: Goal & { parentSlug?: string | null }; depth: number }[]) => (
    <ul className="nav">
      {rows.map(({ g, depth }) => (
        <li key={g.id} style={depth ? { paddingLeft: depth * 12 } : undefined}>
          {/* (The name is cut short to fit: hovering shows all of it.) */}
          <button type="button" className={g.slug === activeSlug ? "active" : ""} title={navName(g)} onClick={() => onOpenGoal(g.slug)}>
            <span className="nav-title">{navName(g)}</span>
            <span className="mini-bar" aria-hidden="true">
              <span style={{ width: `${Math.round((progress[g.slug] ?? 0) * 100)}%` }} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="app">
      <aside className="sidebar">
        <Brand />
        {/* Whose goals, standing, notebooks and study times the page shows; adding a learner starts here. */}
        <label className="learner-switch">
          <span>Learner</span>
          <select
            value={learners.find((l) => l.current)?.id ?? ""}
            onChange={(e) => (e.target.value === "+" ? onAddLearner() : onShowLearner(e.target.value))}
          >
            {learners.map((l) => (
              <option key={l.id} value={l.id}>
                {api.learnerName(l)}
                {l.grade ? ` · ${l.grade === "K" ? "kindergarten" : `grade ${l.grade}`}` : ""}
              </option>
            ))}
            <option value="+">Add a learner…</option>
          </select>
        </label>
        <nav>
          <ul className="nav home-nav">
            <li>
              <button type="button" className={home ? "active" : ""} onClick={onHome}>
                <span className="nav-title">Home</span>
              </button>
            </li>
          </ul>
          {/* Each section's "add" sits beside its heading, where it stays put however long the list is. */}
          <div className="nav-head">
            <span className="nav-label">Goals</span>
            <button type="button" className="nav-add" aria-label="New goal" title="New goal" onClick={onNewGoal}><LuPlus aria-hidden="true" /></button>
          </div>
          {list(nested(goals).filter(({ g }) => !space(g)))}
          {/* Research spaces have their own place: they start from material, not from a goal. */}
          <div className="nav-head nav-section">
            <span className="nav-label">Research</span>
            <button type="button" className="nav-add" aria-label="New research space" title="New research space" onClick={onNewSpace}><LuPlus aria-hidden="true" /></button>
          </div>
          {list(nested(goals).filter(({ g }) => space(g)))}
        </nav>
        <div className="sidebar-foot">
          <button type="button" className="btn ghost small" onClick={onStanding}>Standing</button>
          <button type="button" className="btn ghost small" onClick={onMap}>Map</button>
          <button type="button" className="btn ghost small" onClick={onNotebooks}>Notebooks</button>
          <button type="button" className="btn ghost small" onClick={onQueue}>
            Queue{queued > 0 && <span className="nav-count" title={`${queued} in the queue`}>{queued}</span>}
          </button>
          <button type="button" className="btn ghost small" onClick={onProfile}>Study times & language</button>
          <button type="button" className="btn ghost small" onClick={onUsage}>Usage & cost</button>
          <button type="button" className="model-chip" onClick={onModel} title="Change model">
            <span>Model</span>
            <code>{primary ?? "not set"}</code>
          </button>
        </div>
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}

/** What the learner asked to have made in the background, kept across a reload so its toast can come back (D59). */
interface AskedSession { slug: string; statement: string; concept: { id: string; title: string } | null; context: string | null }
interface AskedPlan { slug: string; statement: string; kind: string; feedback: string | null }
const ASKED_SESSION = "openmente.preparing";
const SHOWN_GOAL = "openmente.goal";
function sessionGoal(): string | null {
  try {
    return sessionStorage.getItem(SHOWN_GOAL);
  } catch {
    return null;
  }
}
function keepSessionGoal(slug: string | null): void {
  try {
    if (slug) sessionStorage.setItem(SHOWN_GOAL, slug);
    else sessionStorage.removeItem(SHOWN_GOAL);
  } catch {
    // no storage: a reload starts at Home
  }
}
const ASKED_PLAN = "openmente.building";
function remember(key: string, asked: AskedSession | AskedPlan): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(asked));
  } catch {
    // no storage: the toast just won't come back after a reload
  }
}
function forget(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // nothing to forget
  }
}
function remembered<T extends AskedSession | AskedPlan>(key: string): T | null {
  try {
    const a = JSON.parse(sessionStorage.getItem(key) ?? "null") as T | null;
    return a && typeof a.slug === "string" && typeof a.statement === "string" ? a : null;
  } catch {
    return null;
  }
}
const rememberSessionJob = (a: AskedSession) => remember(ASKED_SESSION, a);
const forgetSessionJob = () => forget(ASKED_SESSION);
const rememberedSessionJob = () => remembered<AskedSession>(ASKED_SESSION);

export function App() {
  const [setup, setSetup] = useState<SetupState | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [learners, setLearners] = useState<api.LearnerRef[]>([]);
  const [goals, setGoals] = useState<(Goal & { parentSlug?: string | null })[]>([]);
  const [progress, setProgress] = useState<Record<string, number>>({});
  const [goal, setGoal] = useState<GoalSummary | null>(null);
  const [view, setView] = useState<View>("loading");
  // The latest goal and view, for work that finishes later (a background job).
  const goalRef = useRef<GoalSummary | null>(null);
  const viewRef = useRef<View>("loading");
  goalRef.current = goal;
  viewRef.current = view;
  const [loadError, setLoadError] = useState(false);
  const [practiceConcept, setPracticeConcept] = useState<string | null>(null);
  const [worksheetId, setWorksheetId] = useState<string | null>(null);
  // The resource open in the reader (RD1).
  const [reading, setReading] = useState<number | null>(null);
  // A passage to show in the reader (a note's), and where Back returns to.
  const [readingAt, setReadingAt] = useState<{ passage: string | null; from: View }>({ passage: null, from: "goal" });
  // A concept the learner chose to study (a session about it), or null for the roadmap's next one.
  const [studyConcept, setStudyConcept] = useState<{ id: string; title: string } | null>(null);
  // What the learner asked the next session to focus on (typed on the goal page).
  const [sessionContext, setSessionContext] = useState<string | null>(null);
  /** A finished lesson being read again (LS1), and the page to go back to. */
  const [pastLesson, setPastLesson] = useState<{ id: string; back: "goal" | "notebooks" } | null>(null);
  const readLesson = (id: string, back: "goal" | "notebooks") => {
    setPastLesson({ id, back });
    setView("past-lesson");
  };
  /** A note to show in the lesson it was made in, once that lesson is open (NB6b). */
  const [showNote, setShowNote] = useState<{ noteId: number; sessionId: string; seq: number } | null>(null);
  // One background job at a time (D59): preparing a session or building a roadmap, shown in a toast that follows you.
  const [job, setJob] = useState<Job | null>(null);
  const jobRef = useRef<Job | null>(null);
  jobRef.current = job;
  const jobRun = useRef(0);
  const resumed = useRef(false);
  // How to open what a finished job made, and how to run it again.
  const jobActions = useRef<{ open: () => void; retry: () => void; cancel: () => void }>({ open: () => {}, retry: () => {}, cancel: () => {} });
  // The lesson queue (QU1): how many lessons it holds, for the count beside its link.
  // Its toast (QU2) follows the learner like the job toast: read often while lessons are being built.
  const [queue, setQueue] = useState<api.LessonQueueView | null>(null);
  const queued = queue?.items.length ?? 0;
  const [queueDismissed, setQueueDismissed] = useState<ReadonlyMap<string, api.QueueItem["state"]>>(new Map());
  const dismissQueued = (item: api.QueueItem) => setQueueDismissed((d) => new Map(d).set(item.id, item.state));
  // Only the latest read counts: one sent before a change mustn't land after it and bring a lesson back.
  const queueReads = useRef(0);
  const readQueue = () => {
    const n = ++queueReads.current;
    return api
      .getLessonQueue()
      .then((q) => n === queueReads.current && setQueue(q))
      .catch(() => {});
  };
  const queueChanged = (q: api.LessonQueueView) => {
    queueReads.current++;
    setQueue(q);
  };
  const queueBusy = !!queue?.items.some((i) => i.state === "waiting" || i.state === "building");
  useEffect(() => {
    if (view === "loading") return;
    void readQueue();
    const timer = setInterval(() => void readQueue(), queueBusy ? 2000 : 10_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view === "loading", queueBusy]);
  // On every page, the queue's own included, and for every learner: it follows the learner (QU2).
  const queueToast = toastItem(queue, queueDismissed);
  // Started (from the toast or the Queue page): the toast is done with it; the queue lets it go once it opens.
  const startQueued = (item: api.QueueItem) => {
    dismissQueued(item);
    void openSession(item.goalSlug, { id: item.conceptId, title: item.conceptTitle }, item.context).finally(() => void readQueue());
  };
  // Changing models pauses the queue: the lesson being built is built again with the new model once that is done.
  const changingModels = view === "models" || view === "connect";
  useEffect(() => {
    if (!changingModels) return;
    void api.holdLessonQueue(true).catch(() => {});
    const timer = setInterval(() => void api.holdLessonQueue(true).catch(() => {}), 20_000);
    return () => {
      clearInterval(timer);
      void api.holdLessonQueue(false).catch(() => {});
    };
  }, [changingModels]);
  /** Something is running: say "one at a time" on its toast instead of starting another. */
  const busy = () => {
    if (jobRef.current?.state !== "running") return false;
    setJob((j) => (j ? { ...j, nudge: true } : j));
    return true;
  };

  /** Open a goal's session page (for what was asked: a chosen concept and a focus, or the next one). */
  async function openSession(slug: string, concept: { id: string; title: string } | null, context: string | null) {
    try {
      if (goalRef.current?.goal.slug !== slug) setGoal(await api.getGoal(slug));
    } catch {
      return void load(); // the goal is gone: back to wherever makes sense
    }
    // A "ready" note for this goal has done its job.
    setJob((j) => (j && j.kind === "session" && j.slug === slug && j.state !== "running" ? null : j));
    setStudyConcept(concept);
    setSessionContext(context);
    setView("session");
  }

  /**
   * "Start session" / "Study": open the session when one is ready (or under way); otherwise prepare
   * it in the background and say so in the toast, with Cancel, instead of holding the learner on a
   * waiting page.
   */
  async function startSession(slug: string, statement: string, concept: { id: string; title: string } | null, context: string | null, resuming = false) {
    const st = await api.getSession(slug).catch(() => null);
    const cur = st?.session ?? null;
    const usable = !!cur && (cur.status === "active" || (cur.status === "ready" && cur.fresh));
    const matches = usable && (!concept || cur!.blueprint.focus?.conceptId === concept.id) && (!context || cur!.blueprint.context === context);
    // Ready for what was asked, or one is under way (its page asks before switching): go there.
    // Picking a job up after a reload never moves the learner: if it finished meanwhile, the toast says so.
    if (!resuming && (matches || cur?.status === "active")) return openSession(slug, concept, context);
    if (resuming && cur?.status === "active") return forgetSessionJob();
    if (busy()) return;
    const run = ++jobRun.current;
    const mine = () => jobRun.current === run;
    jobActions.current = {
      open: () => void openSession(slug, concept, context),
      retry: () => void startSession(slug, statement, concept, context),
      cancel: () => {
        forgetSessionJob();
        void api.cancelPreparation(slug).catch(() => {});
      },
    };
    if (resuming && matches) {
      forgetSessionJob();
      return setJob({ kind: "session", slug, what: concept?.title ?? statement, state: "ready", stage: "", message: null, nudge: false });
    }
    // Nothing is being prepared any more (it failed or was cancelled while the app was closed): don't start one unasked.
    if (resuming && !st?.preparing) return forgetSessionJob();
    rememberSessionJob({ slug, statement, concept, context });
    setJob({ kind: "session", slug, what: concept?.title ?? statement, state: "running", stage: prepText(null), message: null, nudge: false });
    try {
      await api.prepareSession(
        slug,
        (e) => {
          if (!mine()) return;
          if (e.type !== "progress") forgetSessionJob();
          if (e.type === "progress") setJob((j) => (j ? { ...j, stage: prepText(e.progress) } : j));
          else if (e.type === "done") setJob((j) => (j ? { ...j, state: "ready" } : j));
          else if (e.type === "cancelled") setJob(null);
          else setJob((j) => (j ? { ...j, state: "failed", message: e.message } : j));
        },
        undefined,
        false,
        concept?.id ?? null,
        context,
      );
    } catch (err) {
      if (!mine()) return;
      forgetSessionJob();
      setJob((j) => (j ? { ...j, state: "failed", message: (err as Error).message } : j));
    }
  }

  /** Build (or redo) a roadmap in the background: the draft appears on the goal's page when it's done. */
  function buildPlan(g: { slug: string; statement: string; kind: string }, feedback: string | null, source: string | null): boolean {
    if (busy()) return false;
    void runPlan(g, feedback, source);
    return true;
  }
  /** `resume`: after a reload, what the gateway says about the build the learner had asked for. */
  async function runPlan(g: { slug: string; statement: string; kind: string }, feedback: string | null, source: string | null, resume?: api.PlanBuildStatus) {
    const run = ++jobRun.current;
    const mine = () => jobRun.current === run;
    const ctrl = new AbortController();
    jobActions.current = {
      open: () => void openGoal(g.slug).catch(() => load()),
      retry: () => void buildPlan(g, feedback, source),
      // The gateway owns the build: tell it to stop (nothing is saved), and stop listening.
      cancel: () => {
        forget(ASKED_PLAN);
        void api.cancelPlan(g.slug).catch(() => {});
        ctrl.abort();
      },
    };
    const running: Job = { kind: "plan", slug: g.slug, what: g.statement, state: "running", stage: progressText(resume?.progress ?? null), message: null, nudge: false };
    const says = (e: { message: string; problems?: string[] }) => (e.problems?.length ? `${e.message} (${e.problems.slice(0, 2).join("; ")})` : e.message);
    const finish = (end: { type: "done" } | { type: "cancelled" } | { type: "error"; message: string }) => {
      forget(ASKED_PLAN);
      if (end.type === "cancelled") return setJob(null);
      if (end.type === "error") return setJob({ ...running, state: "failed", message: end.message });
      // Looking at that goal already: show the draft right away, and there's nothing to announce.
      if (goalRef.current?.goal.slug === g.slug && viewRef.current === "goal") {
        setJob(null);
        void openGoal(g.slug).catch(() => load());
      } else {
        setJob({ ...running, state: "ready" });
        // On another page of the same goal (its settings, say): going back must show the draft, not "Build my roadmap".
        if (goalRef.current?.goal.slug === g.slug)
          void api.getGoal(g.slug).then((fresh) => goalRef.current?.goal.slug === g.slug && setGoal(fresh)).catch(() => {});
      }
    };
    // It ended while the page was away: say how.
    if (resume && !resume.building) {
      if (resume.last?.state === "done") return finish({ type: "done" });
      if (resume.last?.state === "cancelled") return finish({ type: "cancelled" });
      if (resume.last?.state === "failed") return finish({ type: "error", message: says(resume.last) });
      return finish({ type: "error", message: "The build was interrupted before it finished, so nothing was saved." });
    }
    setJob(running);
    try {
      if (!resume && source && source.trim().length >= 20) await api.setSource(g.slug, g.kind === "exam" ? "exam_spec" : "syllabus", source.trim());
      if (!mine()) return;
      remember(ASKED_PLAN, { slug: g.slug, statement: g.statement, kind: g.kind, feedback });
      // The stream can drop while the gateway keeps building: ask where it stands and listen again.
      for (let attempt = 0; ; attempt++) {
        let end: Parameters<typeof finish>[0] | null = null;
        let dropped: Error | null = null;
        try {
          await api.generatePlan(
            g.slug,
            feedback,
            (e) => {
              if (!mine()) return;
              if (e.type === "progress") setJob((j) => (j ? { ...j, stage: progressText(e.progress) } : j));
              else if (e.type === "error") end = { type: "error", message: says(e) };
              else end = { type: e.type };
            },
            ctrl.signal,
            // Back from a reload or a dropped stream: listen only, so a build is never paid for twice.
            !!resume || attempt > 0,
          );
        } catch (err) {
          if ((err as Error).name === "AbortError" || err instanceof api.ApiError) throw err;
          dropped = err as Error;
        }
        if (!mine()) return;
        if (end) return finish(end);
        if (attempt < 3) {
          // Give a gateway that is briefly out of reach a moment before listening again.
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          if (!mine()) return;
          continue;
        }
        return finish({ type: "error", message: dropped?.message ?? "Lost touch with the build." });
      }
    } catch (err) {
      if (!mine()) return;
      forget(ASKED_PLAN);
      if ((err as Error).name === "AbortError") setJob(null);
      else setJob({ ...running, state: "failed", message: (err as Error).message });
    }
  }
  const [budget, setBudget] = useState<BudgetStatus | null>(null);
  const [assessment, setAssessment] = useState<AssessmentStart | null>(null);
  const [standingExam, setStandingExam] = useState<StandingExamStart | null>(null);

  async function openGoal(slug: string) {
    const g = await api.getGoal(slug);
    setGoal(g);
    // A "draft is ready" note for this goal has done its job.
    setJob((j) => (j && j.kind === "plan" && j.slug === slug && j.state === "ready" ? null : j));
    const required = g.concepts.filter((c) => !c.optional);
    const mastered = required.filter((c) => c.status === "mastered").length;
    setProgress((p) => ({ ...p, [g.goal.slug]: required.length ? mastered / required.length : 0 }));
    setView("goal");
  }

  /** Resume wherever the person left off. */
  async function load(preferSlug?: string) {
    const [s, p, list, who] = await Promise.all([api.getState(), api.getProfile(), api.listGoals(), api.listLearners()]);
    setSetup(s);
    setProfile(p);
    setGoals(list);
    setLearners(who);
    api.getBudget().then(setBudget).catch(() => setBudget(null));
    if (!s.configured) return setView("welcome");
    if (!p) return setView("profile");
    const target = list.find((g) => g.slug === preferSlug);
    if (list.length === 0) {
      // (A learner with no goal yet: nothing of another learner's stays on the page.)
      setGoal(null);
      return setView("goal-new");
    }
    // Opening the app (or another learner) starts at Home (HM1); coming back from somewhere in a goal returns to it.
    if (target) await openGoal(target.slug);
    else {
      // (Another learner's goal stays out of reach: a Cancel elsewhere would otherwise show it.)
      setGoal(null);
      setView("home");
    }
    // A session the learner asked for before a reload: pick its toast (and Cancel) up again. Once, at start.
    // Only what they asked for: the gateway also prepares the next session ahead on its own, with no toast.
    if (resumed.current) return;
    resumed.current = true;
    // A roadmap that was being built: the gateway kept building it. Listen again, or say how it ended.
    const plan = remembered<AskedPlan>(ASKED_PLAN);
    if (plan) {
      const build = list.some((g) => g.slug === plan.slug) ? await api.getPlanBuild(plan.slug).catch(() => null) : null;
      if (build) return void runPlan(plan, plan.feedback, null, build);
      forget(ASKED_PLAN);
    }
    const asked = rememberedSessionJob();
    if (!asked) return;
    if (!list.some((g) => g.slug === asked.slug)) return forgetSessionJob();
    const st = await api.getSession(asked.slug).catch(() => null);
    const ready = st?.session?.status === "ready" && st.session.fresh;
    if (st?.preparing || ready) void startSession(asked.slug, asked.statement, asked.concept, asked.context, true);
    else forgetSessionJob();
  }

  useEffect(() => {
    // A reload stays on the goal it showed; opening the app starts at Home (HM1).
    load(sessionGoal() ?? undefined).catch(() => setLoadError(true));
  }, []);
  // (Kept for the window's life: a reload reads it, a new window doesn't have it.)
  useEffect(() => {
    if (view === "goal" && goal) keepSessionGoal(goal.goal.slug);
    else if (view === "home") keepSessionGoal(null);
  }, [view, goal?.goal.slug]);

  // A new page starts at the top (and shows any banner), not where the last one was scrolled to.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view, goal?.goal.id]);

  const weeklyHours = (profile?.slots ?? []).reduce((s, x) => s + x.minutes, 0) / 60;
  // (A learner added later has no goal yet, and still gets the whole app: the way back to the others is in its sidebar.)
  const onboarded = !!setup?.configured && !!profile && (goals.length > 0 || learners.length > 1);

  const errors = (
    <>
      {loadError && <p className="alert error">Can't reach the OpenMente gateway. Quit the app and open it again.</p>}
      {budget && (budget.state === "warning" || budget.state === "reached") && view !== "usage" && (
        <p className={`alert ${budget.state === "reached" ? "error" : "muted-alert"} budget-alert`} role="status">
          {budget.state === "reached"
            ? `Monthly budget reached (${api.formatUsd(budget.spentUsd)} of $${budget.budgetUsd}). Lessons are no longer prepared ahead of time; anything you start still works.`
            : `You've used ${Math.round((budget.fraction ?? 0) * 100)}% of your $${budget.budgetUsd} monthly budget.`}{" "}
          <button type="button" className="link" onClick={() => setView("usage")}>See usage</button>
        </p>
      )}
      {setup?.configError && (
        <p className="alert error" role="alert">
          Your settings file has a problem, so OpenMente is using defaults: {setup.configError}
        </p>
      )}
    </>
  );

  const content = (() => {
    switch (view) {
      case "welcome":
        return (
          <section className="page">
            <div className="page-head">
              <h1>Your personal tutor for learning that takes months, not minutes.</h1>
              <p className="lede">Setup takes about five minutes. Nothing leaves this computer except what you send to the model you choose.</p>
            </div>
            <ol className="hero-steps">
              {WELCOME_STEPS.map((s, i) => (
                <li key={s.title}>
                  <span className="n" aria-hidden="true">{i + 1}</span>
                  <div>
                    <h2>{s.title}</h2>
                    <p>{s.body}</p>
                  </div>
                </li>
              ))}
            </ol>
            <div className="actions">
              <button type="button" className="btn" onClick={() => setView("connect")}>Get started</button>
            </div>
          </section>
        );
      case "connect":
        return setup ? (
          <ConnectModel
            state={setup}
            onSaved={(s) => {
              setSetup(s);
              void load(goal?.goal.slug);
            }}
            {...(setup.configured ? { onCancel: () => void load(goal?.goal.slug) } : {})}
          />
        ) : null;
      case "profile":
        return (
          <ProfileForm
            initial={profile}
            onSaved={(p) => {
              setProfile(p);
              void load(goal?.goal.slug);
            }}
            {...(onboarded ? { onCancel: () => setView(goal ? "goal" : goals.length ? "home" : "goal-new") } : {})}
          />
        );
      case "learner-new":
        return <ProfileForm key="learner-new" adding initial={null} onSaved={() => void load()} onCancel={() => setView(goal ? "goal" : goals.length ? "home" : "goal-new")} />;
      case "space-new":
        return <SpaceNew onCreated={(slug) => void load(slug)} onCancel={() => setView(goal ? "goal" : goals.length ? "home" : "goal-new")} />;
      case "goal-new":
        return (
          <GoalForm
            first={!onboarded}
            weeklyHours={weeklyHours}
            learnerGrade={profile?.grade ?? null}
            onCreated={(g) => void load(g.goal.slug)}
            {...(onboarded && goals.length ? { onCancel: () => setView(goal ? "goal" : "home") } : {})}
          />
        );
      case "goal-edit":
        return goal ? (
          <GoalForm
            key={goal.goal.id}
            first={false}
            weeklyHours={weeklyHours}
            learnerGrade={profile?.grade ?? null}
            editing={goal.goal}
            roadmap={goal.concepts.length === 0 ? "none" : goal.canRebuild ? "unstarted" : "started"}
            extension={goal.extension ?? null}
            onRaised={() => void load(goal.goal.slug)}
            onProposalChanged={() => void api.getGoal(goal.goal.slug).then(setGoal).catch(() => {})}
            onCreated={(g) => void load(g.goal.slug)}
            onDeleted={() => void load()}
            onCancel={() => setView("goal")}
          />
        ) : null;
      case "session":
        return goal ? (
          <Session
            key={`${goal.goal.id}-${studyConcept?.id ?? "next"}-${sessionContext ?? ""}`}
            slug={goal.goal.slug}
            goalStatement={goal.goal.statement}
            conceptId={studyConcept?.id ?? null}
            conceptTitle={studyConcept?.title ?? null}
            context={sessionContext}
            showNote={showNote}
            onExit={() => void load(goal.goal.slug)}
            onGoalStarted={() => void api.listGoals().then(setGoals).catch(() => {})}
            onOpenGoal={(slug) => void load(slug)}
            onWorksheet={(id) => {
              setWorksheetId(id);
              setView("worksheet");
            }}
          />
        ) : null;
      case "past-lesson":
        return pastLesson ? (
          <PastLesson
            key={pastLesson.id}
            sessionId={pastLesson.id}
            backTo={pastLesson.back === "notebooks" ? "Notebooks" : null}
            onBack={() => (pastLesson.back === "notebooks" ? setView("notebooks") : void load(goal?.goal.slug))}
            onOpen={(id) => setPastLesson({ ...pastLesson, id })}
          />
        ) : null;
      case "worksheet":
        return worksheetId ? <WorksheetPage key={worksheetId} id={worksheetId} onBack={() => void load(goal?.goal.slug)} onOpenGoal={(slug) => void load(slug)} /> : null;
      case "practice":
        return practiceConcept ? <Practice key={practiceConcept} conceptId={practiceConcept} onBack={() => void load(goal?.goal.slug)} onOpenGoal={(slug) => void load(slug)} /> : null;
      case "assessment":
        return goal && assessment ? (
          <Assessment key={JSON.stringify(assessment)} slug={goal.goal.slug} goalStatement={goal.goal.statement} start={assessment} onExit={() => void load(goal.goal.slug)} />
        ) : null;
      case "map":
        return <LearningMap />;
      case "queue":
        return (
          <LessonQueue
            learners={learners}
            onChanged={() => void readQueue()}
            onOpenGoal={(slug) => void openGoal(slug)}
            // The lesson is ready: its page takes it off the shelf (asking first if another lesson is under way).
            onStart={startQueued}
          />
        );
      case "reader":
        return reading ? (
          <Reader
            key={`${reading}:${readingAt.passage ?? ""}`}
            sourceId={reading}
            find={readingAt.passage}
            onBack={() => setView(readingAt.from)}
            onNotebooks={() => setView("notebooks")}
          />
        ) : null;
      case "notebooks":
        return (
          <Notebooks
            startSlug={goal?.goal.slug ?? null}
            onShow={async (note, goalSlug) => {
              const o = note.origin;
              if (o?.kind === "resource" && o.resourceId !== undefined) {
                setReading(o.resourceId);
                setReadingAt({ passage: note.quote, from: "notebooks" });
                setView("reader");
                return;
              }
              // A note made in a lesson: that lesson is opened at the passage, if it is the one under way; a finished
              // one is opened to read again, as it was taken (LS1). Opening it never prepares a lesson (that would
              // spend model calls for a look at a note).
              if (!goalSlug || !o?.sessionId) return "This note's lesson can't be opened from here.";
              const now = await api.getSession(goalSlug).catch(() => null);
              if (now?.session?.id !== o.sessionId || now.session.status !== "active") {
                // The gateway says why it can't be read (not finished, or gone); the passage is kept in the note.
                const why = await api.getPastLesson(o.sessionId).then(
                  () => null,
                  (e: Error) => e.message,
                );
                if (why) return why;
                return void readLesson(o.sessionId, "notebooks");
              }
              setShowNote({ noteId: note.id, sessionId: o.sessionId, seq: Date.now() });
              await openSession(goalSlug, null, null);
            }}
          />
        );
      case "standing":
        return (
          <Standing
            onGoal={(slug) => void load(slug)}
            onExam={(x) => {
              setStandingExam(x);
              setView("standing-exam");
            }}
          />
        );
      case "standing-exam":
        return standingExam ? <StandingExam key={JSON.stringify(standingExam)} start={standingExam} onExit={() => setView("standing")} /> : null;
      case "usage":
        return <Usage onDone={() => void load(goal?.goal.slug)} onBudgetChanged={setBudget} />;
      case "models":
        return <ModelSettings onChangePrimary={() => setView("connect")} onDone={() => void load(goal?.goal.slug)} />;
      case "home":
        return <Home key={learners.find((l) => l.current)?.id ?? ""} goals={goals} onOpenGoal={(slug) => void openGoal(slug)} onStart={(g) => void startSession(g.slug, g.statement, null, null)} onNewGoal={() => setView("goal-new")} onGoalStarted={() => void api.listGoals().then(setGoals).catch(() => {})} />;
      case "goal":
        // A research space is its document, not a roadmap (D66).
        if (goal?.goal.space) {
          return (
            <SpaceRoom
              key={goal.goal.id}
              summary={goal}
              onChanged={() => void load(goal.goal.slug)}
              // A goal started from the space joins the sidebar; you stay in the space.
              onGoalStarted={() => void api.listGoals().then(setGoals).catch(() => {})}
              onOpenGoal={(slug) => void load(slug)}
              onEdit={() => setView("goal-edit")}
              onNotebooks={() => setView("notebooks")}
            />
          );
        }
        return goal ? (
          <GoalHome
            key={goal.goal.id}
            summary={goal}
            onChanged={() => void load(goal.goal.slug)}
            onEdit={() => setView("goal-edit")}
            onEditStudyTimes={() => setView("profile")}
            onPractice={(id) => {
              setPracticeConcept(id);
              setView("practice");
            }}
            onWorksheet={(id) => {
              setWorksheetId(id);
              setView("worksheet");
            }}
            onOpenGoal={(slug) => void load(slug)}
            onSession={(context) => void startSession(goal.goal.slug, goal.goal.statement, null, context?.trim() || null)}
            onStudy={(c) => void startSession(goal.goal.slug, goal.goal.statement, c, null)}
            onReadLesson={(id) => readLesson(id, "goal")}
            onQueued={() => void readQueue()}
            onStartQueued={startQueued}
            onRead={(id, passage) => {
              setReading(id);
              setReadingAt({ passage: passage ?? null, from: "goal" });
              setView("reader");
            }}
            onNotebooks={() => setView("notebooks")}
            onAssessment={(start) => {
              setAssessment(start);
              setView("assessment");
            }}
          />
        ) : null;
      default:
        return null;
    }
  })();

  if (view === "loading") return <main className="onboarding">{errors}</main>;

  if (onboarded) {
    return (
      <JobsContext.Provider value={{ job, buildPlan }}>
      <AppShell
        learners={learners}
        onShowLearner={(id) => {
          // What was being prepared or built belongs to the learner being left: its toast would open their goal on the next learner's page.
          jobRun.current++;
          setJob(null);
          forgetSessionJob();
          forget(ASKED_PLAN);
          void api.showLearner(id).then(() => load()).catch(() => setLoadError(true));
        }}
        onAddLearner={() => setView("learner-new")}
        goals={goals}
        progress={progress}
        activeSlug={view === "goal" ? (goal?.goal.slug ?? null) : null}
        primary={setup?.primary ?? null}
        onOpenGoal={(slug) => void openGoal(slug)}
        onNewGoal={() => setView("goal-new")}
        onNewSpace={() => setView("space-new")}
        onModel={() => setView("models")}
        onProfile={() => setView("profile")}
        onUsage={() => setView("usage")}
        onStanding={() => setView("standing")}
        onMap={() => setView("map")}
        onNotebooks={() => setView("notebooks")}
        onQueue={() => setView("queue")}
        onHome={() => setView("home")}
        home={view === "home"}
        queued={queued}
      >
        <div className="toasts">
        {job && (
          <JobToast
            job={job}
            onOpen={() => {
              setJob(null);
              jobActions.current.open();
            }}
            onCancel={() => {
              jobRun.current++;
              setJob(null);
              jobActions.current.cancel();
            }}
            onRetry={() => jobActions.current.retry()}
            onDismiss={() => setJob(null)}
          />
        )}
        {queue && queueToast && (
          <QueueToast
            key={`${queueToast.id}:${queueToast.state}`}
            item={queueToast}
            view={queue}
            learners={learners}
            onStart={startQueued}
            onOpenQueue={() => setView("queue")}
            onDismiss={dismissQueued}
            onChanged={queueChanged}
          />
        )}
        </div>
        <div className="page">
          {errors}
          {content}
        </div>
      </AppShell>
      </JobsContext.Provider>
    );
  }

  const step = view === "connect" ? 0 : view === "profile" ? 1 : view === "goal-new" ? 2 : undefined;
  return (
    <Onboarding {...(step !== undefined ? { step } : {})}>
      {errors}
      {content}
    </Onboarding>
  );
}
