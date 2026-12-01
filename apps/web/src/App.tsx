import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { GoalSummary, Profile, SetupState } from "./api.ts";
import { ConnectModel } from "./ConnectModel.tsx";
import { GoalForm } from "./GoalForm.tsx";
import { GoalHome } from "./GoalHome.tsx";
import { ProfileForm } from "./ProfileForm.tsx";

type View = "loading" | "welcome" | "connect" | "profile" | "goal-new" | "goal";

const STEPS = [
  { title: "Connect a model", body: "Use an API key, or a model running on this computer." },
  { title: "Tell us about you", body: "Your language, time zone, and when you can study each week." },
  { title: "Set your first goal", body: "What you want to learn, why, and how good you want to get. A short diagnostic finds where to start." },
];

export function App() {
  const [setup, setSetup] = useState<SetupState | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [goal, setGoal] = useState<GoalSummary | null>(null);
  const [view, setView] = useState<View>("loading");
  const [loadError, setLoadError] = useState(false);

  /** Resume onboarding wherever the person left off. */
  async function load() {
    const [s, p, goals] = await Promise.all([api.getState(), api.getProfile(), api.listGoals()]);
    setSetup(s);
    setProfile(p);
    if (!s.configured) return setView("welcome");
    if (!p) return setView("profile");
    const first = goals.find((g) => g.status === "active") ?? goals[0];
    if (!first) return setView("goal-new");
    setGoal(await api.getGoal(first.slug));
    setView("goal");
  }

  useEffect(() => {
    load().catch(() => setLoadError(true));
  }, []);

  const weeklyHours = (profile?.slots ?? []).reduce((s, x) => s + x.minutes, 0) / 60;

  return (
    <main className="shell">
      <div className="brand">
        <img src="/logo.svg" alt="" />
        <span>OpenMente</span>
      </div>

      {loadError && <p className="error-text">Can't reach the OpenMente gateway. Quit the app and open it again.</p>}
      {setup?.configError && (
        <p className="error-text" role="alert">
          Your settings file has a problem, so OpenMente is using defaults: {setup.configError}
        </p>
      )}

      {view === "welcome" && (
        <section className="stack">
          <header>
            <p className="eyebrow">Welcome</p>
            <h1>Your personal tutor for learning that takes months, not minutes.</h1>
            <p className="lede">Setup takes about five minutes. Nothing leaves this computer except what you send to the model you choose.</p>
          </header>
          <ol className="steps">
            {STEPS.map((step, i) => (
              <li key={step.title}>
                <span className="num" aria-hidden="true">{i + 1}</span>
                <div>
                  <h2>{step.title}</h2>
                  <p>{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
          <div className="actions">
            <button type="button" onClick={() => setView("connect")}>Get started</button>
          </div>
        </section>
      )}

      {view === "connect" && setup && (
        <ConnectModel
          state={setup}
          onSaved={(s) => {
            setSetup(s);
            void load();
          }}
          {...(setup.configured ? { onCancel: () => void load() } : {})}
        />
      )}

      {view === "profile" && (
        <ProfileForm
          initial={profile}
          onSaved={(p) => {
            setProfile(p);
            void load();
          }}
        />
      )}

      {view === "goal-new" && (
        <GoalForm
          weeklyHours={weeklyHours}
          onCreated={(g) => {
            setGoal(g);
            setView("goal");
          }}
          {...(goal ? { onCancel: () => setView("goal") } : {})}
        />
      )}

      {view === "goal" && goal && (
        <GoalHome
          summary={goal}
          primaryModel={setup?.primary ?? null}
          onNewGoal={() => setView("goal-new")}
          onChangeModel={() => setView("connect")}
        />
      )}
    </main>
  );
}
