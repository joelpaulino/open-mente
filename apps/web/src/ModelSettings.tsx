import { useEffect, useState } from "react";
import * as api from "./api.ts";
import { InProgressWarning } from "./InProgressWarning.tsx";
import type { AvailableModel, Estimate, Role } from "./api.ts";
import { costText, invalidateActionEstimates, modelsText } from "./CostEstimate.tsx";

const ROLES: { role: Role; label: string; hint: string; advice: string }[] = [
  {
    role: "planner",
    label: "Planner",
    hint: "Builds and adjusts your roadmap.",
    advice: "Use your strongest model. Plans from small local models often miss important topics.",
  },
  { role: "tutor", label: "Tutor", hint: "Teaches your lessons.", advice: "A strong, fast model works best." },
  { role: "grader", label: "Grader", hint: "Grades essays and open answers against a rubric.", advice: "Use a strong model; grades should be consistent." },
  { role: "drill", label: "Drills", hint: "Makes flashcards and quick practice.", advice: "A cheap or local model is fine here." },
];

interface Props {
  onChangePrimary: () => void;
  onDone: () => void;
}

/** Settings → Models: the main model, plus an optional model per job (DESIGN §6). */
export function ModelSettings({ onChangePrimary, onDone }: Props) {
  const [primary, setPrimary] = useState<string | null>(null);
  const [available, setAvailable] = useState<AvailableModel[] | null>(null);
  const [roles, setRoles] = useState<Partial<Record<Role, string>>>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ plan: Estimate; session: Estimate } | null>(null);

  // What the current choices (saved or not) would cost: shown before saving (DESIGN §13.3).
  useEffect(() => {
    if (available === null) return;
    let live = true;
    const timer = setTimeout(() => {
      api
        .previewEstimate(Object.fromEntries(ROLES.map(({ role }) => [role, roles[role] ?? null])))
        .then((p) => live && setPreview(p))
        .catch(() => live && setPreview(null));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [roles, available]);

  useEffect(() => {
    api
      .getRoles()
      .then((r) => {
        setPrimary(r.primary);
        setRoles(r.roles);
        setAvailable(r.available);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const byProvider = new Map<string, AvailableModel[]>();
  for (const m of available ?? []) byProvider.set(m.provider, [...(byProvider.get(m.provider) ?? []), m]);
  const stale = (ref: string | undefined) => !!ref && !!available && !available.some((m) => m.ref === ref);

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await api.saveRoles(Object.fromEntries(ROLES.map(({ role }) => [role, roles[role] ?? null])));
      invalidateActionEstimates();
      setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page">
      <div className="page-head">
        <h1>Models</h1>
        <InProgressWarning />
        <p className="lede">Your main model does everything by default. You can give a job to a different model, like a strong one for planning and a cheap one for drills.</p>
      </div>

      <div className="panel">
        <div className="head-row">
          <div>
            <h2>Main model</h2>
            <code>{primary ?? "not set"}</code>
          </div>
          <button type="button" className="btn secondary small" onClick={onChangePrimary}>Change</button>
        </div>
      </div>

      <div className="section">
        <h2>Model for each job</h2>
        {available === null && !error && <p className="muted thinking">Checking which models you can use</p>}
        {available && (
          <div className="roles">
            {ROLES.map(({ role, label, hint, advice }) => (
              <label key={role} className="role-row">
                <div>
                  <div className="option-label">{label}</div>
                  <div className="option-hint">{hint} {advice}</div>
                  {stale(roles[role]) && <div className="error-text">{roles[role]} isn't available right now; the main model will be used.</div>}
                </div>
                <select
                  value={roles[role] ?? ""}
                  onChange={(e) => {
                    setSaved(false);
                    setRoles({ ...roles, [role]: e.target.value || undefined });
                  }}
                >
                  <option value="">Main model{primary ? ` (${primary})` : ""}</option>
                  {[...byProvider].map(([provider, models]) => (
                    <optgroup key={provider} label={provider}>
                      {models.map((m) => (
                        <option key={m.ref} value={m.ref}>
                          {m.label}
                          {m.recommended ? " — recommended" : ""}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            ))}
          </div>
        )}
        {preview && (
          <div className="estimate-preview" aria-live="polite">
            <div><span className="muted">Building a roadmap</span> <strong title={modelsText(preview.plan)}>{costText(preview.plan)}</strong></div>
            <div><span className="muted">A lesson</span> <strong title={modelsText(preview.session)}>{costText(preview.session)}</strong></div>
            <p className="hint">
              With the models chosen above{preview.session.calibrated ? ", based on your own lessons" : "; a rough estimate until you've done a few lessons"}.
            </p>
          </div>
        )}
        <p className="hint">Only models from connected providers are listed. To add one, use <strong>Change</strong> above and connect another provider.</p>
      </div>

      {error && <p className="alert error" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="btn" disabled={busy || available === null} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </button>
        <button type="button" className="btn ghost" onClick={onDone}>Done</button>
        {saved && <span className="hint">✓ Saved</span>}
      </div>
    </section>
  );
}
