import { useState } from "react";
import * as api from "./api.ts";
import { GRADES, gradeLabel, type ExtensionView, type Goal, type GoalInput, type GoalKind, type GoalSummary, type SchoolGrade } from "./api.ts";
import { gradeInText } from "./gradeInText.ts";
import { RaiseTarget } from "./RaiseTarget.tsx";
import { FileTextButton } from "./FileTextButton.tsx";
import { InlineText } from "./MathText.tsx";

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
  /** The grade of the learner the goal is for, if they have one: what "the learner's grade" means in the grade menu. */
  learnerGrade?: SchoolGrade | null;
  /** Edit an existing goal instead of creating one. */
  editing?: Goal;
  /** The editing goal's roadmap: none approved yet, approved but unstarted (can be rebuilt), or started. */
  roadmap?: "none" | "unstarted" | "started";
  /** Additions proposed for a higher target, waiting for review (started goals). */
  extension?: ExtensionView | null;
  /** The target was raised: reload the goal. */
  onRaised?: () => void;
  /** Additions were proposed or discarded: refresh the goal without leaving this page. */
  onProposalChanged?: () => void;
  onCreated: (g: GoalSummary) => void;
  onDeleted?: () => void;
  onCancel?: () => void;
}

/** Onboarding step 3, "New goal", and "Edit goal": what you want to learn, why, and how far. */
export function GoalForm({ first, weeklyHours, learnerGrade = null, editing, roadmap = "none", extension = null, onRaised, onProposalChanged, onCreated, onDeleted, onCancel }: Props) {
  const [kind, setKind] = useState<GoalKind>(editing?.kind ?? "competence");
  const [statement, setStatement] = useState(editing?.statement ?? "");
  const [why, setWhy] = useState(editing?.why ?? "");
  const [deadline, setDeadline] = useState(editing?.deadline ?? "");
  const [hours, setHours] = useState(editing?.weeklyHours ?? (Math.max(0.5, Math.round(weeklyHours * 2) / 2) || 3));
  const [start, setStart] = useState<GoalInput["selfEstimate"]>(editing?.selfEstimate ?? null);
  const [startNote, setStartNote] = useState(editing?.selfEstimateNote ?? "");
  const [target, setTarget] = useState<GoalInput["targetLevel"]>(editing?.targetLevel ?? "working");
  const [targetNote, setTargetNote] = useState(editing?.targetNote ?? "");
  const [chosenGrade, setGrade] = useState<SchoolGrade | "">(editing?.grade ?? "");
  // A new goal that names a grade ("a 7th grade math course for my 7th grader") is for that grade, until the menu says otherwise.
  const [gradeTouched, setGradeTouched] = useState(false);
  const namedGrade = editing || gradeTouched ? null : gradeInText(statement);
  const grade: SchoolGrade | "" = namedGrade ?? chosenGrade;
  const [mode, setMode] = useState<GoalInput["mode"]>(editing?.mode ?? "relaxed");
  const [noOutsideHelp, setNoOutsideHelp] = useState(editing?.integrity === "no_outside_help");
  const [sourceText, setSourceText] = useState("");
  const [busy, setBusy] = useState(false);
  /** A PDF chosen as the goal's document: read whole (every page, and its figures) once the goal exists (D97). */
  const [pdf, setPdf] = useState<File | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  /** The goal was made, but its document (or part of it) wasn't kept: said before going on to the goal. */
  const [docProblem, setDocProblem] = useState<{ goal: api.GoalSummary; message: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dated = kind === "course" || kind === "exam";
  /** The document is material to learn from (kept whole, with its figures, D97), not a syllabus or an exam outline. */
  const wholePdf = !dated;
  // The goal, target and starting point are what the roadmap was planned from (DESIGN D44).
  const started = !!editing && roadmap === "started";
  const scope = {
    statement: statement.trim(),
    selfEstimate: start,
    // Without a starting point the note isn't shown; keep a stored one rather than clear it unasked.
    selfEstimateNote: start ? startNote.trim() || null : start === (editing?.selfEstimate ?? null) ? editing?.selfEstimateNote ?? null : null,
    targetLevel: target,
    targetNote: targetNote.trim() || null,
  };
  const rescoped =
    !!editing &&
    roadmap === "unstarted" &&
    (scope.statement !== editing.statement ||
      scope.selfEstimate !== (editing.selfEstimate ?? null) ||
      scope.selfEstimateNote !== (editing.selfEstimateNote ?? null) ||
      scope.targetLevel !== editing.targetLevel ||
      scope.targetNote !== (editing.targetNote ?? null));
  const today = new Date().toISOString().slice(0, 10);

  async function remove() {
    if (!editing) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteGoal(editing.slug);
      onDeleted?.();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        onCreated(
          await api.updateGoal(editing.slug, {
            ...(started ? {} : scope),
            ...(rescoped ? { rebuild: true } : {}),
            why: why.trim() || null,
            deadline: deadline || null,
            weeklyHours: hours,
            mode,
            grade: grade || null,
            ...(dated ? { integrity: noOutsideHelp ? "no_outside_help" : "feedback" } : {}),
          }),
        );
        return;
      }
      const created = await api.createGoal({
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
          grade: grade || null,
          sourceText: sourceText.trim() || null,
          ...(dated ? { integrity: noOutsideHelp ? "no_outside_help" : "feedback" } : {}),
        });
      // The course document, whole: its pages, then its figures one by one. The goal stands if this fails; it says so.
      if (wholePdf && pdf && sourceText.trim()) {
        try {
          const { readCourseDocument } = await import("./pdfFigures.ts");
          setReading(`Reading ${pdf.name}…`);
          const doc = await readCourseDocument(await pdf.arrayBuffer(), (page, pages) => setReading(`Reading ${pdf.name}: page ${page} of ${pages}…`));
          await api.saveDocument(created.goal.slug, pdf.name.replace(/\.[^.]+$/, ""), doc.pages);
          let lost = 0;
          for (const [i, figure] of doc.figures.entries()) {
            setReading(`Keeping its figures: ${i + 1} of ${doc.figures.length}…`);
            await api.addFigure(created.goal.slug, figure).catch(() => lost++);
          }
          const goal = await api.getGoal(created.goal.slug);
          const notes = [
            lost ? `${lost} of its ${doc.figures.length} figures couldn't be kept` : null,
            doc.cut ? `its last ${doc.cut} pages are past the ${doc.pages.length} a document keeps` : null,
          ].filter(Boolean);
          if (notes.length) setDocProblem({ goal, message: `Your goal is made and ${pdf.name} is kept with it, but ${notes.join(", and ")}.` });
          else onCreated(goal);
          return;
        } catch {
          // The goal stands, with the first part of the document as its text: say so before going on to it.
          setDocProblem({ goal: created, message: `Your goal is made, but ${pdf.name} couldn't be kept whole with its figures. The roadmap will be planned from the text in the box (its first part), and lessons won't have its pages or figures.` });
          return;
        }
      }
      onCreated(created);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      setReading(null);
    }
  }

  if (docProblem) {
    return (
      <section className="page">
        <div className="panel">
          <h2>About your document</h2>
          <p role="alert">{docProblem.message}</p>
          <div className="actions">
            <button type="button" className="btn" onClick={() => onCreated(docProblem.goal)}>Go to your goal</button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <form className="page" onSubmit={(e) => void submit(e)}>
      <div className="page-head">
        <h1>{editing ? "Edit goal" : first ? "Set your first goal" : "New goal"}</h1>
        <p className="lede">
          {editing
            ? started
              ? "Your roadmap and progress belong to this goal, so what it was planned for stays fixed. Time and how your tutor works can change any time. To change the rest, start the roadmap over from the goal page (that deletes your progress on it)."
              : "Changes apply right away. If you have a roadmap, its time estimate updates to match."
            : 'Be specific. "Pass ARTH 101 with a B" gives your tutor more to work with than "learn art".'}
        </p>
      </div>

      <div className="section">
        <h2>What you want</h2>
        {editing ? (
          <p className="hint">
            Kind: <strong>{KINDS.find((k) => k.value === kind)?.label}</strong>. To change the kind, create a new goal.
          </p>
        ) : (
          <fieldset>
            <legend>Kind of goal</legend>
            <Options name="kind" value={kind} options={KINDS} onChange={setKind} />
          </fieldset>
        )}
        {started ? (
          <p className="hint">
            Your goal: <strong>{editing!.statement}</strong>. To learn something else, create a new goal.
          </p>
        ) : (
          <label className="field">
            <span>Your goal</span>
            <input value={statement} required maxLength={200} placeholder={PLACEHOLDER[kind]} onChange={(e) => setStatement(e.target.value)} />
            {/* Said here, where it was written, not only at the Grade menu further down. */}
            {namedGrade && <span className="hint" role="status">This will be taught and shown for {gradeLabel(namedGrade)}, from what you wrote. Not for a student in that grade? Change it under Grade below.</span>}
          </label>
        )}
        <label className="field">
          <span>Why it matters to you <em>optional, but it helps your tutor</em></span>
          <textarea rows={2} value={why} maxLength={1000} placeholder="e.g. I start ML coursework next term" onChange={(e) => setWhy(e.target.value)} />
        </label>
      </div>

      {!editing && (
        <div className="section">
          <h2>{kind === "exam" ? "Exam outline" : dated ? "Syllabus" : "Start from a document"}</h2>
          <label className="field">
            <span>
              {kind === "exam"
                ? "Upload or paste the exam outline or spec"
                : dated
                  ? "Upload or paste your course syllabus"
                  : "Notes, a course outline or a reading list"}{" "}
              <em>{dated ? "optional, but your roadmap follows it exactly" : "optional: your roadmap is built around what it covers"}</em>
            </span>
            {/* (A syllabus or an exam outline says what a course covers: it isn't what is taught from, so it stays text.) */}
            <FileTextButton maxChars={60000} onText={(text) => setSourceText(text)} {...(wholePdf ? { onPdf: setPdf } : {})} />
            {wholePdf && pdf && (
              <span className="hint">
                The whole of <strong>{pdf.name}</strong> is kept with this goal, with its figures: your roadmap is planned from all of it, and lessons teach from the pages about each concept and show
                its figures. The box below shows the first part; what is used is the PDF itself, whatever you change there.{" "}
                <button type="button" className="link" onClick={() => setPdf(null)}>Use only the text below</button>
              </span>
            )}
            <textarea
              rows={5}
              value={sourceText}
              maxLength={60000}
              placeholder={dated ? "Weeks, units, readings, exam and due dates…" : "Or paste it here"}
              onChange={(e) => setSourceText(e.target.value)}
            />
          </label>
        </div>
      )}

      <div className="section">
        <h2>Time</h2>
        <div className="grid-2">
          <div className="field">
            <label htmlFor="goal-deadline">
              <span>{dated ? (kind === "exam" ? "Exam date" : "Final exam or course end") : "Deadline"} <em>optional</em></span>
            </label>
            <div className="date-row">
              <input id="goal-deadline" type="date" className={deadline ? "" : "unset"} value={deadline} {...(editing ? {} : { min: today })} onChange={(e) => setDeadline(e.target.value)} />
              {deadline && <button type="button" className="btn ghost small" onClick={() => setDeadline("")}>Clear</button>}
            </div>
            <span className="hint">
              {deadline ? "The plan is paced to this date." : "No date set: your finish date comes from your hours per week and the roadmap's estimate."}
            </span>
          </div>
          <label className="field">
            <span>Hours per week</span>
            <input type="number" min={0.5} max={80} step={0.5} value={hours} required onChange={(e) => setHours(Number(e.target.value))} />
          </label>
        </div>
      </div>

      {/* A research space's level is chosen on its own page (D66), and it has no roadmap to plan for one. */}
      {!editing?.space && (
        <div className="section">
          <h2>Grade</h2>
          <label className="field">
            <span>Teach this at <em>optional</em></span>
            <select value={grade} onChange={(e) => (setGradeTouched(true), setGrade(e.target.value as SchoolGrade | ""))}>
              <option value="">{learnerGrade ? `The learner's grade (${gradeLabel(learnerGrade)})` : "No particular grade"}</option>
              {GRADES.map((g) => (
                <option key={g} value={g}>{g === "K" ? "Kindergarten" : `Grade ${g}`}</option>
              ))}
            </select>
          </label>
          <p className="hint">Lessons, problems and feedback are written for a student of that age. It applies to lessons made from now on.</p>
        </div>
      )}
      {editing?.space ? null : started ? (
        <div className="section">
          {/* A space's level is its depth, and the chooser below says which one it's at. */}
          <h2>{editing!.space ? "Depth" : "Level"}</h2>
          {!editing!.space && (
            <p className="hint">
              Target: <strong>{TARGETS.find((t) => t.value === editing!.targetLevel)?.label}</strong>
              {editing!.targetNote ? <> (<InlineText text={editing!.targetNote} />)</> : ""}. Your roadmap was planned for this level.
            </p>
          )}
          <RaiseTarget goal={editing!} pending={extension} onApproved={() => onRaised?.()} onChanged={() => onProposalChanged?.()} />
          <p className="hint">Where you started no longer applies: your roadmap now goes by what you've shown in practice and checks.</p>
        </div>
      ) : (
        <div className="section">
          <h2>Level</h2>
          <fieldset className="field">
            <legend>Where you're starting <em>— optional; if you skip it, the plan starts with a short review of the basics</em></legend>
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
      )}

      <div className="section">
        <h2>How your tutor works</h2>
        <div className="cards" role="radiogroup">
          <label className={`card-choice ${mode === "relaxed" ? "selected" : ""}`}>
            <input type="radio" name="mode" checked={mode === "relaxed"} onChange={() => setMode("relaxed")} />
            <span className="option-label">Relaxed</span>
            <span className="option-hint">Skip around: study or practise any concept, any time. Checkpoints and reviews are advice.</span>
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

      {rescoped && (
        <p className="alert muted-alert" role="status">
          Your roadmap was planned for the goal as it was. Saving sends it back to a draft so you can build one for the new goal. Lessons and
          practice already prepared for it are removed (what they cost stays on the Usage page).
        </p>
      )}
      {error && <p className="alert error" role="alert">{error}</p>}
      <div className="actions">
        <button type="submit" className="btn" disabled={busy || !statement.trim()}>
          {busy ? (reading ?? "Saving…") : rescoped ? "Save and rebuild roadmap" : editing ? "Save changes" : "Create goal"}
        </button>
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
      </div>

      {editing && (
        <div className="section danger-zone">
          <h2>Delete goal</h2>
          {!confirmDelete ? (
            <div className="actions">
              <button type="button" className="btn danger secondary" onClick={() => setConfirmDelete(true)}>Delete this goal…</button>
              <span className="hint">Its roadmap, progress and reviews are removed, along with any topics broken down into their own roadmaps. Its files move to OpenMente's trash folder.</span>
            </div>
          ) : (
            <div className="panel confirm" role="alertdialog" aria-label="Confirm delete">
              <p>
                Delete <strong>{editing.statement}</strong>? Progress, reviews and the roadmap can't be restored in the app. The goal's files
                will be kept in <code>~/.openmente/trash</code>.
              </p>
              <div className="actions">
                <button type="button" className="btn danger" disabled={busy} onClick={() => void remove()}>
                  {busy ? "Deleting…" : "Delete goal"}
                </button>
                <button type="button" className="btn ghost" onClick={() => setConfirmDelete(false)}>Keep it</button>
              </div>
            </div>
          )}
        </div>
      )}
    </form>
  );
}
