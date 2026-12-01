import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { SetupState } from "./api.ts";
import { ConnectModel } from "./ConnectModel.tsx";

type View = "welcome" | "connect" | "home";

const STEPS = [
  { title: "Connect a model", body: "Use an API key, or a model running on this computer." },
  { title: "Tell us about you", body: "Your language, time zone, and when you can study each week." },
  { title: "Set your first goal", body: "What you want to learn, why, and how good you want to get. A short diagnostic finds where to start." },
];

export function App() {
  const [state, setState] = useState<SetupState | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [view, setView] = useState<View>("welcome");

  useEffect(() => {
    api
      .getState()
      .then((s) => {
        setState(s);
        if (s.configured) setView("home");
      })
      .catch(() => setLoadError(true));
  }, []);

  return (
    <main className="shell">
      <div className="brand">
        <img src="/logo.svg" alt="" />
        <span>OpenMente</span>
      </div>

      {loadError && <p className="error-text">Can't reach the OpenMente gateway. Quit the app and open it again.</p>}
      {state?.configError && (
        <p className="error-text" role="alert">
          Your settings file has a problem, so OpenMente is using defaults: {state.configError}
        </p>
      )}

      {state && view === "welcome" && (
        <>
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
            <button type="button" onClick={() => setView("connect")}>
              Get started
            </button>
          </div>
        </>
      )}

      {state && view === "connect" && (
        <ConnectModel
          state={state}
          onSaved={(s) => {
            setState(s);
            setView("home");
          }}
          {...(state.configured ? { onCancel: () => setView("home") } : {})}
        />
      )}

      {state && view === "home" && (
        <section>
          <header>
            <p className="eyebrow">Step 2 of 3</p>
            <h1>You're connected.</h1>
            <p className="lede">
              OpenMente will use <code>{state.primary}</code>
              {state.fallbacks.length > 0 && <> (backup: <code>{state.fallbacks.join(", ")}</code>)</>}.
            </p>
          </header>
          <p className="muted">Your learner profile and first goal come next. They arrive in the next milestone.</p>
          <div className="actions">
            <button type="button" className="secondary" onClick={() => setView("connect")}>
              Change model
            </button>
          </div>
        </section>
      )}
    </main>
  );
}
