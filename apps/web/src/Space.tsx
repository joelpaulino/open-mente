import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { Estimate, GoalSummary, SpaceDepth, SpaceView } from "./api.ts";
import { CostHint, costText, modelsText, tokenRange } from "./CostEstimate.tsx";
import { FileTextButton } from "./FileTextButton.tsx";
import { useJobs } from "./jobs.tsx";

const savedDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const range = ([lo, hi]: [number, number]) => (lo === hi ? `${lo}` : `${lo}–${hi}`);

/**
 * Start a research space (RS1): give it a link, or a PDF or text file. The material is saved and
 * mapped on this computer; no model is called until you choose a depth and build the path.
 */
export function SpaceNew({ onCreated, onCancel }: { onCreated: (slug: string) => void; onCancel: () => void }) {
  const [url, setUrl] = useState("");
  const [doc, setDoc] = useState<{ title: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const { slug } = await api.createSpace(doc ? { title: doc.title.trim(), text: doc.text } : { url: url.trim() });
      onCreated(slug);
    } catch (e) {
      // On this page a PDF link has a better answer than the reader's own.
      const message = (e as Error).message;
      setError(/is a PDF/.test(message) ? "That link is a PDF. Download it, then choose the file below instead." : message);
      setBusy(false);
    }
  }
  const tooShort = !!doc && doc.text.trim().length < 400;
  const ready = doc ? doc.title.trim().length >= 2 && doc.text.trim().length >= 400 : url.trim().length > 0;

  return (
    <section className="page space-new">
      <div className="page-head">
        <h1>Research a link or PDF</h1>
        <p className="muted">
          Give it something you want to understand: an article, a paper, a chapter. You'll get a space that guides you through it, as deeply as you choose, with your notebook beside it.
        </p>
      </div>
      <form
        className="panel"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) void create();
        }}
      >
        {!doc && (
          <label className="field">
            <span>A link <em>the page's text and figures are saved so you can read it here</em></span>
            <input type="url" value={url} maxLength={2000} placeholder="https://arxiv.org/html/1706.03762v7" autoFocus onChange={(e) => setUrl(e.target.value)} />
          </label>
        )}
        {!url.trim() && (
          <div className="field">
            <span>{doc ? "Your document" : "Or a document"} <em>a PDF or text file; it's read on this computer</em></span>
            {!doc && <FileTextButton maxChars={600000} onText={(text, name) => setDoc({ title: name, text })} />}
            {doc && (
              <>
                <p className="hint" role="status">Read {doc.text.length.toLocaleString()} characters. {tooShort ? "That's too little text to study: a scanned PDF has no text to read." : "You can read and check it in the space."}</p>
                <label className="field">
                  <span>What to call it</span>
                  <input value={doc.title} maxLength={300} onChange={(e) => setDoc({ ...doc, title: e.target.value })} />
                </label>
                <button type="button" className="link" onClick={() => setDoc(null)}>Use a link instead</button>
              </>
            )}
          </div>
        )}
        {error && <p className="error-text" role="alert">{error}</p>}
        <p className="hint">Saving and mapping the material costs nothing: no model is called until you choose how deeply to study it.</p>
        <div className="actions">
          <button type="submit" className="btn" disabled={!ready || busy}>{busy ? "Reading it…" : "Create the space"}</button>
          <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>
        </div>
      </form>
    </section>
  );
}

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
  const jobs = useJobs();
  const otherJob = jobs.job?.state === "running";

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
              <button type="button" className="btn secondary small" onClick={() => onRead(m.sourceId)}>Read</button>
            </div>
            <details open={m.sections.length <= 12}>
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
