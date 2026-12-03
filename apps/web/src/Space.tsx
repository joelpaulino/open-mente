import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { Estimate, GoalSummary, SpaceAnswer, SpaceDepth, SpaceView } from "./api.ts";
import { CostHint, costText, modelsText, tokenRange } from "./CostEstimate.tsx";
import { FileTextButton } from "./FileTextButton.tsx";
import { assumedBackground, backgroundGoal } from "./assumes.ts";
import { useJobs } from "./jobs.tsx";

const savedDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const range = ([lo, hi]: [number, number]) => (lo === hi ? `${lo}` : `${lo}–${hi}`);

type MaterialInput = { url: string } | { title: string; text: string };

/**
 * Something to study, three ways in: a link, a file, or pasted text. Used to start a space and to
 * add more material to one. Each way keeps what was put there, so switching by mistake loses nothing.
 */
export function MaterialForm({ submit, onSubmit, onCancel }: { /** What the button says. */ submit: string; onSubmit: (input: MaterialInput) => Promise<void>; onCancel: () => void }) {
  const [how, setHow] = useState<"link" | "file" | "text">("link");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<{ title: string; text: string; truncated: number } | null>(null);
  const [pasted, setPasted] = useState({ title: "", text: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const doc = how === "file" ? file : how === "text" ? pasted : null;
  const setTitle = (title: string) => (how === "file" ? setFile((f) => (f ? { ...f, title } : f)) : setPasted((p) => ({ ...p, title })));
  async function send() {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(doc ? { title: doc.title.trim(), text: doc.text } : { url: url.trim() });
    } catch (e) {
      // Here a PDF link has a better answer than the reader's own.
      const message = (e as Error).message;
      setError(/is a PDF/.test(message) ? "That link is a PDF. Download it, then add it as a file instead." : message);
      setBusy(false);
    }
  }
  const tooShort = !!doc && doc.text.trim().length < 400;
  const unnamed = !!doc && !tooShort && doc.title.trim().length < 2;
  const ready = doc ? !tooShort && !unnamed : url.trim().length > 0;

  return (
    <form
      className="material-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) void send();
      }}
    >
      <div className="segmented" role="tablist" aria-label="How to add it">
        {(
          [
            ["link", "A link"],
            ["file", "A file"],
            ["text", "Pasted text"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={how === id}
            className={how === id ? "active" : ""}
            onClick={() => {
              setHow(id);
              setError(null);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {how === "link" && (
        <label className="field">
          <span>Link <em>the page's text and figures are saved so you can read it here</em></span>
          <input type="url" value={url} maxLength={2000} placeholder="https://…" autoFocus onChange={(e) => setUrl(e.target.value)} />
        </label>
      )}
      {how === "file" && (
        <div className="field">
          <span>File <em>a PDF or text file; it's read on this computer</em></span>
          {!file ? (
            <FileTextButton maxChars={600000} label="Choose a file" onText={(text, title, info) => setFile({ title, text, truncated: info?.truncated ?? 0 })} />
          ) : (
            <p className="hint" role="status">
              Read {file.text.length.toLocaleString()} characters
              {file.truncated ? ` (the last ${file.truncated.toLocaleString()} didn't fit and were left out)` : ""}.{" "}
              {tooShort ? "That's too little text to study (a scanned PDF has no text to read)." : "You can read and check it in the space."}{" "}
              <button type="button" className="link" onClick={() => setFile(null)}>Choose another</button>
            </p>
          )}
        </div>
      )}
      {how === "text" && (
        <label className="field">
          <span>Text <em>notes, a chapter, a transcript, anything you can paste</em></span>
          <textarea rows={8} value={pasted.text} maxLength={600000} placeholder="Paste it here." autoFocus onChange={(e) => setPasted((p) => ({ ...p, text: e.target.value }))} />
          {tooShort && pasted.text.trim().length > 0 && <span className="hint">A few paragraphs at least: there's too little here to study yet.</span>}
        </label>
      )}
      {doc && (
        <label className="field">
          <span>What to call it</span>
          <input value={doc.title} maxLength={300} placeholder="A short name for this material" onChange={(e) => setTitle(e.target.value)} />
          {unnamed && <span className="hint">Give it a name of at least two characters.</span>}
        </label>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
      <p className="hint">Saving it costs nothing: no model is called until you ask the tutor something.</p>
      <div className="actions">
        <button type="submit" className="btn" disabled={!ready || busy}>{busy ? "Reading it…" : submit}</button>
        <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/**
 * Start a research space (RS1) from whatever you want to understand. The material is saved and
 * mapped on this computer; no model is called until you ask the tutor something (D66). More
 * material can be added in the space before its path is built.
 */
export function SpaceNew({ onCreated, onCancel }: { onCreated: (slug: string) => void; onCancel: () => void }) {
  // The link already has a space: say so and offer it, instead of landing there unexplained.
  const [existing, setExisting] = useState<string | null>(null);
  const [level, setLevel] = useState<SpaceDepth["id"]>("conversational");
  return (
    <section className="page space-new">
      <div className="page-head">
        <h1>New research space</h1>
        <p className="muted">A place to read something closely, with your tutor and your notebook beside it. Opening it is free: nothing is sent to a model until you ask the tutor something. You can add more to read once it's made.</p>
      </div>
      <div className="panel space-depth">
        <div>
          <h2>How well do you want to understand it?</h2>
          <p className="muted">This sets how the tutor talks to you. You can change it later.</p>
        </div>
        <div className="depth-cards levels" role="radiogroup" aria-label="Level">
          {LEVELS.map((l) => (
            <label key={l.id} className={`depth-card ${level === l.id ? "chosen" : ""}`}>
              <input type="radio" name="level" className="visually-hidden" checked={level === l.id} onChange={() => setLevel(l.id)} />
              <span className="depth-name">
                {l.label}
                <span className="depth-check" aria-hidden="true">{level === l.id ? "✓" : ""}</span>
              </span>
              <span className="depth-can">{l.can}</span>
            </label>
          ))}
        </div>
      </div>
      <div className="panel">
        <div className="field">
          <span>What do you want to read?</span>
        </div>
        {existing ? (
          <div className="actions" role="status">
            <span>You already have a research space for that link.</span>
            <button type="button" className="btn" onClick={() => onCreated(existing)}>Open it</button>
            <button type="button" className="btn ghost" onClick={() => setExisting(null)}>Use something else</button>
          </div>
        ) : (
          <MaterialForm
            submit="Open the space"
            onSubmit={async (input) => {
              const made = await api.createSpace({ ...input, depth: level });
              if (made.existing) setExisting(made.slug);
              else onCreated(made.slug);
            }}
            onCancel={onCancel}
          />
        )}
      </div>
    </section>
  );
}

/** The levels a space can be read at (D66), as the gateway names them. */
const LEVELS: { id: SpaceDepth["id"]; label: string; can: string }[] = [
  { id: "gist", label: "Gist", can: "Say what it is and why it matters." },
  { id: "conversational", label: "Conversational", can: "Explain it to a colleague and follow a discussion about it." },
  { id: "working", label: "Working", can: "Reproduce its argument and read its formulas and results." },
  { id: "expert", label: "Expert", can: "Critique it, build on it, place it among related work." },
];

/** Two estimates as one: what the whole thing comes to. Unpriced if either part is. */
function total(a: Estimate, b: Estimate): Estimate {
  return {
    tokens: [a.tokens[0] + b.tokens[0], a.tokens[1] + b.tokens[1]],
    costUsd: a.costUsd && b.costUsd ? [a.costUsd[0] + b.costUsd[0], a.costUsd[1] + b.costUsd[1]] : null,
    unpriced: [...new Set([...a.unpriced, ...b.unpriced])],
    calibrated: a.calibrated && b.calibrated,
    models: { ...a.models, ...b.models },
  };
}

/**
 * One depth, as a card to pick: its name, what you'll be able to do, and two facts side by side
 * (how many sessions, what it comes to in all). The radio button itself is there for the keyboard
 * and screen readers; the whole card is the target.
 */
function DepthCard({ d, chosen, onChoose }: { d: SpaceDepth; chosen: boolean; onChoose: () => void }) {
  const all = d.estimate ? total(d.estimate.plan, d.estimate.sessions) : null;
  return (
    <label className={`depth-card ${chosen ? "chosen" : ""}`}>
      <input type="radio" name="depth" className="visually-hidden" checked={chosen} onChange={onChoose} />
      <span className="depth-name">
        {d.label}
        <span className="depth-check" aria-hidden="true">{chosen ? "✓" : ""}</span>
      </span>
      <span className="depth-can">You'll be able to {d.can}.</span>
      <span className="depth-facts">
        <span>
          <strong>{range(d.concepts)}</strong> short {d.concepts[1] === 1 ? "session" : "sessions"}
        </span>
        {/* In a card there's room for one short figure: the cost, or the tokens when a model has no price (which model is on hover and by the button). */}
        {all && <span className="hint" title={modelsText(all) || "With your models"}>{all.costUsd ? costText(all) : tokenRange(all.tokens)}</span>}
      </span>
    </label>
  );
}

/**
 * A research space before it has a path: its material with the map of its sections (free), and the
 * depth to choose, each with its estimate. Building the path is the first thing that calls a model,
 * and the page says which model and where the material goes.
 */
export function SpaceStart({ summary, onRead }: { summary: GoalSummary; onRead: (sourceId: number) => void }) {
  const { goal } = summary;
  const [space, setSpace] = useState<SpaceView | null>(null);
  const [depth, setDepth] = useState<SpaceDepth["id"]>(goal.depth ?? "conversational");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Adding another link, file or pasted text before the path is built.
  const [adding, setAdding] = useState(false);
  const jobs = useJobs();
  const otherJob = jobs.job?.state === "running";
  const reload = () => api.getSpace(goal.slug).then(setSpace);

  useEffect(() => {
    let live = true;
    api
      .getSpace(goal.slug)
      .then((s) => {
        if (!live) return;
        setSpace(s);
        if (s.depth) setDepth(s.depth);
      })
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [goal.slug]);

  async function build() {
    setBusy(true);
    setError(null);
    try {
      await api.chooseSpaceDepth(goal.slug, depth);
      // Built in the background, like any roadmap: the toast follows you and the draft appears here.
      jobs.buildPlan({ slug: goal.slug, statement: goal.statement, kind: goal.kind }, null, null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!space) return error ? <p className="error-text" role="alert">{error}</p> : <p className="muted thinking">Opening your material…</p>;
  const chosen = space.depths.find((d) => d.id === depth);
  return (
    <>
      <div className="panel space-material">
        <h2>Your material</h2>
        {space.material.length === 0 && <p className="muted">This space has no material yet. Add an article in Resources below.</p>}
        {space.material.map((m) => (
          <div key={m.sourceId} className="material">
            <div className="head-row">
              <div>
                <strong>{m.title}</strong>
                <p className="muted">
                  {[m.site, `${m.words.toLocaleString()} words`, `saved ${savedDay(m.retrievedAt)}`].filter(Boolean).join(" · ")}
                </p>
              </div>
              <span className="row-end">
                <button type="button" className="btn secondary small" onClick={() => onRead(m.sourceId)}>Read</button>
                {space.material.length > 1 && (
                  <button
                    type="button"
                    className="btn ghost small"
                    aria-label={`Remove ${m.title}`}
                    onClick={() => {
                      if (!window.confirm(`Remove "${m.title}" from this space? Its saved copy and highlights' marks go with it; your notes stay.`)) return;
                      void api
                        .deleteSource(m.sourceId)
                        .then(reload)
                        .catch((e: Error) => setError(e.message));
                    }}
                  >
                    Remove
                  </button>
                )}
              </span>
            </div>
            <details open={m.sections.length <= 12 && space.material.length === 1}>
              <summary>{m.sections.length === 1 ? "1 section" : `${m.sections.length} sections`}</summary>
              <ol className="section-map">
                {m.sections.map((s, i) => (
                  <li key={i}>
                    <span>{s.heading}</span>
                    <span className="muted">{s.words.toLocaleString()} words</span>
                  </li>
                ))}
              </ol>
            </details>
          </div>
        ))}
        {adding ? (
          <MaterialForm
            submit="Add to this space"
            onCancel={() => setAdding(false)}
            onSubmit={async (input) => {
              const r = await api.addSpaceMaterial(goal.slug, input);
              setSpace((sp) => (sp ? { ...sp, material: r.material } : sp));
              setAdding(false);
              // The estimates count the material: read them again.
              void reload().catch(() => {});
            }}
          />
        ) : (
          <div className="actions">
            <button type="button" className="btn ghost small" onClick={() => setAdding(true)}>+ Add material</button>
            {space.material.length > 1 && <span className="hint">Your path is planned across all of it.</span>}
          </div>
        )}
      </div>

      <div className="panel space-depth">
        <div>
          <h2>How deeply do you want to understand it?</h2>
          <p className="muted">Pick one. Each step of your path is a short reading from the material, a few questions, and your own explanation.</p>
        </div>
        <div className="depth-cards" role="radiogroup" aria-label="Depth">
          {space.depths.map((d) => (
            <DepthCard key={d.id} d={d} chosen={d.id === depth} onChoose={() => setDepth(d.id)} />
          ))}
        </div>
        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="depth-go">
          <button type="button" className="btn" disabled={busy || otherJob || !space.model || space.material.length === 0} title={otherJob ? "One at a time: something else is being prepared" : undefined} onClick={() => void build()}>
            {busy ? "Starting…" : `Build my ${chosen ? chosen.label.toLowerCase() : ""} path`}
          </button>
          {chosen?.estimate && (
            <span className="muted depth-cost">
              <CostHint estimate={chosen.estimate.plan} per="to plan it now" />, then <CostHint estimate={chosen.estimate.sessions} per="as you study" />.
            </span>
          )}
        </div>
        {space.model ? (
          <p className="hint depth-where">
            {space.model.local
              ? `Planning, teaching and grading use ${space.model.refs.join(", ")}, on this computer: your material stays here.`
              : `Planning, teaching and grading use ${space.model.refs.join(", ")}: the passages each step needs are sent to ${space.model.refs.length === 1 ? "that provider" : "those providers"}. Reading, the section map, search and your notes stay on this computer.`}
          </p>
        ) : (
          <p className="hint">Connect a model to build the path.</p>
        )}
      </div>
    </>
  );
}

/**
 * What the material takes for granted (RS3): the background its path names instead of teaching.
 * Each is a suggested goal: nothing exists, and nothing is spent, until you start one, and then it
 * is an ordinary goal planned on its own page. One you've started is offered to open instead.
 */
export function SpaceAssumes({ summary, onOpenGoal }: { summary: GoalSummary; onOpenGoal: (slug: string) => void }) {
  const { goal } = summary;
  const topics = assumedBackground(summary.plan?.plan.draft.assumptions ?? []);
  // The goals that exist, to tell a suggestion from one already started.
  const [goals, setGoals] = useState<{ slug: string; statement: string }[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (topics.length) api.listGoals().then((g) => live && setGoals(g)).catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [goal.slug, topics.length]);
  if (!topics.length) return null;

  async function start(topic: string) {
    setBusy(topic);
    setError(null);
    try {
      const made = await api.createGoal({
        kind: "competence",
        statement: backgroundGoal(topic).slice(0, 200),
        // A space is named 'Understand "<title>"': the reason names the material itself.
        why: `Background for ${goal.statement.replace(/^Understand "(.*)"$/, "$1")}`.slice(0, 300),
        weeklyHours: goal.weeklyHours,
        targetLevel: "working",
        mode: goal.mode,
      });
      onOpenGoal(made.goal.slug);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="panel space-assumes">
      <div>
        <h2>What this material assumes</h2>
        <p className="muted">Background it takes for granted instead of teaching. If one of these is new to you, start a goal for it: it's planned on its own page, and nothing is spent until you build its roadmap there.</p>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      <ul className="assumes-list">
        {topics.map((topic) => {
          const started = goals?.find((g) => g.statement.toLowerCase() === backgroundGoal(topic).toLowerCase());
          return (
            <li key={topic}>
              <span>{topic}</span>
              {/* Nothing to press until the goals are known: one already started must not be started twice. */}
              {!goals ? null : started ? (
                <button type="button" className="btn ghost small" onClick={() => onOpenGoal(started.slug)}>Open its goal</button>
              ) : (
                <button type="button" className="btn secondary small" disabled={busy !== null} onClick={() => void start(topic)}>{busy === topic ? "Starting…" : "Start a goal"}</button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The last answer in each space, kept while the app is open: following a quote into the reader and coming back doesn't lose it. */
const lastAsked = new Map<string, { question: string; answer: SpaceAnswer; kept: boolean }>();

/**
 * Ask your material (RS4): a question answered only from the space's saved copies. The passages are
 * picked on this computer; the tutor model answers from them, and every sentence shown carries
 * words of the material that were checked to be there. An answer can be kept in the notebook.
 */
export function SpaceAsk({ slug, onRead, onKept }: { slug: string; onRead: (sourceId: number, passage?: string) => void; /** An answer was kept in the notebook. */ onKept?: () => void }) {
  const [view, setView] = useState<SpaceView | null>(null);
  const [question, setQuestion] = useState("");
  const [asked, setAskedState] = useState(lastAsked.get(slug) ?? null);
  const setAsked = (a: NonNullable<typeof asked>) => {
    lastAsked.set(slug, a);
    setAskedState(a);
  };
  const [busy, setBusy] = useState<"ask" | "keep" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.getSpace(slug).then((v) => live && setView(v)).catch(() => {});
    return () => {
      live = false;
    };
  }, [slug]);

  async function ask(e: React.FormEvent) {
    e.preventDefault();
    const q = question.trim();
    if (q.length < 3 || busy) return;
    setBusy("ask");
    setError(null);
    try {
      setAsked({ question: q, answer: await api.askSpace(slug, q), kept: false });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }
  /** The answer as a note: the tutor's sentences, each with its quote and where it is from. */
  async function keep() {
    if (!asked || asked.kept || busy) return;
    setBusy("keep");
    setError(null);
    try {
      const { notebook } = await api.getGoalNotebook(slug);
      const first = asked.answer.sentences[0]!;
      await api.addNote(notebook.id, {
        title: asked.question.slice(0, 200),
        doc: api.textToDoc(asked.answer.sentences.map((s) => `${s.text}\n\n“${s.quote}” (${s.title}${s.where ? `, ${s.where}` : ""})`).join("\n\n")),
        origin: { kind: "resource", label: first.title.slice(0, 200), resourceId: first.sourceId, by: "tutor" },
      });
      setAsked({ ...asked, kept: true });
      onKept?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }
  const answer = asked?.answer;
  const who = view?.ask;
  return (
    <div className="panel space-ask">
      <div>
        <h2>Ask your material</h2>
        <p className="muted">
          Answered only from what you saved here, and each sentence shows the words it rests on. The passages are picked on this computer
          {who ? (who.local ? `; ${who.model} answers from them here.` : `, and only those are sent to ${who.model}.`) : "."}
        </p>
      </div>
      <form className="ask-form" onSubmit={(e) => void ask(e)}>
        <input type="text" value={question} maxLength={500} placeholder="e.g. Why does it divide by the square root?" aria-label="Your question about this material" onChange={(e) => setQuestion(e.target.value)} />
        <button type="submit" className="btn" disabled={busy !== null || question.trim().length < 3 || !who}>{busy === "ask" ? "Reading…" : "Ask"}</button>
        {who?.estimate && <CostHint estimate={who.estimate} />}
      </form>
      {view && !who && <p className="hint">Connect a model in Settings to ask.</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="ask-answer" aria-live="polite">
        {asked && answer && (
          <>
            <h3>{asked.question}</h3>
            {answer.covered ? (
              <>
                <ol>
                  {answer.sentences.map((s, i) => (
                    <li key={i}>
                      <p>{s.text}</p>
                      <blockquote>
                        “{s.quote}”
                        <button type="button" className="link" onClick={() => onRead(s.sourceId, s.quote)}>{s.title}{s.where ? `, ${s.where}` : ""}</button>
                      </blockquote>
                    </li>
                  ))}
                </ol>
                {answer.dropped > 0 && <p className="hint">{answer.dropped === 1 ? "One sentence was" : `${answer.dropped} sentences were`} left out: the words given for {answer.dropped === 1 ? "it" : "them"} aren't in your material.</p>}
                <div>
                  {asked.kept ? <span className="hint" role="status">Kept in this space's notebook.</span> : <button type="button" className="btn ghost small" disabled={busy !== null} onClick={() => void keep()}>Keep in notebook</button>}
                </div>
              </>
            ) : answer.passages === 0 ? (
              <p className="muted">Nothing in your material is close to that, so nothing was sent to a model. Try the words the material uses.</p>
            ) : (
              <p className="muted">
                Your material doesn't answer that{answer.missing ? `: ${answer.missing}` : "."}
                {answer.dropped > 0 ? " (An answer was written, but its quotes aren't in your material, so it isn't shown.)" : ""}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
