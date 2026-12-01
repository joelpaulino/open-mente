import { useState } from "react";
import * as api from "./api.ts";
import type { GoalInput, GoalKind, GoalSummary } from "./api.ts";

const KINDS: { value: GoalKind; label: string; hint: string }[] = [
  { value: "competence", label: "Get good at something", hint: "Build real competence, at your own pace" },
  { value: "course", label: "Pass a course", hint: "A class with a syllabus and exam dates" },
  { value: "exam", label: "Pass an exam", hint: "A certification, entrance or AP exam" },
  { value: "skill", label: "Practice a skill", hint: "Get better with feedback, like writing essays" },
  { value: "maintenance", label: "Keep a skill fresh", hint: "Stop something you know from fading" },
];

const STARTS: { value: NonNullable<GoalInput["selfEstimate"]> | null; label: string }[] = [
  { value: null, label: "Not sure" },
  { value: "new", label: "New to it" },
  { value: "some", label: "Some exposure" },
  { value: "rusty", label: "Rusty" },
  { value: "comfortable", label: "Comfortable with basics" },
];

const TARGETS: { value: GoalInput["targetLevel"]; label: string; hint: string }[] = [
  { value: "familiar", label: "Familiar", hint: "Follow explanations and recognize the key ideas" },
  { value: "working", label: "Working", hint: "Handle standard questions and tasks" },
  { value: "proficient", label: "Proficient", hint: "Apply it to situations you haven't seen" },
  { value: "expert", label: "Expert", hint: "Teach it and go beyond the standard material" },
];

const PLACEHOLDER: Record<GoalKind, string> = {
  competence: "Become competent at linear algebra",
  course: "Pass Intro to Art History (ARTH 101)",
  exam: "Pass the AP Calculus BC exam",
  skill: "Write clearer argumentative essays",
  maintenance: "Keep my statistics sharp",
};

function Options<T extends string>({
  name,
  value,
  options,
  onChange,
}: {
  name: string;
  value: T;
  options: { value: T; label: string; hint: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="options" role="radiogroup">
      {options.map((o) => (
        <label key={o.value} className={`option ${value === o.value ? "selected" : ""}`}>
          <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
          <span className="dot" aria-hidden="true" />
          <span className="option-label">{o.label}</span>
          <span className="option-hint">{o.hint}</span>
        </label>
      ))}
    </div>
  );
}

interface Props {
  first: boolean;
  weeklyHours: number;
  onCreated: (g: GoalSummary) => void;
  onCancel?: () => void;
}

/** Onboarding step 3 (and "New goal" later): what you want to learn, why, and how far. */
export function GoalForm({ first, weeklyHours, onCreated, onCancel }: Props) {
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
  const [sourceText, setSourceText] = useState("");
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
          ...(dated ? { integrity: noOutsideHelp ? "no_outside_help" : "feedback", sourceText: sourceText.trim() || null } : {}),
        }),
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="page" onSubmit={(e) => void submit(e)}>
      <div className="page-head">
        <h1>{first ? "Set your first goal" : "New goal"}</h1>
        <p className="lede">Be specific. "Pass ARTH 101 with a B" gives your tutor more to work with than "learn art".</p>
      </div>

      <div className="section">
        <h2>What you want</h2>
        <fieldset>
          <legend>Kind of goal</legend>
          <Options name="kind" value={kind} options={KINDS} onChange={setKind} />
        </fieldset>
        <label className="field">
          <span>Your goal</span>
          <input value={statement} required maxLength={200} placeholder={PLACEHOLDER[kind]} onChange={(e) => setStatement(e.target.value)} />
        </label>
        <label className="field">
          <span>Why it matters to you <em>optional, but it helps your tutor</em></span>
          <textarea rows={2} value={why} maxLength={1000} placeholder="e.g. I start ML coursework next term" onChange={(e) => setWhy(e.target.value)} />
        </label>
      </div>

      {dated && (
        <div className="section">
          <h2>{kind === "exam" ? "Exam outline" : "Syllabus"}</h2>
          <label className="field">
            <span>
              Paste {kind === "exam" ? "the exam outline or spec" : "your course syllabus"} <em>optional, but your roadmap follows it exactly</em>
            </span>
            <textarea rows={5} value={sourceText} maxLength={60000} placeholder="Weeks, units, readings, exam and due dates…" onChange={(e) => setSourceText(e.target.value)} />
          </label>
        </div>
      )}

      <div className="section">
        <h2>Time</h2>
        <div className="grid-2">
          <label className="field">
            <span>{dated ? (kind === "exam" ? "Exam date" : "Final exam or course end") : "Deadline"} {!dated && <em>optional</em>}</span>
            <input type="date" value={deadline} min={today} required={dated} onChange={(e) => setDeadline(e.target.value)} />
          </label>
          <label className="field">
            <span>Hours per week</span>
            <input type="number" min={0.5} max={80} step={0.5} value={hours} required onChange={(e) => setHours(Number(e.target.value))} />
          </label>
        </div>
      </div>

      <div className="section">
        <h2>Level</h2>
        <fieldset className="field">
          <legend>Where you're starting <em>— the diagnostic checks this either way</em></legend>
          <div className="pills" role="radiogroup">
            {STARTS.map((s) => (
              <label key={s.label} className={`pill ${start === s.value ? "selected" : ""}`}>
                <input type="radio" name="start" checked={start === s.value} onChange={() => setStart(s.value)} />
                {s.label}
              </label>
            ))}
          </div>
          {start && (
            <input value={startNote} maxLength={500} placeholder="Anything specific? e.g. took Calc II five years ago" onChange={(e) => setStartNote(e.target.value)} />
          )}
        </fieldset>
        <fieldset className="field">
          <legend>How good you want to get</legend>
          <Options name="target" value={target} options={TARGETS} onChange={setTarget} />
          <input value={targetNote} maxLength={500} placeholder="What would prove it? e.g. read ML papers without stalling" onChange={(e) => setTargetNote(e.target.value)} />
        </fieldset>
      </div>

      <div className="section">
        <h2>How your tutor works</h2>
        <div className="cards" role="radiogroup">
          <label className={`card-choice ${mode === "relaxed" ? "selected" : ""}`}>
            <input type="radio" name="mode" checked={mode === "relaxed"} onChange={() => setMode("relaxed")} />
            <span className="option-label">Relaxed</span>
            <span className="option-hint">Checkpoints and reviews are advice. You can skip ahead.</span>
          </label>
          <label className={`card-choice ${mode === "strict" ? "selected" : ""}`}>
            <input type="radio" name="mode" checked={mode === "strict"} onChange={() => setMode("strict")} />
            <span className="option-label">Strict</span>
            <span className="option-hint">Pass a checkpoint to unlock what's next. Due reviews come first.</span>
          </label>
        </div>
        {dated && (
          <label className="check">
            <input type="checkbox" checked={noOutsideHelp} onChange={(e) => setNoOutsideHelp(e.target.checked)} />
            <span>
              My {kind} doesn't allow outside help on graded work.
              <em> Your tutor never writes graded work for you either way. With this on, it won't look at graded work at all.</em>
            </span>
          </label>
        )}
      </div>

      {error && <p className="alert error" role="alert">{error}</p>}
      <div className="actions">
        <button type="submit" className="btn" disabled={busy || !statement.trim()}>{busy ? "Saving…" : "Create goal"}</button>
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}
