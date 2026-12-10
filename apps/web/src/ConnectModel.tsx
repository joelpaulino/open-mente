import { useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import { InProgressWarning } from "./InProgressWarning.tsx";
import type { Detection, ModelOption, ProviderSummary, SetupState } from "./api.ts";

type TestState =
  | { kind: "idle" }
  | { kind: "running"; text: string; thinking?: boolean }
  | { kind: "ok"; text: string; ms: number }
  | { kind: "error"; text: string; message: string };

interface Props {
  state: SetupState;
  onSaved: (state: SetupState) => void;
  onCancel?: () => void;
}

/**
 * Onboarding: connect a model. Mirrors `openclaw onboard`:
 * detect what you already have → connect → verify with a real completion → save.
 */
export function ConnectModel({ state, onSaved, onCancel }: Props) {
  const [detected, setDetected] = useState<Detection[] | null>(null);
  const [providerId, setProviderId] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [keepAlive, setKeepAlive] = useState("");
  const [models, setModels] = useState<ModelOption[] | null>(null);
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState<"models" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<TestState>({ kind: "idle" });
  const abortRef = useRef<AbortController | null>(null);

  const provider = state.providers.find((p) => p.id === providerId) ?? null;
  const needsKey = provider?.kind === "api-key" && !provider.hasKey;

  useEffect(() => {
    api.detect().then(setDetected).catch(() => setDetected([]));
    return () => abortRef.current?.abort();
  }, []);

  const connection = (): api.Connection => ({
    provider: providerId!,
    ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
    ...(baseUrl.trim() && baseUrl.trim() !== provider?.baseUrl ? { baseUrl: baseUrl.trim() } : {}),
  });
  /** For the test and the save: how long Ollama keeps the model loaded (listing models doesn't load one). */
  const withKeepAlive = (): api.Connection => ({ ...connection(), ...(provider?.keepAlive !== undefined ? { keepAlive: keepAlive.trim() } : {}) });

  function choose(p: ProviderSummary, found?: Detection) {
    abortRef.current?.abort();
    setProviderId(p.id);
    setApiKey("");
    setBaseUrl(p.baseUrl);
    setKeepAlive(p.keepAlive ?? "");
    setError(null);
    setTest({ kind: "idle" });
    setModels(found?.models ?? null);
    setModel(found?.models?.[0]?.id ?? "");
    // Providers that need nothing more from the person: fetch models straight away.
    if (!found?.models && (p.kind === "local" || p.hasKey)) void findModels(p.id);
  }

  async function findModels(id = providerId!) {
    setBusy("models");
    setError(null);
    setModels(null);
    setTest({ kind: "idle" });
    try {
      const list = await api.listModels(id === providerId ? connection() : { provider: id });
      setModels(list);
      setModel(list[0]?.id ?? "");
      if (list.length === 0) setError("No chat models found. For local apps, download a model first.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function runTest() {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let text = "";
    setTest({ kind: "running", text });
    await api
      .testModel(
        { ...withKeepAlive(), model },
        (e) => {
          if (e.type === "thinking") setTest({ kind: "running", text, thinking: true });
          else if (e.type === "delta") {
            text += e.text;
            setTest({ kind: "running", text });
          } else if (e.type === "done") setTest({ kind: "ok", text, ms: e.ms });
          else setTest({ kind: "error", text, message: e.message });
        },
        ctrl.signal,
      )
      .catch((e: Error) => {
        if (e.name !== "AbortError") setTest({ kind: "error", text, message: e.message });
      });
  }

  async function saveAndContinue() {
    setBusy("save");
    setError(null);
    try {
      onSaved(await api.save({ ...withKeepAlive(), model }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const detectedFor = (id: string) => detected?.find((d) => d.provider === id);
  const ordered = [...state.providers].sort((a, b) => Number(!!detectedFor(b.id)) - Number(!!detectedFor(a.id)));

  return (
    <section className="page">
      <div className="page-head">
        <h1>{state.configured ? "Change model" : "Connect a model"}</h1>
        {state.configured && <InProgressWarning />}
        <p className="lede">
          OpenMente works with the AI you choose: an API key, or a model running on this computer.
          {detected === null && " Looking for what you already have…"}
        </p>
      </div>

      <ul className="providers" role="list">
        {ordered.map((p) => {
          const found = detectedFor(p.id);
          return (
            <li key={p.id}>
              <button
                type="button"
                className={`provider ${p.id === providerId ? "selected" : ""}`}
                aria-pressed={p.id === providerId}
                onClick={() => choose(p, found)}
              >
                <span className="provider-name">
                  {p.label}
                  {found && <span className="badge accent">Found</span>}
                </span>
                <span className="provider-blurb">{found ? found.found : p.blurb}</span>
              </button>
            </li>
          );
        })}
      </ul>

      {provider && (
        <div className="panel">
          <h2>{provider.label}</h2>

          {provider.keyOptional && (
            <label className="field">
              <span>Server address</span>
              <input value={baseUrl} spellCheck={false} onChange={(e) => setBaseUrl(e.target.value)} />
              <span className="hint">With the port you set in {provider.label}.</span>
            </label>
          )}

          {(provider.kind === "api-key" || provider.keyOptional) && (
            <label className="field">
              <span>API key {provider.hasKey && <em>— a saved key exists; paste a new one to replace it</em>}</span>
              <div className="path">
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={apiKey}
                  placeholder={provider.hasKey ? "••••••••••••" : provider.keyOptional ? "The key you set, if any" : "Paste your key"}
                  onChange={(e) => setApiKey(e.target.value)}
                />
                <button type="button" className="btn secondary" disabled={busy !== null || (needsKey && !apiKey.trim())} onClick={() => void findModels()}>
                  {busy === "models" ? "Checking…" : models ? "Check again" : "Connect"}
                </button>
              </div>
              {provider.keyUrl && (
                <span className="hint">
                  No key yet?{" "}
                  <a href={provider.keyUrl} target="_blank" rel="noreferrer">
                    Get one from {provider.label} ↗
                  </a>
                </span>
              )}
              {provider.keyOptional && <span className="hint">The key you set in {provider.label}. Leave it empty if you turned its key check off.</span>}
            </label>
          )}

          {provider.kind === "local" && busy === "models" && <p className="muted">Looking for models…</p>}
          {provider.kind === "local" && !provider.keyOptional && !models && busy !== "models" && (
            <div className="actions">
              <button type="button" className="btn secondary" onClick={() => void findModels()}>Try again</button>
            </div>
          )}

          {provider.keepAlive !== undefined && (
            <label className="field">
              <span>Keep the model loaded</span>
              <input value={keepAlive} spellCheck={false} placeholder="Ollama's own setting (5m unless you changed it)" onChange={(e) => setKeepAlive(e.target.value)} />
              <span className="hint">
                Sent with every request: how long {provider.label} keeps the model in memory afterwards. 10m or 24h, seconds like 3600, -1 to keep it loaded, 0 to unload it right away.
              </span>
            </label>
          )}

          {models && models.length > 0 && (
            <>
              <label className="field">
                <span>Model</span>
                <select
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value);
                    setTest({ kind: "idle" });
                  }}
                >
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                      {m.recommended ? " — recommended" : ""}
                    </option>
                  ))}
                </select>
              </label>

              <div className="field">
                <div className="actions">
                  <button type="button" className="btn secondary" disabled={!model || test.kind === "running"} onClick={() => void runTest()}>
                    {test.kind === "running" ? "Testing…" : test.kind === "idle" ? "Send a test message" : "Test again"}
                  </button>
                  {test.kind === "idle" && <span className="hint">Checks that the model answers before you save it.</span>}
                </div>
                {test.kind !== "idle" && (
                  <div className={`reply ${test.kind}`} aria-live="polite">
                    {test.text || (test.kind === "running" ? <span className="muted thinking">{test.thinking ? "Thinking" : "Waiting for the model"}</span> : null)}
                    {test.kind === "ok" && <div className="reply-meta ok">Replied in {(test.ms / 1000).toFixed(1)}s. This model works.</div>}
                    {test.kind === "error" && <div className="reply-meta error-text">{test.message}</div>}
                  </div>
                )}
              </div>
            </>
          )}

          {error && <p className="alert error" role="alert">{error}</p>}

          {!provider.keyOptional && (
            <details className="advanced">
              <summary>Advanced</summary>
              <label className="field">
                <span>Server address</span>
                <input value={baseUrl} spellCheck={false} onChange={(e) => setBaseUrl(e.target.value)} />
              </label>
            </details>
          )}
        </div>
      )}

      <div className="actions">
        <button type="button" className="btn" disabled={test.kind !== "ok" || busy !== null} onClick={() => void saveAndContinue()}>
          {busy === "save" ? "Saving…" : state.configured ? "Save" : "Save and continue"}
        </button>
        {onCancel && (
          <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>
        )}
        {test.kind !== "ok" && provider && models && <span className="hint">Send a test message first.</span>}
      </div>
    </section>
  );
}
