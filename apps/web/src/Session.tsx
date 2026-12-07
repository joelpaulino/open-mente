import { HighlightNote } from "./HighlightNote.tsx";
import { LuChartSpline, LuClipboardList, LuFilePlus2, LuMessageCircleQuestion, LuNotebookPen, LuPlus } from "react-icons/lu";
import { TeachBack } from "./TeachBack.tsx";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import type { CheckResult, DueCard, PracticeItem, PrepareProgress, SessionStep, SessionSummary, SessionView } from "./api.ts";
import { MathText } from "./MathText.tsx";
import { ResourceTitle } from "./ResourceTitle.tsx";
import { ReportOutcome, ReportProblem } from "./ReportProblem.tsx";
import { PhoneAnswers, PhoneDraft } from "./PhoneLink.tsx";
import { standing } from "./GoalHome.tsx";
import { PanelResizer, useLessonPanel } from "./LessonPanel.tsx";
import { ProblemTools } from "./ProblemTools.tsx";
import { WorkedAnswer } from "./WorkedAnswer.tsx";
import { WorksheetMaker } from "./Worksheets.tsx";
import { anchorOf, fingerprint, useNoteMarks, type Anchor } from "./marks.ts";
import { NoteChoices } from "./NoteChoices.tsx";
import { ActionCost, useActionEstimates } from "./CostEstimate.tsx";
import { ItemCard } from "./Practice.tsx";
import { NotebookPane } from "./Notebooks.tsx";
import { selectionText } from "./selection.ts";
import { replyParts, type OfferedWorksheet } from "./suggested.ts";
import { TutorArtworks } from "./TutorArtworks.tsx";

// Graphs (GR1) need a math parser and a plotting library: loaded when the panel is first opened.
const GraphPanel = lazy(() => import("./Graph.tsx").then((m) => ({ default: m.GraphPanel })));
/** A selection that is one formula, which can be graphed. */
const oneFormula = (text: string) => /^\${1,2}[^$]+\${1,2}$/.test(text.trim()) && /[a-z]/i.test(text);
import { SuggestedGoals, useStartedGoals } from "./SuggestedGoals.tsx";

const STEP_ORDER: SessionStep[] = ["warmup", "learn", "check", "practice", "wrapup"];
const laterStep = (a: SessionStep | null | undefined, b: SessionStep) => (a && STEP_ORDER.indexOf(a) > STEP_ORDER.indexOf(b) ? a : b);
/** A misunderstanding is recorded as the tutor noted it ("thinks a fragment is…"): on the page it is named as what it is. */
const mixUp = (noted: string) => noted.replace(/^(thinks|believes)( that)? (?!of )/i, "the idea that ");

const STEP_LABEL: Record<SessionStep, string> = { warmup: "Warm-up", learn: "Explanation", check: "Check", practice: "Practice", wrapup: "Wrap-up" };

export function prepText(p: PrepareProgress | null): string {
  if (!p || p.stage === "planning") return "Choosing what to cover…";
  if (p.stage === "lesson") return "Writing the explanation…";
  if (p.stage === "practice") return `Making practice problems${p.detail ? ` (${p.detail})` : ""}…`;
  return "Ready.";
}

// ---------- warm-up: flashcard reviews ----------

