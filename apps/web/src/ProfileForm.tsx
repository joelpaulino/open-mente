import { useEffect, useMemo, useState } from "react";
import * as api from "./api.ts";
import { GRADES, type Profile, type SchoolGrade, type Slot } from "./api.ts";

// Monday-first for display; values are JS weekdays (0 = Sunday).
const DAYS = [
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
  { value: 0, label: "Sunday" },
];
const LENGTHS = [15, 30, 45, 60, 90, 120, 180];

const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const zones: string[] = (() => {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return [browserZone];
  }
})();

const LANGUAGES = [
  ["en", "English"],
  ["es", "Español"],
  ["pt", "Português"],
  ["fr", "Français"],
  ["de", "Deutsch"],
  ["it", "Italiano"],
  ["zh", "中文"],
  ["ja", "日本語"],
  ["ko", "한국어"],
  ["hi", "हिन्दी"],
  ["ar", "العربية"],
] as const;

interface Props {
  initial: Profile | null;
  onSaved: (p: Profile) => void;
  onCancel?: () => void;
  /** Adding another learner (D99): a student of yours, with their own goals, progress and study times. */
  adding?: boolean;
}

/** Onboarding step 2 (and later, settings): language, time zone, and when you can study. */
export function ProfileForm({ initial, onSaved, onCancel, adding = false }: Props) {
  const browserLang = navigator.language.split("-")[0] ?? "en";
  const [name, setName] = useState(initial?.name ?? "");
  const [language, setLanguage] = useState(initial?.language ?? (LANGUAGES.some(([c]) => c === browserLang) ? browserLang : "en"));
  const [timezone, setTimezone] = useState(initial?.timezone ?? browserZone);
  const [grade, setGrade] = useState<SchoolGrade | "">(initial?.grade ?? "");
  const [slots, setSlots] = useState<Slot[]>(
    initial?.slots.length ? initial.slots : [{ weekday: 2, start: "19:00", minutes: 60 }, { weekday: 4, start: "19:00", minutes: 60 }],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const weeklyHours = useMemo(() => slots.reduce((s, x) => s + x.minutes, 0) / 60, [slots]);
  const update = (i: number, patch: Partial<Slot>) => setSlots(slots.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const profile: Profile = { name: name.trim() || null, language, timezone, slots, grade: grade || null };
      if (adding) {
        await api.addLearner(profile);
        onSaved(profile);
      } else onSaved(await api.saveProfile(profile));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="page" onSubmit={(e) => void submit(e)}>
      <div className="page-head">
        <h1>{adding ? "Add a learner" : initial ? "Study times & language" : "Tell us about you"}</h1>
        <p className="lede">
          {adding
            ? "Someone you teach: a child, a student. They get their own goals, progress, notebooks and study times; you switch between learners at the top of the sidebar."
            : "Your tutor plans lessons around the times you can actually study."}
        </p>
      </div>

      <div className="section">
        <h2>{adding ? "The learner" : "You"}</h2>
        <div className="grid-2">
          <label className="field">
            <span>{adding ? "Their name" : <>What should we call you? <em>optional</em></>}</span>
            <input value={name} maxLength={80} required={adding} onChange={(e) => setName(e.target.value)} autoComplete={adding ? "off" : "given-name"} />
          </label>
          <label className="field">
            <span>Language for teaching</span>
            <select value={language} onChange={(e) => setLanguage(e.target.value)}>
              {LANGUAGES.map(([code, label]) => (
                <option key={code} value={code}>{label}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          <span>School grade <em>optional</em></span>
          <select value={grade} onChange={(e) => setGrade(e.target.value as SchoolGrade | "")}>
            <option value="">No grade</option>
            {GRADES.map((g) => (
              <option key={g} value={g}>{g === "K" ? "Kindergarten" : `Grade ${g}`}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Time zone</span>
          <select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {zones.map((z) => (
              <option key={z} value={z}>{z.replace(/_/g, " ")}</option>
            ))}
          </select>
        </label>
      </div>

      <div className="section">
        <h2>{adding ? "When they can study" : "When you can study"}</h2>
        <ul className="slots" role="list">
          {slots.map((s, i) => (
            <li key={i}>
              <select aria-label="Day" value={s.weekday} onChange={(e) => update(i, { weekday: Number(e.target.value) })}>
                {DAYS.map((d) => (
                  <option key={d.value} value={d.value}>{d.label}</option>
                ))}
              </select>
              <input aria-label="Start time" type="time" value={s.start} required onChange={(e) => update(i, { start: e.target.value })} />
              <select aria-label="Length" value={s.minutes} onChange={(e) => update(i, { minutes: Number(e.target.value) })}>
                {LENGTHS.map((m) => (
                  <option key={m} value={m}>{m < 60 ? `${m} min` : `${m / 60} h`}</option>
                ))}
              </select>
              <button type="button" className="icon-btn" aria-label="Remove this study time" title="Remove" onClick={() => setSlots(slots.filter((_, j) => j !== i))}>
                ×
              </button>
            </li>
          ))}
        </ul>
        <div className="actions">
          <button type="button" className="btn secondary small" onClick={() => setSlots([...slots, { weekday: 6, start: "10:00", minutes: 60 }])}>
            + Add a time
          </button>
          <span className="hint">{weeklyHours ? `${weeklyHours.toFixed(1)} hours a week` : "Add at least one time"}</span>
        </div>
      </div>

      {initial && <ReminderSwitches />}

      {error && <p className="alert error" role="alert">{error}</p>}
      <div className="actions">
        <button type="submit" className="btn" disabled={busy || slots.length === 0}>
          {busy ? "Saving…" : adding ? "Add learner" : initial ? "Save" : "Save and continue"}
        </button>
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

/** Desktop reminders (P3): saved as soon as they're switched. */
function ReminderSwitches() {
  const [r, setR] = useState<api.ReminderSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.getReminders().then(setR).catch(() => setR(null));
  }, []);
  if (!r) return null;
  // One save at a time; on failure the switch goes back to what's actually saved.
  const toggle = (patch: Partial<api.ReminderSettings>) => {
    const before = r;
    setR({ ...r, ...patch });
    setSaving(true);
    setError(null);
    api
      .saveReminders(patch)
      .then(setR)
      .catch((e: Error) => {
        setR(before);
        setError(e.message);
      })
      .finally(() => setSaving(false));
  };
  return (
    <div className="section">
      <h2>Reminders</h2>
      <label className="check">
        <input type="checkbox" checked={r.sessions} disabled={saving} onChange={(e) => toggle({ sessions: e.target.checked })} />
        <span>15 minutes before each study time <em>— a desktop notification saying what's up next</em></span>
      </label>
      <label className="check">
        <input type="checkbox" checked={r.reviews} disabled={saving} onChange={(e) => toggle({ reviews: e.target.checked })} />
        <span>When 5 or more flashcards are due <em>— at most once a day, between 9:00 and 21:00</em></span>
      </label>
      <p className="hint">Shown by the OpenMente app while it's running (it starts at login).</p>
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  );
}
