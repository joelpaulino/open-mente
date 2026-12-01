import { useState } from "react";
import * as api from "./api.ts";
import type { GoalInput, GoalKind, GoalSummary } from "./api.ts";

const KINDS: { value: GoalKind; label: string; hint: string }[] = [
  { value: "competence", label: "Get good at something", hint: "e.g. become competent at linear algebra" },
  { value: "course", label: "Pass a course", hint: "a class with a syllabus and exam dates" },
  { value: "exam", label: "Pass an exam", hint: "a certification, entrance or AP exam" },
  { value: "skill", label: "Practice a skill", hint: "e.g. write better essays" },
  { value: "maintenance", label: "Keep a skill fresh", hint: "stop something you know from fading" },
];

const STARTS = [
  { value: "new", label: "New to it" },
  { value: "some", label: "Some exposure" },
  { value: "rusty", label: "Learned it before, but rusty" },
  { value: "comfortable", label: "Comfortable with the basics" },
] as const;

const TARGETS = [
  { value: "familiar", label: "Familiar", hint: "follow explanations and recognize the key ideas" },
  { value: "working", label: "Working", hint: "handle standard questions and tasks" },
  { value: "proficient", label: "Proficient", hint: "apply it to situations you haven't seen" },
  { value: "expert", label: "Expert", hint: "teach it and go beyond the standard material" },
] as const;

const PLACEHOLDER: Record<GoalKind, string> = {
  competence: "Become competent at linear algebra",
  course: "Pass Intro to Art History (ARTH 101)",
  exam: "Pass the AP Calculus BC exam",
  skill: "Write clearer argumentative essays",
  maintenance: "Keep my statistics sharp",
};

interface Props {
  weeklyHours: number;
  onCreated: (g: GoalSummary) => void;
  onCancel?: () => void;
}

/** Onboarding step 3: what you want to learn, why, and how far. */
export function GoalForm({ weeklyHours, onCreated, onCancel }: Props) {
  const [kind, setKind] = useState<GoalKind>("competence");
  const [statement, setStatement] = useState("");
  const [why, setWhy] = useState("");
  const [deadline, setDeadline] = useState("");
  const [hours, setHours] = useState(Math.max(0.5, Math.round(weeklyHours * 2) / 2) || 3);
  const [start, setStart] = useState<GoalInput["selfEstimate"]>(null);
  const [startNote, setStartNote] = useState("");
  const [target, setTarget] = useState<GoalInput["targetLevel"]>("working");
  const [targetNote, setTargetNote] = useState("");
  const [mode, setMode] = useState<GoalInput["mode"]>("relaxed");
  const [noOutsideHelp, setNoOutsideHelp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dated = kind === "course" || kind === "exam";
  const today = new Date().toISOString().slice(0, 10);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onCreated(
        await api.createGoal({
          kind,
          statement: statement.trim(),
          why: why.trim() || null,
          deadline: deadline || null,
          weeklyHours: hours,
          selfEstimate: start,
          selfEstimateNote: startNote.trim() || null,
          targetLevel: target,
          targetNote: targetNote.trim() || null,
          mode,
          ...(dated ? { integrity: noOutsideHelp ? "no_outside_help" : "feedback" } : {}),
        }),
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={(e) => void submit(e)}>
      <header>
        <p className="eyebrow">Step 3 of 3</p>
        <h1>Set your first goal</h1>
        <p className="lede">Be specific. "Pass ARTH 101 with a B" gives your tutor more to work with than "learn art".</p>
      </header>

      <fieldset className="field">
        <legend>What kind of goal is it?</legend>
        <div className="choices">
          {KINDS.map((k) => (
            <label key={k.value} className={`choice ${kind === k.value ? "selected" : ""}`}>
              <input type="radio" name="kind" value={k.value} checked={kind === k.value} onChange={() => setKind(k.value)} />
              <span className="choice-label">{k.label}</span>
              <span className="choice-hint">{k.hint}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <label className="field">
        <span>Your goal</span>
        <input value={statement} required maxLength={200} placeholder={PLACEHOLDER[kind]} onChange={(e) => setStatement(e.target.value)} />
      </label>

      <label className="field">
        <span>Why does it matter to you? <em>(optional, but it helps your tutor)</em></span>
        <textarea rows={2} value={why} maxLength={1000} onChange={(e) => setWhy(e.target.value)} />
      </label>

      <div className="grid-2">
        <label className="field">
          <span>{dated ? (kind === "exam" ? "Exam date" : "Final exam or course end date") : "Deadline"} {!dated && <em>(optional)</em>}</span>
          <input type="date" value={deadline} min={today} required={dated} onChange={(e) => setDeadline(e.target.value)} />
        </label>
        <label className="field">
          <span>Hours per week for this goal</span>
          <input type="number" min={0.5} max={80} step={0.5} value={hours} required onChange={(e) => setHours(Number(e.target.value))} />
        </label>
      </div>

      <div className="grid-2">
        <label className="field">
          <span>Where are you starting? <em>(optional)</em></span>
          <select value={start ?? ""} onChange={(e) => setStart((e.target.value || null) as GoalInput["selfEstimate"])}>
            <option value="">I'm not sure; let the diagnostic find out</option>
            {STARTS.map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </select>
          {start && <input value={startNote} maxLength={500} placeholder="Anything specific? e.g. took Calc II five years ago" onChange={(e) => setStartNote(e.target.value)} />}
        </label>
        <label className="field">
          <span>How good do you want to get?</span>
          <select value={target} onChange={(e) => setTarget(e.target.value as GoalInput["targetLevel"])}>
            {TARGETS.map((t) => (
              <option key={t.value} value={t.value}>{t.label}: {t.hint}</option>
            ))}
          </select>
          <input value={targetNote} maxLength={500} placeholder="What would prove it? e.g. read ML papers without stalling" onChange={(e) => setTargetNote(e.target.value)} />
        </label>
      </div>

      <fieldset className="field">
        <legend>How strict should your tutor be?</legend>
        <div className="choices two">
          <label className={`choice ${mode === "relaxed" ? "selected" : ""}`}>
            <input type="radio" name="mode" checked={mode === "relaxed"} onChange={() => setMode("relaxed")} />
            <span className="choice-label">Relaxed</span>
            <span className="choice-hint">Checkpoints and reviews are advice. You can skip ahead.</span>
          </label>
          <label className={`choice ${mode === "strict" ? "selected" : ""}`}>
            <input type="radio" name="mode" checked={mode === "strict"} onChange={() => setMode("strict")} />
            <span className="choice-label">Strict</span>
            <span className="choice-hint">Pass a checkpoint to unlock what's next. Due reviews come first.</span>
          </label>
        </div>
      </fieldset>

      {dated && (
        <label className="check">
          <input type="checkbox" checked={noOutsideHelp} onChange={(e) => setNoOutsideHelp(e.target.checked)} />
          <span>
            My {kind} doesn't allow outside help on graded work.
            <em> Your tutor never writes graded work for you either way. With this on, it won't look at graded work at all.</em>
          </span>
        </label>
      )}

      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="actions">
        <button type="submit" disabled={busy || !statement.trim()}>{busy ? "Saving…" : "Create goal"}</button>
        {onCancel && <button type="button" className="link" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}
