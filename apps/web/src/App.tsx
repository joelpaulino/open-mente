import { useEffect, useRef, useState, type ReactNode } from "react";
import * as api from "./api.ts";
import type { BudgetStatus, Goal, GoalSummary, Profile, SetupState } from "./api.ts";
import { ConnectModel } from "./ConnectModel.tsx";
import { GoalForm } from "./GoalForm.tsx";
import { GoalHome } from "./GoalHome.tsx";
import { ModelSettings } from "./ModelSettings.tsx";
import { Practice } from "./Practice.tsx";
import { prepText, Session } from "./Session.tsx";
import { Usage } from "./Usage.tsx";
import { Standing } from "./Standing.tsx";
import { LearningMap } from "./LearningMap.tsx";
import { StandingExam, type StandingExamStart } from "./StandingExam.tsx";
import { Assessment, type AssessmentStart } from "./Assessment.tsx";
import { ProfileForm } from "./ProfileForm.tsx";

type View = "loading" | "welcome" | "connect" | "profile" | "goal-new" | "goal-edit" | "goal" | "models" | "practice" | "session" | "usage" | "assessment" | "standing" | "standing-exam" | "map";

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
  goals: Goal[];
  progress: Record<string, number>;
  activeSlug: string | null;
  primary: string | null;
  onOpenGoal: (slug: string) => void;
  onNewGoal: () => void;
  onModel: () => void;
  onProfile: () => void;
  onUsage: () => void;
  onStanding: () => void;
  onMap: () => void;
  children: ReactNode;
}

/** A session being prepared in the background. */
interface Prep {
  slug: string;
  statement: string;
  concept: { id: string; title: string } | null;
  context: string | null;
  state: "preparing" | "ready" | "failed";
  progress: api.PrepareProgress | null;
  message: string | null;
}

