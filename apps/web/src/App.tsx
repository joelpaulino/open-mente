import { useEffect, useState } from "react";

interface Health {
  ok: boolean;
  version: string;
  runtime: string;
}

type Status = { kind: "loading" } | { kind: "ok"; health: Health } | { kind: "error" };

const STEPS = [
  { title: "Connect a model", body: "Use an API key, a subscription you already have, or a model running on this computer." },
  { title: "Tell us about you", body: "Your language, time zone, and when you can study each week." },
  { title: "Set your first goal", body: "What you want to learn, why, and how good you want to get. A short diagnostic finds where to start." },
];

export function App() {
  const [status, setStatus] = useState<Status>({ kind: "loading" });

  useEffect(() => {
    fetch("/api/health")
      .then((r) => (r.ok ? (r.json() as Promise<Health>) : Promise.reject(new Error(String(r.status)))))
      .then((health) => setStatus({ kind: "ok", health }))
      .catch(() => setStatus({ kind: "error" }));
  }, []);

  return (
    <main className="shell">
      <header>
        <div className="brand">
          <img src="/logo.svg" alt="" />
          <span>OpenMente</span>
        </div>
        <p className="eyebrow">Welcome to OpenMente</p>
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

      <button type="button" disabled title="Onboarding arrives in the next milestone">
        Get started
      </button>

      <footer>
        {status.kind === "loading" && <span>Connecting to the gateway…</span>}
        {status.kind === "ok" && (
          <span>
            <span className="dot ok" aria-hidden="true" /> Gateway v{status.health.version} running on {status.health.runtime}
          </span>
        )}
        {status.kind === "error" && (
          <span>
            <span className="dot err" aria-hidden="true" /> Can't reach the gateway
          </span>
        )}
      </footer>
    </main>
  );
}