function Reviews({ slug, cards, onDone }: { slug: string; cards: DueCard[]; onDone: () => void }) {
  const [queue, setQueue] = useState(cards);
  const [flipped, setFlipped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const card = queue[0];

  async function rate(rating: 1 | 2 | 3 | 4) {
    if (!card) return;
    setBusy(true);
    try {
      await api.reviewCard(slug, card.id, rating);
      setQueue(queue.slice(1));
      setDone(done + 1);
      setFlipped(false);
    } finally {
      setBusy(false);
    }
  }

  if (!card) {
    return (
      <div className="panel">
        <h2>Warm-up done</h2>
        <p className="muted">{done} card{done === 1 ? "" : "s"} reviewed. Spacing these out is what makes them stick.</p>
        <div className="actions"><button type="button" className="btn" onClick={onDone}>Continue</button></div>
      </div>
    );
  }
  return (
    <div className="panel flashcard">
      <div className="head-row">
        <span className="badge muted">Review {done + 1} of {done + queue.length}</span>
        <button type="button" className="btn ghost small" onClick={onDone}>Skip the rest</button>
      </div>
      <MathText text={card.front} className="card-face" />
      {flipped ? (
        <>
          <div className="card-back"><MathText text={card.back} /></div>
          <p className="hint">How well did you remember it?</p>
          <div className="actions ratings">
            {([[1, "Forgot"], [2, "Hard"], [3, "Good"], [4, "Easy"]] as const).map(([r, label]) => (
              <button key={r} type="button" className={`btn ${r === 3 ? "" : "secondary"}`} disabled={busy} onClick={() => void rate(r)}>{label}</button>
            ))}
          </div>
        </>
      ) : (
        <div className="actions"><button type="button" className="btn" onClick={() => setFlipped(true)}>Show answer</button></div>
      )}
    </div>
  );
}

// ---------- learn ----------

const SOURCE_KIND: Record<string, string> = { text: "Text", paper: "Paper", video: "Video", site: "Site", person: "Person", tool: "Tool" };

function SourceLine({ s }: { s: NonNullable<SessionView["sources"]>[number] }) {
  return (
    <>
      <span className="tag">{SOURCE_KIND[s.kind] ?? s.kind}</span>{" "}
      <ResourceTitle title={s.title} url={s.url} />
      {s.locator ? `, ${s.locator}` : ""}
    </>
  );
}

/** What a lesson's fixed parts are called (D101): by age band, and as they always were where there is none. */
const BLOCK_NAMES: Record<api.Band | "none", { explore: string; examples: string; roundup: string; mistakes: string }> = {
  k2: { explore: "Try it", examples: "Look", roundup: "Remember", mistakes: "Watch out" },
  "35": { explore: "Explore", examples: "Examples", roundup: "Round up", mistakes: "Watch out" },
  "68": { explore: "Explore", examples: "Examples", roundup: "Round up", mistakes: "Common mistakes" },
  "912": { explore: "Explore", examples: "Worked examples", roundup: "Key ideas", mistakes: "Common mistakes" },
  none: { explore: "Try it first", examples: "Worked examples", roundup: "Key ideas", mistakes: "Common mistakes" },
};

function LessonView({ lesson, sources = [], reading = null, band = null }: { lesson: NonNullable<SessionView["lesson"]>; sources?: NonNullable<SessionView["sources"]>; reading?: SessionView["reading"]; /** The age band the page is laid out for; null: none. */ band?: api.Band | null }) {
  const others = sources.filter((s) => s.id !== reading?.id);
  const names = BLOCK_NAMES[band ?? "none"];
  return (
    // The band chooses how the parts look (styles.css); the lesson's words are the same in every band.
    <div className="page lesson" {...(band ? { "data-band": band } : {})}>
      {reading && (
        <div className="panel reading">
          <h3>Read first</h3>
          <p><SourceLine s={reading} /></p>
          <p className="muted">This explanation is a guide to that reading, from your resources. Read it, then come back for the questions.</p>
        </div>
      )}
      {others.length > 0 && (
        <p className="muted lesson-sources">
          From your resources:{" "}
          {others.map((s, i) => (
            <span key={s.id}>{i > 0 ? " · " : ""}<SourceLine s={s} /></span>
          ))}
        </p>
      )}
      {lesson.tooBig && (
        <p className="alert muted-alert" role="note">
          <strong>This concept is too big for one lesson.</strong> {lesson.tooBig} You can give it its own roadmap with <strong>Break down</strong>, in the
          menu (⋮) at the end of its row on the goal page.
        </p>
      )}
      <MathText text={lesson.intro} className="lede" />
      {/* Written for a grade: what the app measured, so whoever is in charge can see it wasn't left to the model's say-so. */}
      {lesson.reading && (
        <p className="hint reading-level">
          Written for {api.gradeLabel(lesson.reading.for)}.{" "}
          {lesson.reading.grade !== null ? (Math.round(lesson.reading.grade) < 1 ? "It reads below grade 1" : `It reads at about grade ${Math.round(lesson.reading.grade)}`) : `Its sentences average ${Math.round(lesson.reading.sentenceWords)} words`}
          {lesson.reading.rewritten ? " (after being asked for again, simpler)" : ""}; the subject's own terms can raise that.
        </p>
      )}
      {/* Something to do before reading on: the explanation then answers what was just met. */}
      {(lesson.explore?.length ?? 0) > 0 && (
        <section className="lesson-block explore">
          <h2 className="block-banner">{names.explore}</h2>
          <ul className="explore-steps">{lesson.explore!.map((x, i) => <li key={i}><MathText text={x} /></li>)}</ul>
        </section>
      )}
      {lesson.sections.map((s, i) => (
        <section key={s.heading} className="lesson-section">
          <h2>{s.heading}</h2>
          {/* As in a textbook: a figure above the text that discusses it, numbered through the lesson, with a caption. */}
          <TutorArtworks works={s.artworks ?? []} figureFrom={lesson.sections.slice(0, i).reduce((n, x) => n + (x.artworks?.length ?? 0), 1)} />
          {/* Figures from the learner's own course document (D97): above the text written around them, with caption and page. */}
          {(s.figures?.length ?? 0) > 0 && (
            <div className="tutor-artworks lesson-figures doc-figures">
              {s.figures!.map((f) => (
                <figure key={f.id} className="artwork tutor-artwork">
                  <img src={api.figureImage(f.id)} alt={f.caption || `A figure from page ${f.page} of your document`} loading="lazy" />
                  <figcaption>
                    {f.caption && <span>{f.caption}</span>}
                    <span className="hint">From your course document, page {f.page}</span>
                  </figcaption>
                </figure>
              ))}
            </div>
          )}
          {/* The text, with its margin note beside it where there is room. */}
          <div className={`section-body${s.note ? " has-note" : ""}`}>
            <MathText text={s.body} />
            {s.note && <aside className="margin-note"><MathText text={s.note} /></aside>}
          </div>
          {/* The rule the section arrives at, apart from the reasoning that led to it. */}
          {s.rule && <div className="rule-box"><MathText text={s.rule} /></div>}
        </section>
      ))}
      {lesson.workedExamples.length > 0 && (
        <section className="lesson-section examples">
          <h2 className="block-banner">{names.examples}</h2>
          {lesson.workedExamples.map((ex, i) => (
            <div key={i} className="panel example">
              <div className="head-row">
                <span className="badge muted">Example {i + 1}</span>
                {ex.verified && (ex.code ? <span className="badge ok" title="The example code was run and passed its checks">✓ Code ran</span> : <span className="badge ok" title="The answer was checked with SymPy">✓ Answer checked</span>)}
              </div>
              <MathText text={ex.problem} />
              {ex.code && <pre className="code-example"><code>{ex.code}</code></pre>}
              <details>
                <summary>Work through it{ex.answer ? <> · answer <code>{ex.answer}</code></> : null}</summary>
                <MathText text={ex.steps} />
              </details>
            </div>
          ))}
        </section>
      )}
      <div className="grid-2">
        <div className="panel roundup">
          <h2 className="block-banner">{names.roundup}</h2>
          <ul className="rubric">{lesson.keyIdeas.map((k) => <li key={k}><MathText text={k} /></li>)}</ul>
        </div>
        {lesson.commonMistakes.length > 0 && (
          <div className="panel mistakes">
            <h2 className="block-banner">{names.mistakes}</h2>
            <ul className="rubric">{lesson.commonMistakes.map((k) => <li key={k}><MathText text={k} /></li>)}</ul>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- check understanding ----------

function CheckQuestion({ sessionId, index, question, problem = false, options, correctIndex, initial, band = null, onAsk, formulas = false }: { /** Put this question to the tutor. */ onAsk: (text: string) => void; /** A math or science question (not for the youngest, who give a number or a word): the answer box has the formula editor and symbols. */ formulas?: boolean; /** The age band the page is laid out for. */ band?: api.Band | null; sessionId: string; index: number; question: string; /** Worked out by hand: show the steps and the answer. */ problem?: boolean; /** Multiple choice: pick one; checked against the answer key. */ options?: string[] | undefined; /** Its key, once answered. */ correctIndex?: number | undefined; initial: CheckResult | undefined }) {
  const costs = useActionEstimates();
  const [answer, setAnswer] = useState(initial?.answer ?? "");
  const [result, setResult] = useState<CheckResult | null>(initial ?? null);
  const [rubric, setRubric] = useState<string[] | null>(null);
  /** A problem's final answer, shown once it is graded. */
  const [solution, setSolution] = useState<string | null>(null);
  const [key, setKey] = useState<number | undefined>(correctIndex);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appealing, setAppealing] = useState(false);
  // A result saved elsewhere (graded from the phone) is shown here too, unless something else is being written in this box.
  const savedSig = initial ? `${initial.score}|${initial.answer}` : "";
  useEffect(() => {
    if (!initial || (result && `${result.score}|${result.answer}` === savedSig)) return;
    if (answer.trim() && answer !== initial.answer && answer !== (result?.answer ?? "")) return;
    setResult(initial);
    setAnswer(initial.answer);
  }, [savedSig]);
  const [reason, setReason] = useState("");

  async function appeal() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.appealCheck(sessionId, index, reason.trim() || null);
      setResult(r.result);
      setAppealing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.checkAnswer(sessionId, index, answer);
      setResult(r.result);
      setRubric(r.rubric);
      setSolution(r.answer ?? null);
      setKey(r.correctIndex);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`panel check-question ${problem ? "problem" : ""}`} {...(band ? { "data-band": band } : {})}>
      <div className="head-row">
        {problem ? <span className="badge soft">Problem</span> : <span />}
        <ProblemTools parts={{ prompt: question, options }} onAsk={onAsk} />
      </div>
      <MathText text={question} />
      {options ? (
        <div className="options" role="radiogroup" aria-label="Choose one">
          {options.map((o, i) => {
            // Right and wrong are marked for the answer that was graded, not for a pick made since.
            // The key comes with the grade, or with the lesson when it was graded elsewhere (the phone, an earlier visit).
            const right = key ?? correctIndex;
            const state = result && right !== undefined ? (i === right ? "right" : String(i) === result.answer ? "wrong" : "") : "";
            return (
              <label key={i} className={`option ${String(i) === answer ? "selected" : ""} ${state}`}>
                <input type="radio" name={`check-${sessionId}-${index}`} checked={String(i) === answer} disabled={!!result} onChange={() => setAnswer(String(i))} />
                <span className="dot" aria-hidden="true" />
                <span className="option-label"><MathText text={o} /></span>
              </label>
            );
          })}
        </div>
      ) : formulas ? (
        // Math and science: formulas written in the math editor, and the symbols a keyboard lacks.
        <WorkedAnswer rows={problem ? 7 : 4} value={answer} onChange={setAnswer} placeholder={problem ? "Work it out: show your steps, then your answer" : "Explain in your own words…"} label={problem ? "Your working and answer" : "Your answer"} />
      ) : (
        <textarea
          rows={problem ? 7 : 4}
          value={answer}
          maxLength={6000}
          placeholder={problem ? "Work it out: show your steps, then your answer" : "Explain in your own words…"}
          aria-label={problem ? "Your working and answer" : "Your answer"}
          onChange={(e) => setAnswer(e.target.value)}
        />
      )}
      {!result && <PhoneDraft k={`check:${index}`} current={answer} onUse={setAnswer} {...(options ? { describe: (t: string) => options[Number(t)] ?? t } : {})} />}
      <div className="actions">
        {/* A multiple-choice question is answered once: its key shows with the result. */}
        {!(options && result) && (
          <button type="button" className="btn" disabled={busy || !answer.trim()} onClick={() => void submit()}>
            {busy ? (options ? "Checking…" : "Reading your answer…") : result ? "Submit again" : "Submit"}
          </button>
        )}
        <span className="hint">{options ? "Checked against the answer key. It counts half as much as a worked answer." : problem ? "Graded on your steps and on reaching the right answer." : "Graded by your grader model against a rubric."}</span>
        {/* A multiple-choice answer is checked by code: no model is called, so there is nothing to estimate. */}
        {!options && <ActionCost estimate={costs?.grade} />}
      </div>
      {result && (
        <div className={`fit ${result.score >= 0.8 ? "ok" : result.score >= 0.5 ? "warn" : "error"}`}>
          <strong>{result.appeal ? "Second opinion: " : ""}{Math.round(result.score * 100)}%</strong>
          <MathText text={result.feedback} />
          {result.appeal && <span className="hint">First grade was {Math.round(result.appeal.originalScore * 100)}%; this replaces it.</span>}
          {solution && <span>The answer: <code>{solution}</code></span>}
          {rubric && (
            <details>
              <summary>What a full answer covers</summary>
              <ul className="rubric">{rubric.map((r) => <li key={r}>{r}</li>)}</ul>
            </details>
          )}
        </div>
      )}
      {result && !options && !result.appeal && !result.resubmitted && !appealing && (
        <button type="button" className="btn ghost small appeal" onClick={() => setAppealing(true)}>This grade looks wrong</button>
      )}
      {appealing && (
        <div className="second-opinion">
          <label className="field">
            <span>What did the grader miss? <em>— optional</em></span>
            <textarea rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <span className="hint">A different model grades your answer again from scratch. Its grade replaces this one, even if it's lower.</span>
          <div className="actions">
            <button type="button" className="btn secondary small" disabled={busy} onClick={() => void appeal()}>{busy ? "Getting a second opinion…" : "Get a second opinion"}</button>
            <ActionCost estimate={costs?.appeal} />
            <button type="button" className="btn ghost small" disabled={busy} onClick={() => setAppealing(false)}>Cancel</button>
          </div>
        </div>
      )}
      {error && <p className="alert error">{error}</p>}
    </div>
  );
}

// ---------- ask the tutor ----------

/** A user message that ends with a blank line and quoted lines ("> …"): the question, then the highlighted passage. */
function quoted(text: string): { quote: string | null; rest: string } {
  const lines = text.split("\n");
  let n = lines.length;
  while (n > 0 && lines[n - 1]!.startsWith(">")) n--;
  // Only the app's own shape counts: a question, a blank line, then the quote.
  if (n === lines.length || n < 2 || lines[n - 1] !== "") return { quote: null, rest: text };
  return { quote: lines.slice(n).map((l) => l.replace(/^> ?/, "")).join("\n"), rest: lines.slice(0, n - 1).join("\n").trim() };
}

/**
 * The text of a selection as the learner would write it: a rendered formula becomes its TeX
 * ("$x^2$"), not KaTeX's hidden and visible copies run together, and blocks keep their line breaks.
 */
function TutorDrawer({
  session,
  slug,
  onGoalStarted,
  onOpenGoal,
  onWorksheet,
  open,
  onClose,
  quote,
  quoteIsProblem = false,
  onClearQuote,
  onRestoreQuote,
  onKeep,
}: {
  session: SessionView;
  /** The goal being studied: goals the tutor suggests are started from it. */
  slug: string;
  onGoalStarted: () => void;
  onOpenGoal: (slug: string) => void;
  /** The tutor offered a worksheet and the learner took it up (WS5): open the form on it. Absent where this lesson's concept can't have one. */
  onWorksheet?: (offer: OfferedWorksheet) => void;
  open: boolean;
  onClose: () => void;
  /** Keep a reply in the notebook, under the question it answered. */
  onKeep?: (question: string, reply: string, about: string | null) => Promise<void>;
  quote: string | null;
  /** The quote is a problem put to the tutor from its card, not a highlighted passage. */
  quoteIsProblem?: boolean;
  onClearQuote: () => void;
  onRestoreQuote: (q: string) => void;
}) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  // A new highlight: the question box is where the learner types next, also when the drawer was already open.
  useEffect(() => {
    if (quote && open) inputRef.current?.focus();
  }, [quote, open]);
  const costs = useActionEstimates();
  const { started, setStarted } = useStartedGoals(slug);
  const [messages, setMessages] = useState(session.messages);
  const [question, setQuestion] = useState("");
  const [graded, setGraded] = useState(false);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Replies kept in the notebook, by their place in the conversation.
  const [kept, setKept] = useState<Set<number>>(new Set());
  async function keep(i: number) {
    const reply = messages[i];
    const asked = messages[i - 1];
    if (!reply?.text || !onKeep) return;
    setKept((k) => new Set(k).add(i));
    try {
      const q = asked?.role === "user" ? quoted(asked.text) : { rest: "", quote: null };
      // What was shown is what is kept: the goal lines became buttons and the artwork lines pictures, and aren't part of the note.
      await onKeep(q.rest, replyParts(reply.text).rest || reply.text, q.quote);
    } catch (e) {
      setKept((k) => {
        const next = new Set(k);
        next.delete(i);
        return next;
      });
      setError(`Couldn't keep it in your notebook: ${(e as Error).message}`);
    }
  }
  const endRef = useRef<HTMLDivElement | null>(null);
  // A block body: newer browsers return a Promise from scrollIntoView, and an effect must return
  // nothing or a cleanup function (React crashes on anything else).
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, open]);

  async function ask() {
    // With a highlighted passage, an empty box means "explain this".
    const q = question.trim() || (quote ? (quoteIsProblem ? "Can you help me get started on this problem?" : "Can you explain this?") : "");
    const aboutProblem = !!quote && quoteIsProblem;
    if (!q) return;
    const about = quote;
    const typed = question;
    onClearQuote();
    setQuestion("");
    setBusy(true);
    setError(null);
    const shown = about ? `${q}\n\n${about.split("\n").map((l) => `> ${l}`).join("\n")}` : q;
    const base = [...messages, { role: "user" as const, text: shown, ts: "" }];
    setMessages([...base, { role: "assistant", text: "", ts: "" }]);
    let text = "";
    try {
      await api.askTutor(
        session.id,
        q,
        (d) => {
          setChecking(false);
          text += d;
          setMessages([...base, { role: "assistant", text, ts: "" }]);
        },
        undefined,
        graded,
        () => setChecking(true),
        about,
        aboutProblem,
      );
    } catch (e) {
      setError((e as Error).message);
      setMessages(messages);
      // The reply that failed is gone, and with it anything said about keeping it.
      setKept((k) => new Set([...k].filter((n) => n < messages.length)));
      // Nothing was sent: put the question and the passage back.
      setQuestion(typed);
      if (about) onRestoreQuote(about);
    } finally {
      setBusy(false);
      setChecking(false);
    }
  }

  if (!open) return null;
  return (
    <aside className="tutor" aria-label="Ask the tutor">
      <div className="head-row">
        <h2>Ask the tutor</h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>×</button>
      </div>
      <div className="tutor-log">
        {messages.length === 0 && <p className="hint">Stuck on something in the lesson? Ask. For practice problems, the tutor gives hints, not answers.</p>}
        {messages.map((m, i) => (
          <div key={i} className={`bubble ${m.role}`}>
            {m.text ? (
              m.role === "user" && quoted(m.text).quote ? (
                <>
                  <MathText text={quoted(m.text).rest} />
                  <blockquote className="asked-about"><MathText text={quoted(m.text).quote!} /></blockquote>
                </>
              ) : (
                <>
                  <MathText text={m.role === "assistant" ? replyParts(m.text, busy && i === messages.length - 1).rest : m.text} />
                  {/* Works of art the tutor named are looked up and shown (D89), once the reply has finished: a name half written would be looked up as it is. */}
                  {m.role === "assistant" && !(busy && i === messages.length - 1) && <TutorArtworks works={replyParts(m.text).works} />}
                  {/* Goals the tutor suggested, once the reply has finished: each can be started as a goal of its own (D67). */}
                  {m.role === "assistant" && !(busy && i === messages.length - 1) && (
                    <SuggestedGoals
                      fromSlug={slug}
                      goals={replyParts(m.text).goals}
                      started={started}
                      onStarted={(now) => {
                        setStarted(now);
                        onGoalStarted();
                      }}
                      onOpenGoal={onOpenGoal}
                    />
                  )}
                  {/* A worksheet the tutor offered (WS5): the button opens the form on it, where the cost is shown before anything is made. */}
                  {m.role === "assistant" && onWorksheet && !(busy && i === messages.length - 1) && replyParts(m.text).sheet && (
                    <ul className="tutor-goals" aria-label="Worksheet">
                      <li>
                        <span>
                          <strong>{replyParts(m.text).sheet!.title || "Worksheet"}</strong>
                          <span className="hint">{replyParts(m.text).sheet!.count} problems on “{session.blueprint.focus?.title}”, each checked before you see it.</span>
                        </span>
                        <button type="button" className="btn small" onClick={() => onWorksheet(replyParts(m.text).sheet!)}>Make worksheet…</button>
                      </li>
                    </ul>
                  )}
                  {/* Only a reply that has finished: one still being written would be kept as a fragment. */}
                  {m.role === "assistant" && onKeep && i > 0 && !(busy && i === messages.length - 1) && (
                    <button type="button" className="link keep-reply" disabled={kept.has(i)} onClick={() => void keep(i)}>
                      {kept.has(i) ? "Kept in your notebook" : "Keep in notebook"}
                    </button>
                  )}
                </>
              )
            ) : (
              <span className="muted thinking">{checking ? "Checking the reply" : "Thinking"}</span>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      {error && <p className="error-text">{error}</p>}
      {quote && (
        <div className="asking-about">
          <span className="hint">Asking about:</span>
          {/* Read as it is on the page, formulas drawn; a long one scrolls in its box. */}
          <blockquote className="asked-about"><MathText text={quote} /></blockquote>
          <button type="button" className="link" onClick={onClearQuote}>Remove</button>
        </div>
      )}
      <div className="tutor-input">
        <textarea
          rows={2}
          ref={inputRef}
          value={question}
          placeholder={quote ? (quoteIsProblem ? "Where are you stuck? (or just send, for a way to start)" : "What do you want to know about it? (or just send)") : "Ask a question…"}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !busy) {
              e.preventDefault();
              void ask();
            }
          }}
        />
        <button type="button" className="btn small" disabled={busy || (!question.trim() && !quote)} onClick={() => void ask()}>Send</button>
      </div>
      <ActionCost estimate={costs?.tutor} per="a reply" />
      <label className="check graded-switch">
        <input type="checkbox" checked={graded} onChange={(e) => setGraded(e.target.checked)} />
        <span>
          This is for graded work <em>— the tutor gives feedback and guiding questions, never the answer; noted in your journal</em>
        </span>
      </label>
    </aside>
  );
}

// ---------- the session ----------

interface Props {
  slug: string;
  goalStatement: string;
  /** Study this concept (chosen on the roadmap) instead of the next one. */
  conceptId?: string | null;
  /** Its title, while its session is being prepared. */
  conceptTitle?: string | null;
  /** What the learner asked this session to focus on, typed before starting (H1). */
  context?: string | null;
  /** A note to show in this lesson's explanation, asked for from the notebooks (NB6b): `seq` changes with each ask. */
  showNote?: { noteId: number; sessionId: string; seq: number } | null;
  onExit: () => void;
  /** A goal the tutor suggested was started: the list of goals has one more. */
  onGoalStarted: () => void;
  onOpenGoal: (slug: string) => void;
  /** Open a worksheet made from this lesson. */
  onWorksheet: (id: string) => void;
}

/** A study session: warm-up reviews → lesson → check understanding → practice → wrap-up. */
/** "What should this session focus on?": optional words from the learner that shape the lesson and practice (H1). */
function FocusBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="field focus-box">
      <span>What should this lesson focus on? <em>optional</em></span>
      <textarea rows={2} value={value} maxLength={1000} placeholder="e.g. constrained optimization; I know single-variable calculus; use NumPy" onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** Asks from the Notebooks page to show a note that were already handled (by `seq`). */
const handledShows = new Set<number>();

export function Session({ slug, goalStatement, conceptId = null, conceptTitle = null, context = null, showNote = null, onExit, onGoalStarted, onOpenGoal, onWorksheet }: Props) {
  const costs = useActionEstimates();
  const [session, setSession] = useState<SessionView | null>(null);
  const [dueCards, setDueCards] = useState<DueCard[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [prep, setPrep] = useState<PrepareProgress | null>(null);
  const [step, setStepState] = useState<SessionStep | null>(null);
  // The furthest step reached: every step up to it stays one click away, back and forth.
  const [reached, setReached] = useState<SessionStep | null>(null);
  // Returning to Check re-reads the session first, so its questions start from the saved results
  // (they're shown only once it's back, so nothing the learner types is replaced).
  const [rereading, setRereading] = useState(false);
  const [items, setItems] = useState<PracticeItem[]>([]);
  const [reviewItems, setReviewItems] = useState<PracticeItem[]>([]);
  const [reflection, setReflection] = useState("");
  const [summary, setSummary] = useState<SessionSummary | null>(null);
  const [usage, setUsage] = useState<api.UsageTotals | null>(null);
  const [tutorOpen, setTutorOpen] = useState(false);
  /** The graph drawer: open, and a formula chosen in the lesson to start from. */
  const [graph, setGraph] = useState<{ open: boolean; start: string; seq: number }>({ open: false, start: "", seq: 0 });
  // The goal's notebook beside the session (NB1): write notes while studying; a highlight can be
  // added as a quote card. One side panel at a time: the notes or the tutor.
  // `openSeq` asks the panel to open `noteId`; `refresh` asks it to re-read its list. Neither remounts it,
  // so a note being written stays open.
  const [notes, setNotes] = useState<{ open: boolean; noteId: number | null; openSeq: number; refresh: number }>({ open: false, noteId: null, openSeq: 0, refresh: 0 });
  const [notebookId, setNotebookId] = useState<number | null>(null);
  /** The goal's notes: the ones made on this lesson's text are marked in it (NB6). */
  const [saved, setSaved] = useState<api.NoteSummary[]>([]);
  const lessonText = useRef<HTMLDivElement | null>(null);
  /** Counts changes made in the notes beside the lesson, so its marks are read again. */
  const [savedSeq, setSavedSeq] = useState(0);
  const [added, setAdded] = useState<{ noteId: number; here: boolean } | { error: string } | null>(null);
  useEffect(() => {
    let live = true;
    api
      .getGoalNotebook(slug)
      .then((r) => {
        if (!live) return;
        setNotebookId(r.notebook.id);
        setSaved(r.notes);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // Read again when a note was added, and when the notes beside the lesson close (one may have been edited or deleted).
  }, [slug, notes.refresh, notes.open, savedSeq]);
  useEffect(() => {
    if (!added) return;
    const t = setTimeout(() => setAdded(null), 6000);
    return () => clearTimeout(t);
  }, [added]);
  /** Keep a tutor reply as a note, titled with the question it answered and linked to this session. */
  async function keepReply(question: string, reply: string, about: string | null) {
    if (!notebookId || !session) return;
    const focus = session.blueprint.focus;
    await api.addNote(notebookId, {
      title: (question || "From your tutor").replace(/\s+/g, " ").slice(0, 200),
      doc: api.textToDoc(reply),
      // The passage the question was about travels with the answer; the note says these are the tutor's words.
      ...(about ? { quote: about.slice(0, 4000) } : {}),
      origin: { kind: "session", label: focus?.title ?? goalStatement, sessionId: session.id, by: "tutor", ...(focus ? { conceptId: focus.conceptId } : {}) },
    });
    setNotes((n) => (n.open ? { ...n, refresh: n.refresh + 1 } : n));
  }
  /** A note on a highlighted passage was saved (NB5). */
  function noted(note: { id: number; notebookId: number }) {
    setNoting(null);
    // Saved to another notebook than this goal's: it can't be opened in the notes beside the session.
    setAdded({ noteId: note.id, here: note.notebookId === notebookId });
    // An open notes panel shows it at once, and the passage is marked.
    setNotes((n) => ({ ...n, refresh: n.refresh + 1 }));
  }
  // Ask about a highlight: text selected in the session (not in a text box) offers buttons by the
  // selection; the passage then travels with the question, or becomes a note. In the tutor panel
  // only the conversation itself counts: what the tutor said can be noted as the lesson's text can.
  const [quote, setQuoteText] = useState<string | null>(null);
  const [quoteIsProblem, setQuoteIsProblem] = useState(false);
  /** A highlighted passage (or none): not a problem. */
  const setQuote = (q: string | null) => {
    setQuoteIsProblem(false);
    setQuoteText(q);
  };
  /** A problem's Ask the tutor: the tutor opens with the problem quoted, as with a highlight. */
  const askAbout = (text: string) => {
    // (As long as the tutor's request takes; a longer problem is put to it from its start.)
    setQuoteText(text.slice(0, 6000));
    setQuoteIsProblem(true);
    setNotes((n) => ({ ...n, open: false }));
    setGraph((g) => ({ ...g, open: false }));
    setTutorOpen(true);
  };
  const [pick, setPick] = useState<{ text: string; x: number; y: number; mid: number; top: number; bottom: number; lesson: boolean } | null>(null);
  /** A passage being noted (NB5): its editor stays open while the page scrolls or the selection goes. */
  const [noting, setNoting] = useState<{ text: string; x: number; top: number; bottom: number; anchor: Anchor | null } | null>(null);
  /** A passage of the lesson being reported as wrong. */
  const [reporting, setReporting] = useState<{ text: string; x: number; top: number; bottom: number } | null>(null);
  useEffect(() => {
    const inside = (n: Node | null | undefined) => {
      const el = n ? (n.nodeType === 1 ? (n as Element) : n.parentElement) : null;
      return !!el?.closest(".page.session") && !el.closest("textarea, input, math-field, dialog, .ask-selection, .highlight-note") && (!el.closest(".tutor") || !!reply(el));
    };
    // The tutor's reply a place is in (what the tutor said; not the learner's own messages, nor the rest of the panel).
    const reply = (n: Node | null) => (n?.nodeType === 1 ? (n as Element) : n?.parentElement)?.closest(".tutor-log .bubble.assistant") ?? null;
    // In the lesson's own text: the part a problem can be reported in.
    const inLesson = (n: Node | null) => !!(n?.nodeType === 1 ? (n as Element) : n?.parentElement)?.closest(".lesson");
    const onSelect = () => {
      const sel = window.getSelection();
      const editing = /^(TEXTAREA|INPUT|MATH-FIELD)$/.test(document.activeElement?.tagName ?? "");
      // Both ends in the session's own text: not dragged into the tutor, and not text being typed.
      if (!sel || sel.isCollapsed || sel.rangeCount === 0 || editing || !inside(sel.anchorNode) || !inside(sel.focusNode)) return setPick(null);
      // Within one reply of the tutor's, or wholly outside the conversation: not from the lesson into a reply, nor across two.
      if (reply(sel.anchorNode) !== reply(sel.focusNode)) return setPick(null);
      const text = selectionText(sel.getRangeAt(0));
      const r = sel.getRangeAt(0).getBoundingClientRect();
      if (text.length < 3 || (r.width === 0 && r.height === 0) || r.bottom < 0 || r.top > window.innerHeight) return setPick(null);
      // The buttons, centred on the selection and kept on the screen: three of them in the lesson's text.
      const wide = (inLesson(sel.anchorNode) && inLesson(sel.focusNode) ? 410 : 260) + (oneFormula(text) ? 90 : 0);
      setPick({ text: text.slice(0, 2000), x: Math.max(8, Math.min(r.left + r.width / 2 - wide / 2, window.innerWidth - wide - 30)), y: Math.max(8, r.top - 40), mid: r.left + r.width / 2, top: r.top, bottom: r.bottom, lesson: inLesson(sel.anchorNode) && inLesson(sel.focusNode) });
    };
    // Scrolling moves the selection: hide the button (it comes back with the next selection change) rather than chase it.
    const onScroll = () => setPick((p) => (p ? null : p));
    document.addEventListener("selectionchange", onSelect);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("selectionchange", onSelect);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const [makingSheet, setMakingSheet] = useState(false);
  /** What the tutor offered, when the form was opened from its reply. */
  const [sheetOffer, setSheetOffer] = useState<OfferedWorksheet | null>(null);
  // Until the first status check returns, show nothing alarming (not "Couldn't prepare").
  const [loaded, setLoaded] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const usable = (s: SessionView | null) => !!s && (s.status === "active" || (s.status === "ready" && s.fresh));

  function adopt(s: SessionView) {
    setSession(s);
    if (s.blueprint.chosen && s.blueprint.focus) chosenRef.current = s.blueprint.focus.conceptId;
    // The session's own focus is the one retries keep (none, if it has none).
    contextRef.current = s.blueprint.context ?? null;
    if (s.blueprint.context) setFocusText(s.blueprint.context);
    setItems(s.items);
    setReviewItems(s.reviewItems ?? []);
    if (s.status === "active") {
      const current = s.progress.step ?? "learn";
      setStepState(current);
      setReached(laterStep(s.progress.reached, current));
    }
  }

  // Partway through a session on another concept when the learner chose one to study.
  const [switchFrom, setSwitchFrom] = useState<SessionView | null>(null);
  // The concept this page is about when the learner chose it ("Study"): every retry, "new session"
  // and regenerate stays on it rather than falling back to the roadmap's next concept.
  const chosenRef = useRef<string | null>(conceptId);
  // The focus the learner typed: kept across retries the same way; edited before a new session.
  const contextRef = useRef<string | null>(context?.trim() || null);
  const [focusText, setFocusText] = useState(context ?? "");
  const [different, setDifferent] = useState(false);
  // A focus was typed, but a session is already under way: say so rather than drop it silently.
  const [focusNote, setFocusNote] = useState(false);
  /** A new session with the focus as typed now. */
  const remake = () => {
    contextRef.current = focusText.trim() || null;
    setDifferent(false);
    void prepare(true);
  };

  async function prepare(regenerate = false, chosen: string | null = chosenRef.current) {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setPreparing(true);
    setCancelled(false);
    setConfirmNew(false);
    setError(null);
    setPrep(null);
    if (regenerate) {
      // Show the preparing state right away; the old session is replaced on the gateway.
      setSession(null);
      setItems([]);
      setReviewItems([]);
      setStepState(null);
      setReached(null);
    }
    try {
      await api.prepareSession(
        slug,
        (e) => {
          if (e.type === "progress") setPrep(e.progress);
          else if (e.type === "done") adopt(e.session);
          else if (e.type === "cancelled") setCancelled(true);
          else setError(e.message);
        },
        ctrl.signal,
        regenerate,
        chosen,
        contextRef.current,
      );
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setPreparing(false);
      setCancelling(false);
    }
  }

  /** Stop preparing: the gateway aborts the model calls and discards the half-made session. */
  async function cancel() {
    setCancelling(true);
    try {
      const r = await api.cancelPreparation(slug);
      if (!r.cancelled) {
        // Nothing was running on the gateway (e.g. it just finished); stop listening.
        abortRef.current?.abort();
        setCancelled(true);
        setCancelling(false);
      }
    } catch (e) {
      setError((e as Error).message);
      setCancelling(false);
    }
  }

  useEffect(() => {
    api
      .getSession(slug)
      .then((st) => {
        setLoaded(true);
        setDueCards(st.dueCards);
        const current = usable(st.session) ? st.session! : null;
        const focus = current?.blueprint.focus?.conceptId ?? null;
        const asked = contextRef.current;
        if ((conceptId && focus !== conceptId) || (asked && current?.blueprint.context !== asked)) {
          // Started but not finished: ask before replacing it (a new focus alone doesn't interrupt it).
          // Otherwise prepare what was asked for.
          if (current?.status === "active") {
            if (conceptId && focus !== conceptId) setSwitchFrom(current);
            else {
              setFocusNote(true);
              adopt(current);
            }
          } else void prepare();
        } else if (current) adopt(current);
        // Opened to show a note's passage (NB6b): the lesson it was in is gone, so nothing is prepared in its place.
        else if (showNote) setShowGone(true);
        else void prepare();
        // While new material is prepared, the warm-up reviews keep the learner busy. A lesson that is
        // ready shows what it holds first (the warm-up among it), and starts with the warm-up.
        if (st.dueCards.length && !usable(st.session)) setStepState("warmup");
      })
      .catch((e: Error) => {
        setLoaded(true);
        setError(e.message);
      });
    return () => abortRef.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  const steps: SessionStep[] = [
    ...(dueCards.length ? (["warmup"] as const) : []),
    ...(session?.lesson ? (["learn"] as const) : []),
    ...(session?.lesson?.checkQuestions.length ? (["check"] as const) : []),
    ...(items.length ? (["practice"] as const) : []),
    "wrapup",
  ];

  async function go(next: SessionStep) {
    setStepState(next);
    setReached((r) => laterStep(r, next));
    window.scrollTo({ top: 0 });
    if (session?.status !== "active") return;
    void api.setStep(session.id, next).catch(() => {});
    // Check answers and teach-backs are saved on the gateway as they're graded: re-read them when coming back.
    if (next === "check") {
      const id = session.id;
      setRereading(true);
      api
        .getSession(slug)
        .then((st) => {
          if (st.session?.id === id) setSession(st.session);
        })
        .catch(() => {})
        .finally(() => setRereading(false));
    }
  }

  async function start(first: SessionStep) {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.startSession(session.id);
      adopt(r.session);
      await go(first);
    } catch (e) {
      const msg = (e as Error).message;
      // Replaced while this page was open (prepared again in the background): show the one there is now.
      if (/out of date|isn't ready/.test(msg)) void prepare();
      else setError(msg);
    } finally {
      setBusy(false);
    }
  }

  function nextAfter(s: SessionStep): SessionStep {
    const i = steps.indexOf(s);
    return steps[Math.min(steps.length - 1, i + 1)]!;
  }

  async function finish() {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.completeSession(session.id, reflection.trim() || null);
      setSummary(r.summary);
      setUsage(r.usage);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const bp = session?.blueprint;
  const active = session?.status === "active";
  // The open tool is a panel docked beside the lesson (D88): the page makes room for the one that is shown.
  const tools = active && !summary;
  const notesShown = !!session && !!notebookId && notes.open;
  const panelOpen = (tools && (tutorOpen || graph.open)) || notesShown;
  const panel = useLessonPanel(panelOpen);
  /** A note whose passage is to be shown once the explanation is on the page. */
  const [pendingShow, setPendingShow] = useState<number | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  /** More check questions while checking (CK2). */
  async function addChecks() {
    if (!session || moreBusy) return;
    setMoreBusy(true);
    setMoreError(null);
    try {
      const r = await api.moreChecks(session.id, 2);
      // Only the questions change: the answers being written to the others stay as they are.
      setSession((now) => (now && now.id === r.session.id ? { ...now, lesson: r.session.lesson } : now));
    } catch (e) {
      setMoreError((e as Error).message);
    } finally {
      setMoreBusy(false);
    }
  }
  /** Opened to show a note whose lesson is no longer under way. */
  const [showGone, setShowGone] = useState(false);
  // Asked for from the Notebooks page: this lesson, if it is the one the note was made in. Each ask is
  // handled once: coming back to the lesson later doesn't take the learner back to the passage.
  useEffect(() => {
    if (!showNote || !session || handledShows.has(showNote.seq)) return;
    handledShows.add(showNote.seq);
    if (showNote.sessionId !== session.id || session.status !== "active") return setShowGone(true);
    setPendingShow(showNote.noteId);
    if (step !== "learn") void go("learn");
  }, [showNote?.seq, session?.id]);
  /** Open a note in the notes beside the lesson. */
  function openNote(noteId: number) {
    setTutorOpen(false);
    setGraph((g) => ({ ...g, open: false }));
    setNotes((n) => ({ open: true, noteId, openSeq: n.openSeq + 1, refresh: n.refresh }));
  }
  // Passages saved from this lesson's text (here, or in an earlier lesson on the same concept) are marked in it.
  const here = saved.filter((n) => n.quote && n.origin?.kind === "session" && (n.origin.sessionId === session?.id || (!!bp?.focus && n.origin.conceptId === bp.focus.conceptId)));
  const marks = useNoteMarks(
    lessonText,
    // Only a passage highlighted in this explanation's own text is reported when it can't be found: one from a
    // question, or from an earlier lesson on the concept, was never in it.
    here.map((n) => ({ id: n.id, quote: n.quote, text: n.origin?.by === "tutor" ? "" : n.text, anchor: n.origin?.anchor ?? null, expected: !!n.origin?.anchor && n.origin.sessionId === session?.id })),
    { onOpen: openNote, version: `${session?.id}:${step}:${fingerprint(JSON.stringify(session?.lesson ?? null))}:${rereading}` },
  );

  // Once the explanation's marks are placed, the passage asked for is brought into view and pointed out.
  // The notes may arrive after the lesson: it is tried again as marks are placed, for a few seconds.
  useEffect(() => {
    if (pendingShow === null) return;
    if (step !== "learn") return;
    const t = setTimeout(() => {
      if (marks.reveal(pendingShow)) setPendingShow(null);
    }, 150);
    const giveUp = setTimeout(() => {
      setPendingShow(null);
      setShowMissed(true);
    }, 4000);
    return () => {
      clearTimeout(t);
      clearTimeout(giveUp);
    };
  }, [pendingShow, step, marks.marked]);
  /** A note's passage was asked for but isn't in this explanation. */
  const [showMissed, setShowMissed] = useState(false);

  return (
    <PhoneAnswers
      sessionId={session && active && !summary ? session.id : null}
      onGraded={() => {
        // An answer was graded from the phone: the lesson is read again, so its result shows here too.
        void api
          .getSession(slug)
          .then((st) => {
            const fresh = st.session;
            if (!fresh) return;
            // Only the saved results change: each check question takes its own new one (see CheckQuestion), and the
            // problems their new attempts. Nothing being written here is touched, and the step stays.
            // (A multiple-choice question's key comes with the lesson once it is answered: the questions are taken too.)
            setSession((now) =>
              now && now.id === fresh.id
                ? { ...now, progress: { ...now.progress, checks: fresh.progress.checks }, lesson: now.lesson && fresh.lesson && fresh.lesson.checkQuestions.length === now.lesson.checkQuestions.length ? { ...now.lesson, checkQuestions: fresh.lesson.checkQuestions } : now.lesson }
                : now,
            );
            setItems((now) => (now.length && fresh.items.length && now[0]!.id === fresh.items[0]!.id ? fresh.items : now));
            setReviewItems((now) => (fresh.reviewItems && now.length && fresh.reviewItems.length && now[0]!.id === fresh.reviewItems[0]!.id ? fresh.reviewItems : now));
          })
          .catch(() => {});
      }}
    >
    {(phoneButton) => (
    <section className={`page session workspace ${panelOpen ? "with-tutor" : ""}`}>
      <div className="page-head">
        <div className="head-row">
          <button type="button" className="btn ghost small" onClick={onExit}>← {goalStatement}</button>
        </div>
        {/* The lesson's tools, in a strip down the side: each with its icon and name. */}
        {session && (tools || notebookId) && (
          <nav className="lesson-rail" aria-label="Lesson tools">
            {active && !summary && <button
              type="button"
              className={tutorOpen ? "active" : ""}
              aria-pressed={tutorOpen}
              onClick={() => {
                setNotes((n) => ({ ...n, open: false }));
                setGraph((g) => ({ ...g, open: false }));
                setTutorOpen(!tutorOpen);
              }}
            >
              <LuMessageCircleQuestion aria-hidden="true" />
              <span>Ask the tutor</span>
            </button>}
            {notebookId && (
              <button
                type="button"
                className={notes.open ? "active" : ""}
                aria-pressed={notes.open}
                onClick={() => {
                  setTutorOpen(false);
                  setGraph((g) => ({ ...g, open: false }));
                  setNotes((n) => ({ ...n, open: !n.open }));
                }}
              >
                <LuNotebookPen aria-hidden="true" />
                <span>Notes</span>
              </button>
            )}
            {active && !summary && <button
              type="button"
              className={graph.open ? "active" : ""}
              aria-pressed={graph.open}
              onClick={() => {
                setTutorOpen(false);
                setNotes((n) => ({ ...n, open: false }));
                setGraph((g) => ({ ...g, open: !g.open }));
              }}
            >
              <LuChartSpline aria-hidden="true" />
              <span>Graph</span>
            </button>}
            {/* A worksheet on this lesson's concept (D103), where it has practice problems. */}
            {active && !summary && bp?.focus && bp.practiceCount > 0 && <button type="button" onClick={() => { setSheetOffer(null); setMakingSheet(true); }}>
              <LuClipboardList aria-hidden="true" />
              <span>Worksheet</span>
            </button>}
            {active && !summary && <button type="button" className="rail-end" onClick={() => setConfirmNew(true)}>
              <LuFilePlus2 aria-hidden="true" />
              <span>New lesson…</span>
            </button>}
          </nav>
        )}
        <h1>{bp?.focus ? bp.focus.title : summary ? "Lesson complete" : "Lesson"}</h1>
        {bp?.refresh && !summary && <span className="badge soft">Refresher</span>}
        {bp?.focus && <p className="lede">{bp.focus.masteryCriteria}</p>}
        {!summary && step && (
          <ol className="stepper session-steps">
            {steps.map((s) => {
              // Steps before the furthest reached are done (✓); every step up to it can be revisited while the
              // session is active. Warm-up is left out: its cards are rated once, and it isn't a step to return to.
              const furthest = STEP_ORDER.indexOf(laterStep(reached, step));
              const done = s !== step && STEP_ORDER.indexOf(s) < furthest;
              const visited = s !== step && s !== "warmup" && STEP_ORDER.indexOf(s) <= furthest;
              const label = (
                <>
                  <span className="n">{done ? "✓" : steps.indexOf(s) + 1}</span>
                  <span>{STEP_LABEL[s]}</span>
                </>
              );
              return (
                <li key={s} className={s === step ? "current" : done ? "done" : ""} {...(s === step ? { "aria-current": "step" as const } : {})}>
                  {visited && active ? (
                    <button type="button" className="step-link" onClick={() => void go(s)} title={`Back to ${STEP_LABEL[s]}`}>
                      {label}
                    </button>
                  ) : (
                    label
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>

      {switchFrom && (
        <div className="panel confirm" role="alertdialog" aria-label="Switch lessons">
          <p>
            You're partway through a lesson on <strong>{switchFrom.blueprint.focus?.title ?? "another concept"}</strong>. What you've answered there is
            already counted.
          </p>
          <div className="actions">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setSwitchFrom(null);
                void prepare(false, conceptId);
              }}
            >
              Study {conceptTitle ?? "this concept"} instead
            </button>
            <ActionCost estimate={costs?.session} />
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                adopt(switchFrom);
                setSwitchFrom(null);
              }}
            >
              Continue that lesson
            </button>
          </div>
        </div>
      )}

      {/* When no session could be prepared, the panel below says why: once is enough. */}
      {error && (usable(session) || preparing) && <p className="alert error" role="alert">{error}</p>}
      {showGone && <p className="alert muted-alert" role="status">The lesson that note was made in is finished, so its passage can't be shown. The note is kept in your notebook.</p>}
      {showMissed && <p className="alert muted-alert" role="status">That passage isn't in this explanation any more. The note is kept in your notebook.</p>}
      {focusNote && active && !summary && (
        <p className="alert muted-alert" role="status">
          You're partway through this lesson, so your focus wasn't applied. Use "New lesson…" to start one with it.
        </p>
      )}

      {makingSheet && bp?.focus && (
        <WorksheetMaker slug={slug} concepts={[{ id: bp.focus.conceptId, title: bp.focus.title }]} stay preset={sheetOffer} onOpen={onWorksheet} onClose={() => setMakingSheet(false)} />
      )}
      {confirmNew && active && !summary && (
        <div className="panel confirm" role="alertdialog" aria-label="Start over with a new lesson">
          <p>
            Start over with a new lesson? Answers you've already given still count toward mastery, but this lesson's explanation and remaining
            questions are thrown away and a new one is prepared.
          </p>
          <FocusBox value={focusText} onChange={setFocusText} />
          <div className="actions">
            <button type="button" className="btn" onClick={remake}>Make a new lesson</button>
            <ActionCost estimate={costs?.session} />
            <button type="button" className="btn ghost" onClick={() => setConfirmNew(false)}>Keep going</button>
          </div>
        </div>
      )}

      {summary ? (
        <div className="panel">
          <h2>Nice work.</h2>
          <ul className="rubric">
            {summary.practice.answered > 0 && <li>Practice: {summary.practice.correct} of {summary.practice.answered} right on the first try</li>}
            {summary.review && summary.review.answered > 0 && <li>From earlier ({summary.review.concept}): {summary.review.correct} of {summary.review.answered} right</li>}
            {summary.check !== null && <li>Your answers to the check: {summary.check}%</li>}
            {summary.reviews > 0 && <li>{summary.reviews} flashcards reviewed</li>}
            {summary.cardsAdded > 0 && <li>{summary.cardsAdded} new flashcards for future warm-ups</li>}
            {summary.newMisconceptions.map((m) => <li key={m}>To work on next time: {mixUp(m)}</li>)}
          </ul>
          {/* What this lesson did for the concept, and so what comes next. */}
          {/* A refresher is on something already mastered: there is no "what comes next" to say about it. */}
          {summary.standing && summary.concept && !bp?.refresh && (
            <p>
              {summary.standing.mastered
                ? <>You've mastered <strong>{summary.concept}</strong>: your roadmap moves on from it.</>
                : summary.standing.estimate !== null
                  ? <>Your work on <strong>{summary.concept}</strong> is now at {standing(summary.standing.estimate, false)}: that is your recent graded answers on it, the latest counting most. There is more to do on it: another lesson, a new one, goes back over what was shaky.</>
                  : null}
            </p>
          )}
          <p className="muted">Your next lesson is being prepared around what happened today.</p>
          {usage && usage.calls > 0 && (
            <p className="hint">
              Model use for this lesson: {api.formatTokens(usage.tokens)} tokens
              {usage.unpricedCalls < usage.calls && <> · {api.formatUsd(usage.costUsd)}</>}
            </p>
          )}
          <div className="actions"><button type="button" className="btn" onClick={onExit}>Back to goal</button></div>
        </div>
      ) : step === "warmup" && dueCards.length > 0 ? (
        <>
          <Reviews
            slug={slug}
            cards={dueCards}
            onDone={() => {
              const after = nextAfter("warmup");
              setDueCards([]);
              if (!usable(session)) setStepState(null);
              else if (active) void go(after);
              else void start(after);
            }}
          />
          {preparing && (
            <p className="hint">
              <span className="thinking">{prepText(prep)} (in the background)</span>{" "}
              <button type="button" className="btn ghost small" disabled={cancelling} onClick={() => void cancel()}>Cancel</button>
            </p>
          )}
        </>
      ) : switchFrom ? null : !loaded ? (
        <p className="muted thinking">Loading your lesson</p>
      ) : !usable(session) ? (
        <div className="panel next working" aria-live="polite">
          {preparing ? (
            <>
              <div>
                <h2>{cancelling ? "Cancelling…" : "Preparing your lesson"}</h2>
                <p className="muted thinking">{cancelling ? "Stopping the model" : prepText(prep)}</p>
                <p className="hint">Lessons are usually prepared ahead of your study times. This one is being made now.</p>
              </div>
              <button type="button" className="btn secondary" disabled={cancelling} onClick={() => void cancel()}>Cancel</button>
            </>
          ) : cancelled ? (
            <>
              <div>
                <h2>Lesson preparation cancelled</h2>
                <p className="muted">Nothing was saved. Generate a lesson whenever you're ready.</p>
              </div>
              <div className="cta">
                <button type="button" className="btn" onClick={() => void prepare()}>Generate lesson</button>
                <ActionCost estimate={costs?.session} />
              </div>
            </>
          ) : (
            <>
              <div>
                <h2>Couldn't prepare a lesson</h2>
                <p className="muted">{error ?? session?.error ?? "Something went wrong."}</p>
              </div>
              <div className="cta">
                <button type="button" className="btn" onClick={() => void prepare()}>Try again</button>
                <ActionCost estimate={costs?.session} />
              </div>
            </>
          )}
        </div>
      ) : !active ? (
        <div className="panel next stacked">
          <div>
            <h2>Today's lesson · about {bp!.minutes} minutes</h2>
            {/* Not the first lesson on this concept: say so, and why there is another. (A refresher is one by nature.) */}
            {!bp!.refresh && session!.prior && session!.prior.lessons > 0 && session!.prior.estimate !== null && (
              <p className="muted">
                Lesson {session!.prior.lessons + 1} on this concept. Your work on it so far is at {standing(session!.prior.estimate, false)}, so this is a new lesson on the same
                concept: it goes back over what was shaky rather than repeating the last.
              </p>
            )}
            <ul className="rubric">
              {dueCards.length > 0 && <li>Warm-up: {dueCards.length} flashcard{dueCards.length === 1 ? "" : "s"} from what you've studied</li>}
              {session!.lesson && <li>Explanation: {session!.lesson.title}{session!.lesson.workedExamples.length ? ` (${session!.lesson.workedExamples.length} worked examples)` : ""}</li>}
              {session!.lesson?.checkQuestions.length ? <li>Check: {session!.lesson.checkQuestions.length} question{session!.lesson.checkQuestions.length === 1 ? "" : "s"}{session!.lesson.checkQuestions.some((q) => q.kind === "problem") ? ", mostly problems to work out" : " in your own words"}</li> : null}
              {items.length > 0 && <li>Practice: {items.length} checked problems</li>}
              {reviewItems.length > 0 && <li>Review: {reviewItems.length} problems from {session!.reviewConcept?.title}</li>}
              {bp!.remediation.length > 0 && <li>Goes back over: {bp!.remediation.map(mixUp).join("; ")}</li>}
              {!bp!.focus && <li>Everything on your roadmap is mastered. This lesson is reviews only.</li>}
              {bp!.context && <li>Your focus: {bp!.context}</li>}
            </ul>
          </div>
          <div className="cta">
            <button type="button" className="btn" disabled={busy} onClick={() => void start(steps[0] ?? "wrapup")}>
              {busy ? "Starting…" : "Start"}
            </button>
            <button type="button" className="link push-end" disabled={busy} onClick={() => setDifferent(!different)}>
              Make a different lesson…
            </button>
          </div>
          {different && (
            <div className="different-session">
              {bp!.focus && <FocusBox value={focusText} onChange={setFocusText} />}
              <div className="actions">
                <button type="button" className="btn secondary small" disabled={busy} onClick={remake}>Make it</button>
                <ActionCost estimate={costs?.session} />
              </div>
            </div>
          )}
        </div>
      ) : step === "learn" && session!.lesson ? (
        <>
          <div ref={lessonText}>
            <LessonView lesson={session!.lesson} sources={session!.sources ?? []} reading={session!.reading ?? null} band={session!.band ?? null} />
          </div>
          {marks.missing.length > 0 && (
            <p className="hint">
              {marks.missing.length === 1 ? "One passage you highlighted isn't" : `${marks.missing.length} passages you highlighted aren't`} in this text any more (it was corrected or written again). {marks.missing.length === 1 ? "Its note is" : "Their notes are"} still in your notebook.
            </p>
          )}
          {(session!.reports ?? []).length > 0 && (
            <details className="lesson-reports">
              <summary>
                {session!.reports!.length === 1 ? "A problem you reported" : `${session!.reports!.length} problems you reported`}
                {session!.reports!.some((r) => r.edits.length) ? ": this explanation was corrected" : ""}
              </summary>
              {session!.reports!.map((r) => (
                <div key={r.ts} className="lesson-report">
                  <blockquote>{r.quote.length > 200 ? `${r.quote.slice(0, 200)}…` : r.quote}</blockquote>
                  <p className="muted">You said: {r.problem}</p>
                  <ReportOutcome report={r} />
                </div>
              ))}
            </details>
          )}
          <div className="actions"><button type="button" className="btn" onClick={() => void go(nextAfter("learn"))}>I've got it, check me</button></div>
        </>
      ) : step === "check" && session!.lesson && rereading ? (
        <p className="muted thinking">Loading your answers</p>
      ) : step === "check" && session!.lesson ? (
        <>
          {/* Answering on the phone is about these questions: it sits with them. */}
          <div className="step-tools">{phoneButton}</div>
          {session!.lesson.checkQuestions.map((q, i) => (
            <CheckQuestion key={i} sessionId={session!.id} index={i} question={q.question} problem={q.kind === "problem"} options={q.kind === "choice" ? q.options : undefined} correctIndex={q.correctIndex} initial={session!.progress.checks.find((c) => c.index === i)} band={session!.band ?? null} onAsk={askAbout} formulas={["math", "science"].includes(bp?.focus?.pack ?? "") && session!.band !== "k2"} />
          ))}
          {/* More to practise on, while checking: written now (math problems are proved first), added below. */}
          {session!.lesson.checkQuestions.length < 12 && (
            <div className="actions more-checks">
              <button type="button" className="btn secondary" disabled={moreBusy} onClick={() => void addChecks()}>
                <LuPlus aria-hidden="true" />
                {moreBusy ? "Writing more questions…" : session!.lesson.checkQuestions.some((q) => q.kind === "problem") ? "More problems" : "More check questions"}
              </button>
              <ActionCost estimate={costs?.moreChecks} />
              <span className="hint">Practice: these don't count toward mastery.</span>
              {moreError && <span className="error-text" role="alert">{moreError}</span>}
            </div>
          )}
          {session!.teach && <TeachBack sessionId={session!.id} concept={session!.blueprint.focus?.title ?? session!.lesson.title} initial={session!.teach} />}
          <div className="actions"><button type="button" className="btn" onClick={() => void go(nextAfter("check"))}>Continue</button></div>
        </>
      ) : step === "practice" ? (
        <>
          <div className="step-tools">{phoneButton}</div>
          {items.map((item, i) => (
            <ItemCard key={item.id} item={item} n={i + 1} onUpdate={(u) => setItems(items.map((x) => (x.id === u.id ? u : x)))} onAsk={askAbout} />
          ))}
          {reviewItems.length > 0 && (
            <>
              <h2 className="section-title">From earlier: {session!.reviewConcept?.title}</h2>
              <p className="hint">Mixing in an older topic helps it stick.</p>
              {reviewItems.map((item, i) => (
                <ItemCard key={item.id} item={item} n={items.length + i + 1} onUpdate={(u) => setReviewItems(reviewItems.map((x) => (x.id === u.id ? u : x)))} onAsk={askAbout} />
              ))}
            </>
          )}
          <div className="actions"><button type="button" className="btn" onClick={() => void go("wrapup")}>Finish practice</button></div>
        </>
      ) : (
        <div className="panel">
          <h2>Wrap-up</h2>
          <p className="muted">
            {items.length > 0 && `Practice: ${items.filter((i) => i.firstScore !== null && i.firstScore >= 1).length} of ${items.filter((i) => i.firstScore !== null).length} right first try. `}
            Your mistakes are turned into things to work on, and today's key ideas become flashcards for future warm-ups.
          </p>
          <label className="field">
            <span>One thing you learned or still find confusing <em>optional</em></span>
            <textarea rows={2} value={reflection} maxLength={2000} onChange={(e) => setReflection(e.target.value)} />
          </label>
          <div className="actions">
            <button type="button" className="btn" disabled={busy} onClick={() => void finish()}>{busy ? "Wrapping up…" : "Finish lesson"}</button>
            <ActionCost estimate={costs?.finish} />
          </div>
        </div>
      )}

      {session && active && !summary && pick && (
        <div
          className="ask-selection"
          style={{ left: pick.x, top: pick.y }}
          // Keep the selection while a button is pressed (mouse and touch).
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className="btn small"
            onClick={() => {
              setQuote(pick.text);
              setPick(null);
              setNotes((n) => ({ ...n, open: false }));
              setGraph((g) => ({ ...g, open: false }));
              setTutorOpen(true);
              window.getSelection()?.removeAllRanges();
            }}
          >
            Ask the tutor
          </button>
          {notebookId && !noting && (
            <button
              type="button"
              className="btn secondary small"
              onClick={() => {
                // Where in the explanation it is, worked out now (the selection is still there): its mark is found again by it.
                const sel = window.getSelection();
                const anchor = lessonText.current && sel && sel.rangeCount > 0 && lessonText.current.contains(sel.anchorNode) && lessonText.current.contains(sel.focusNode) ? anchorOf(lessonText.current, sel.getRangeAt(0)) : null;
                setNoting({ text: pick.text, x: pick.mid, top: pick.top, bottom: pick.bottom, anchor });
                setPick(null);
              }}
            >
              Add note
            </button>
          )}
          {session.lesson && pick.lesson && !reporting && (
            <button
              type="button"
              className="btn secondary small"
              title="Something wrong here? Your tutor checks it and corrects the explanation if you're right."
              onClick={() => {
                setReporting({ text: pick.text, x: pick.mid, top: pick.top, bottom: pick.bottom });
                setPick(null);
              }}
            >
              Report a problem
            </button>
          )}
          {oneFormula(pick.text) && (
            <button
              type="button"
              className="btn secondary small"
              title="Draw this formula, here on your computer"
              onClick={() => {
                setGraph((g) => ({ open: true, start: pick.text, seq: g.seq + 1 }));
                setPick(null);
                setTutorOpen(false);
                setNotes((n) => ({ ...n, open: false }));
                window.getSelection()?.removeAllRanges();
              }}
            >
              Graph it
            </button>
          )}
        </div>
      )}
      {reporting && session && (
        <ReportProblem
          key={reporting.text}
          sessionId={session.id}
          quote={reporting.text}
          at={reporting}
          estimate={costs?.report}
          onDone={(next) => setSession((now) => (now && now.id === next.id ? { ...now, lesson: next.lesson, reports: next.reports ?? [] } : now))}
          onClose={() => setReporting(null)}
        />
      )}
      <NoteChoices at={marks.choices} onOpen={openNote} onClose={marks.closeChoices} />
      {marks.tip && <div className="note-mark-tip" role="tooltip" style={{ left: Math.max(8, Math.min(marks.tip.x + 12, window.innerWidth - 300)), top: Math.min(marks.tip.y + 18, window.innerHeight - 110) }}>{marks.tip.text}</div>}
      {noting && notebookId && session && (
        <HighlightNote
          key={noting.text}
          quote={noting.text}
          at={noting}
          notebookId={notebookId}
          origin={{ kind: "session", label: session.blueprint.focus?.title ?? goalStatement, sessionId: session.id, ...(session.blueprint.focus ? { conceptId: session.blueprint.focus.conceptId } : {}), ...(noting.anchor ? { anchor: noting.anchor } : {}) }}
          onSaved={noted}
          onCancel={() => setNoting(null)}
        />
      )}
      {added && (
        <div className="toast note-added" role="status">
          {"error" in added ? (
            <span className="error-text">Couldn't add it to your notebook: {added.error}</span>
          ) : (
            <>
              <span className="toast-text"><strong>Added to your notebook</strong></span>
              <button
                type="button"
                hidden={!added.here}
                className="btn ghost small"
                onClick={() => {
                  setTutorOpen(false);
                  setGraph((g) => ({ ...g, open: false }));
                  setNotes((n) => ({ open: true, noteId: added.noteId, openSeq: n.openSeq + 1, refresh: n.refresh + 1 }));
                  setAdded(null);
                }}
              >
                Open
              </button>
            </>
          )}
        </div>
      )}
      {panelOpen && <PanelResizer {...panel} />}
      {session && notebookId && notes.open && (
        <aside className="tutor notes-drawer" aria-label="Notes">
          <div className="head-row">
            <h2>Notes</h2>
            <button type="button" className="icon-btn" aria-label="Close" onClick={() => setNotes((n) => ({ ...n, open: false }))}>×</button>
          </div>
          <div className="notes-drawer-body">
            <NotebookPane
              notebookId={notebookId}
              openNoteId={notes.noteId}
              openSeq={notes.openSeq}
              refresh={notes.refresh}
              compact
              onChanged={() => setSavedSeq((n) => n + 1)}
              notFound={new Set(marks.missing)}
              onShow={(note) => {
                // A passage of this lesson: the explanation, at the passage.
                if (note.origin?.kind === "session" && note.origin.sessionId === session?.id) {
                  // Highlighted in a question or a problem rather than the explanation: that has no place to show it in.
                  if (!note.origin.anchor) return "This was highlighted outside the explanation: in a question of this lesson, or in your conversation with the tutor.";
                  if (step === "learn" && marks.reveal(note.id)) return;
                  setShowMissed(false);
                  setPendingShow(note.id);
                  if (step !== "learn") void go("learn");
                  return;
                }
                if (note.origin?.kind === "session") return "That passage is from an earlier lesson, which is finished. It is kept in the note.";
                return "That passage is in a document: open it from the Notebooks page or the goal's resources.";
              }}
            />
          </div>
        </aside>
      )}
      {session && active && !summary && graph.open && (
        <aside className="tutor graph-drawer" aria-label="Graph">
          <div className="head-row">
            <h2>Graph</h2>
            <button type="button" className="icon-btn" aria-label="Close" onClick={() => setGraph((g) => ({ ...g, open: false }))}>×</button>
          </div>
          <Suspense fallback={<p className="hint">Loading…</p>}>
            <GraphPanel start={graph.start} startSeq={graph.seq} />
          </Suspense>
        </aside>
      )}
      {session && active && <TutorDrawer session={session} slug={slug} onGoalStarted={onGoalStarted} onOpenGoal={onOpenGoal} {...(bp?.focus && bp.practiceCount > 0 ? { onWorksheet: (offer: OfferedWorksheet) => { setSheetOffer(offer); setMakingSheet(true); } } : {})} open={tutorOpen && !summary} onClose={() => setTutorOpen(false)} quote={quote} quoteIsProblem={quoteIsProblem} onClearQuote={() => setQuoteText(null)} onRestoreQuote={setQuoteText} {...(notebookId ? { onKeep: keepReply } : {})} />}
    </section>
    )}
    </PhoneAnswers>
  );
}