/** The toast that follows you while a session is prepared: what's happening, Cancel, then Start. */
function PrepToast({ prep, onOpen, onCancel, onRetry, onDismiss }: { prep: Prep; onOpen: () => void; onCancel: () => void; onRetry: () => void; onDismiss: () => void }) {
  const what = prep.concept?.title ?? prep.statement;
  return (
    <div className={`toast ${prep.state}`} role="status" aria-live="polite">
      <div className="toast-text">
        <strong>{prep.state === "preparing" ? "Preparing your session" : prep.state === "ready" ? "Your session is ready" : "Couldn't prepare your session"}</strong>
        <span className="muted toast-what" title={what}>{what}</span>
        {prep.state === "preparing" && <span className="muted thinking">{prepText(prep.progress)}</span>}
        {prep.state === "failed" && <span className="error-text">{prep.message ?? "Something went wrong."}</span>}
      </div>
      <div className="toast-actions">
        {prep.state === "preparing" && <button type="button" className="btn ghost small" onClick={onCancel}>Cancel</button>}
        {prep.state === "ready" && <button type="button" className="btn small" onClick={onOpen}>Start</button>}
        {prep.state === "failed" && <button type="button" className="btn secondary small" onClick={onRetry}>Try again</button>}
        {prep.state !== "preparing" && <button type="button" className="btn ghost small" onClick={onDismiss}>Dismiss</button>}
      </div>
    </div>
  );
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

function AppShell({ goals, progress, activeSlug, primary, onOpenGoal, onNewGoal, onModel, onProfile, onUsage, onStanding, onMap, children }: ShellProps) {
  return (
    <div className="app">
      <aside className="sidebar">
        <Brand />
        <nav>
          <div className="nav-label">Goals</div>
          <ul className="nav">
            {nested(goals).map(({ g, depth }) => (
              <li key={g.id} style={depth ? { paddingLeft: depth * 12 } : undefined}>
                <button type="button" className={g.slug === activeSlug ? "active" : ""} onClick={() => onOpenGoal(g.slug)}>
                  <span className="nav-title">{g.statement}</span>
                  <span className="mini-bar" aria-hidden="true">
                    <span style={{ width: `${Math.round((progress[g.slug] ?? 0) * 100)}%` }} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="btn ghost small" style={{ marginTop: 6 }} onClick={onNewGoal}>
            + New goal
          </button>
        </nav>
        <div className="sidebar-foot">
          <button type="button" className="btn ghost small" onClick={onStanding}>Standing</button>
          <button type="button" className="btn ghost small" onClick={onMap}>Map</button>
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

export function App() {
  const [setup, setSetup] = useState<SetupState | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [goals, setGoals] = useState<(Goal & { parentSlug?: string | null })[]>([]);
  const [progress, setProgress] = useState<Record<string, number>>({});
  const [goal, setGoal] = useState<GoalSummary | null>(null);
  const [view, setView] = useState<View>("loading");
  const [loadError, setLoadError] = useState(false);
  const [practiceConcept, setPracticeConcept] = useState<string | null>(null);
  // A concept the learner chose to study (a session about it), or null for the roadmap's next one.
  const [studyConcept, setStudyConcept] = useState<{ id: string; title: string } | null>(null);
  // What the learner asked the next session to focus on (typed on the goal page).
  const [sessionContext, setSessionContext] = useState<string | null>(null);
  // A session being prepared in the background: you keep using the app, and a toast follows you.
  const [prep, setPrep] = useState<Prep | null>(null);
  const prepRun = useRef(0);

  /** Open a goal's session page (for what was asked: a chosen concept and a focus, or the next one). */
  async function openSession(slug: string, concept: { id: string; title: string } | null, context: string | null) {
    if (goal?.goal.slug !== slug) setGoal(await api.getGoal(slug));
    setStudyConcept(concept);
    setSessionContext(context);
    setView("session");
  }

  /**
   * "Start session" / "Study": open the session when one is ready (or under way); otherwise prepare
   * it in the background and say so in a toast, with Cancel, instead of holding the learner on a
   * waiting page.
   */
  async function startSession(slug: string, statement: string, concept: { id: string; title: string } | null, context: string | null) {
    const st = await api.getSession(slug).catch(() => null);
    const cur = st?.session ?? null;
    const usable = !!cur && (cur.status === "active" || (cur.status === "ready" && cur.fresh));
    const matches = usable && (!concept || cur!.blueprint.focus?.conceptId === concept.id) && (!context || cur!.blueprint.context === context);
    // Ready for what was asked, or one is under way (its page asks before switching): go there.
    if (matches || cur?.status === "active") return openSession(slug, concept, context);
    const run = ++prepRun.current;
    const mine = () => prepRun.current === run;
    setPrep({ slug, statement, concept, context, state: "preparing", progress: null, message: null });
    try {
      await api.prepareSession(
        slug,
        (e) => {
          if (!mine()) return;
          if (e.type === "progress") setPrep((p) => (p ? { ...p, progress: e.progress } : p));
          else if (e.type === "done") setPrep((p) => (p ? { ...p, state: "ready" } : p));
          else if (e.type === "cancelled") setPrep(null);
          else setPrep((p) => (p ? { ...p, state: "failed", message: e.message } : p));
        },
        undefined,
        false,
        concept?.id ?? null,
        context,
      );
    } catch (err) {
      if (mine()) setPrep((p) => (p ? { ...p, state: "failed", message: (err as Error).message } : p));
    }
  }
  const [budget, setBudget] = useState<BudgetStatus | null>(null);
  const [assessment, setAssessment] = useState<AssessmentStart | null>(null);
  const [standingExam, setStandingExam] = useState<StandingExamStart | null>(null);

  async function openGoal(slug: string) {
    const g = await api.getGoal(slug);
    setGoal(g);
    const required = g.concepts.filter((c) => !c.optional);
    const mastered = required.filter((c) => c.status === "mastered").length;
    setProgress((p) => ({ ...p, [g.goal.slug]: required.length ? mastered / required.length : 0 }));
    setView("goal");
  }

  /** Resume wherever the person left off. */
  async function load(preferSlug?: string) {
    const [s, p, list] = await Promise.all([api.getState(), api.getProfile(), api.listGoals()]);
    setSetup(s);
    setProfile(p);
    setGoals(list);
    api.getBudget().then(setBudget).catch(() => setBudget(null));
    if (!s.configured) return setView("welcome");
    if (!p) return setView("profile");
    const target = list.find((g) => g.slug === preferSlug) ?? list.find((g) => g.status === "active") ?? list[0];
    if (!target) return setView("goal-new");
    await openGoal(target.slug);
  }

  useEffect(() => {
    load().catch(() => setLoadError(true));
  }, []);

  // A new page starts at the top (and shows any banner), not where the last one was scrolled to.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view, goal?.goal.id]);

  const weeklyHours = (profile?.slots ?? []).reduce((s, x) => s + x.minutes, 0) / 60;
  const onboarded = !!setup?.configured && !!profile && goals.length > 0;

  const errors = (
    <>
      {loadError && <p className="alert error">Can't reach the OpenMente gateway. Quit the app and open it again.</p>}
      {budget && (budget.state === "warning" || budget.state === "reached") && view !== "usage" && (
        <p className={`alert ${budget.state === "reached" ? "error" : "muted-alert"} budget-alert`} role="status">
          {budget.state === "reached"
            ? `Monthly budget reached (${api.formatUsd(budget.spentUsd)} of $${budget.budgetUsd}). Sessions are no longer prepared ahead of time; anything you start still works.`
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
            {...(onboarded ? { onCancel: () => setView("goal") } : {})}
          />
        );
      case "goal-new":
        return (
          <GoalForm
            first={!onboarded}
            weeklyHours={weeklyHours}
            onCreated={(g) => void load(g.goal.slug)}
            {...(onboarded ? { onCancel: () => setView("goal") } : {})}
          />
        );
      case "goal-edit":
        return goal ? (
          <GoalForm
            key={goal.goal.id}
            first={false}
            weeklyHours={weeklyHours}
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
            onExit={() => void load(goal.goal.slug)}
          />
        ) : null;
      case "practice":
        return practiceConcept ? <Practice key={practiceConcept} conceptId={practiceConcept} onBack={() => void load(goal?.goal.slug)} /> : null;
      case "assessment":
        return goal && assessment ? (
          <Assessment key={JSON.stringify(assessment)} slug={goal.goal.slug} goalStatement={goal.goal.statement} start={assessment} onExit={() => void load(goal.goal.slug)} />
        ) : null;
      case "map":
        return <LearningMap />;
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
      case "goal":
        return goal ? (
          <GoalHome
            summary={goal}
            onChanged={() => void load(goal.goal.slug)}
            onEdit={() => setView("goal-edit")}
            onEditStudyTimes={() => setView("profile")}
            onPractice={(id) => {
              setPracticeConcept(id);
              setView("practice");
            }}
            onOpenGoal={(slug) => void load(slug)}
            onSession={(context) => void startSession(goal.goal.slug, goal.goal.statement, null, context?.trim() || null)}
            onStudy={(c) => void startSession(goal.goal.slug, goal.goal.statement, c, null)}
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
      <AppShell
        goals={goals}
        progress={progress}
        activeSlug={view === "goal" ? (goal?.goal.slug ?? null) : null}
        primary={setup?.primary ?? null}
        onOpenGoal={(slug) => void openGoal(slug)}
        onNewGoal={() => setView("goal-new")}
        onModel={() => setView("models")}
        onProfile={() => setView("profile")}
        onUsage={() => setView("usage")}
        onStanding={() => setView("standing")}
        onMap={() => setView("map")}
      >
        {prep && (
          <PrepToast
            prep={prep}
            onOpen={() => {
              const p = prep;
              setPrep(null);
              void openSession(p.slug, p.concept, p.context);
            }}
            onCancel={() => {
              prepRun.current++;
              setPrep(null);
              void api.cancelPreparation(prep.slug).catch(() => {});
            }}
            onRetry={() => void startSession(prep.slug, prep.statement, prep.concept, prep.context)}
            onDismiss={() => setPrep(null)}
          />
        )}
        <div className="page">
          {errors}
          {content}
        </div>
      </AppShell>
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
