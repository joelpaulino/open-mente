import { useEffect, useRef, useState } from "react";
import { PhoneAnswers, PhoneDraft, usePhotoSubmitted } from "./PhoneLink.tsx";
import * as api from "./api.ts";
import type { PracticeItem, PracticeProgress, PracticeState } from "./api.ts";
import { EstimateNote } from "./FeatureUsage.tsx";
import { MathAnswer } from "./MathAnswer.tsx";
import { ActionCost, useActionEstimates } from "./CostEstimate.tsx";
import { InlineText, MathText } from "./MathText.tsx";
import { WorkedAnswer } from "./WorkedAnswer.tsx";
import { ProblemTools } from "./ProblemTools.tsx";
import { usePracticeTutor } from "./PracticeTutor.tsx";

const TYPE_HINT: Record<PracticeItem["type"], string> = {
  numeric: "A number: 3/4, 2^3, sqrt(2), pi/2",
  expression: "A formula: use ^ for powers, * or a space for multiplication, sqrt(), sin(), e^x",
  code: "Python. Run against the problem's tests when you check.",
  quantity: "A number and a unit: 9.8 m/s^2, 2.0 kJ/mol, 0.25 M",
  choice: "",
  equation: "",
  short: "A few sentences in your own words",
  chronology: "",
  essay: "Write your answer here",
  revise: "",
  identify: "",
  analysis: "What do you see, and what does it do?",
  task: "",
};

/** "Water Lilies — Claude Monet, 1906, Oil on canvas" */
const label = (a: api.ArtworkLabel) => [`${a.title}${a.artist ? ` — ${a.artist}` : ""}`, a.dateText, a.medium].filter(Boolean).join(", ");

/** The artwork, with its label only when the question isn't asking who made it. */
function ArtImage({ item }: { item: PracticeItem }) {
  if (!item.image) return null;
  const shown = item.artwork;
  return (
    <figure className="artwork">
      <img src={item.image} alt={shown ? label(shown) : "The artwork for this question"} loading="lazy" />
      <figcaption>
        {shown ? <span>{label(shown)}</span> : item.medium ? <span>{item.medium}</span> : null}
        <span className="hint">
          {item.credit}
          {shown?.pageUrl ? <> · <a href={shown.pageUrl} target="_blank" rel="noreferrer">Museum page</a></> : null}
        </span>
      </figcaption>
    </figure>
  );
}

/** Your own images (lecture slides, museum photos) for visual-art practice. */
function ArtUploads({ slug }: { slug: string }) {
  const [works, setWorks] = useState<api.UploadedArtwork[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [year, setYear] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.listArt(slug).then(setWorks).catch(() => setWorks([]));
  }, [slug]);

  async function add() {
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return setError("Use a JPEG, PNG or WebP image (on an iPhone, export HEIC photos as JPEG).");
    if (file.size > 15 * 1024 * 1024) return setError("That image is over 15 MB. Export a smaller copy.");
    setBusy(true);
    setError(null);
    try {
      const a = await api.uploadArt(slug, file, { title: title.trim(), ...(artist.trim() ? { artist: artist.trim() } : {}), year: year.trim() ? Number(year) : null });
      setWorks((w) => [a, ...w.filter((x) => x.id !== a.id)]);
      setFile(null);
      setTitle("");
      setArtist("");
      setYear("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="panel art-uploads">
      <summary>Your own images {works.length ? `(${works.length})` : ""}</summary>
      <p className="hint">
        Add slides from your course or photos from a museum visit. Practice mixes them with public-domain works from the Art Institute of Chicago and the Met. What
        you enter is what answers are checked against, so be accurate.
      </p>
      {works.length > 0 && (
        <ul className="art-thumbs">
          {works.map((w) => (
            <li key={w.id}><img src={w.image} alt={label(w)} /><span>{label(w)}</span></li>
          ))}
        </ul>
      )}
      <div className="upload-row">
        <input type="file" accept="image/jpeg,image/png,image/webp" aria-label="Image file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <input value={title} maxLength={300} placeholder="Title" aria-label="Title" onChange={(e) => setTitle(e.target.value)} />
        <input value={artist} maxLength={200} placeholder="Artist (if known)" aria-label="Artist" onChange={(e) => setArtist(e.target.value)} />
        <input value={year} inputMode="numeric" maxLength={5} placeholder="Year" aria-label="Year" onChange={(e) => setYear(e.target.value.replace(/[^\d-]/g, ""))} />
        <button type="button" className="btn secondary small" disabled={busy || !file || !title.trim()} onClick={() => void add()}>{busy ? "Adding…" : "Add image"}</button>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
    </details>
  );
}

/** Put events in order: move each one earlier or later (keyboard- and screen-reader-friendly). */
function ChronologyInput({ events, order, onChange, disabled }: { events: string[]; order: number[]; onChange: (o: number[]) => void; disabled: boolean }) {
  const move = (pos: number, by: -1 | 1) => {
    const next = [...order];
    [next[pos], next[pos + by]] = [next[pos + by]!, next[pos]!];
    onChange(next);
  };
  return (
    <ol className="chronology" aria-label="Events, earliest first">
      {order.map((i, pos) => (
        <li key={i}>
          <span className="pos" aria-hidden="true">{pos + 1}</span>
          <span className="event"><MathText text={events[i] ?? ""} /></span>
          <span className="move">
            <button type="button" className="btn ghost small" disabled={disabled || pos === 0} aria-label={`Move "${events[i]}" earlier`} onClick={() => move(pos, -1)}>↑</button>
            <button type="button" className="btn ghost small" disabled={disabled || pos === order.length - 1} aria-label={`Move "${events[i]}" later`} onClick={() => move(pos, 1)}>↓</button>
          </span>
        </li>
      ))}
    </ol>
  );
}

const pct = (s: number) => `${Math.round(s * 100)}%`;

/**
 * "This grade looks wrong": another model grades the latest answer again from scratch, and its
 * grade replaces the first one (up or down). One per answer.
 */
function SecondOpinion({ item, onUpdate }: { item: PracticeItem; onUpdate: (i: PracticeItem) => void }) {
  const costs = useActionEstimates();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sameModel, setSameModel] = useState(false);
  const latest = [...item.attempts].reverse().find((a) => a.kind === "answer");
  if (!item.appealable || !latest) return null;

  if (latest.appeal) {
    return (
      <div className="second-opinion" aria-live="polite">
        <div>
          <strong>Second opinion: {pct(latest.score)}</strong> (first grade {pct(latest.appeal.originalScore)})
          {latest.appeal.model && <> · <code>{latest.appeal.model}</code></>}
        </div>
        <p>{latest.appeal.feedback}</p>
        <span className="hint">
          {sameModel ? "Only one model is connected, so it graded your answer again from scratch. " : ""}This grade replaces the first one.
        </span>
      </div>
    );
  }

  async function ask() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.appeal(item.id, reason.trim() || null);
      setSameModel(!r.differentModel);
      onUpdate(r.item);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return open ? (
    <div className="second-opinion">
      <label className="field">
        <span>What did the grader miss? <em>— optional</em></span>
        <textarea rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <span className="hint">A different model grades your answer again from scratch. Its grade replaces this one, even if it's lower.</span>
      <div className="actions">
        <button type="button" className="btn secondary small" disabled={busy} onClick={() => void ask()}>{busy ? "Getting a second opinion…" : "Get a second opinion"}</button>
        <ActionCost estimate={costs?.appeal} />
        <button type="button" className="btn ghost small" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  ) : (
    <button type="button" className="btn ghost small appeal" onClick={() => setOpen(true)}>This grade looks wrong</button>
  );
}

/** "C3H8" → C₃H₈ with real subscripts. */
function Formula({ f }: { f: string }) {
  return (
    <span className="formula">
      {f.split(/(\d+)/).map((part, i) => (/^\d+$/.test(part) ? <sub key={i}>{part}</sub> : <span key={i}>{part}</span>))}
    </span>
  );
}

/** Balance an equation: one small number box in front of each substance. */
function EquationInput({ item, value, onChange, disabled }: { item: PracticeItem; value: string[]; onChange: (v: string[]) => void; disabled: boolean }) {
  const species = [...(item.reactants ?? []), ...(item.products ?? [])];
  const nR = item.reactants?.length ?? 0;
  return (
    <div className="equation" aria-label="Balance the equation">
      {species.map((f, i) => (
        <span key={`${f}-${i}`} className="term">
          {i > 0 && <span className="op">{i === nR ? "→" : "+"}</span>}
          <input
            className="coef"
            inputMode="numeric"
            aria-label={`Coefficient for ${f}`}
            value={value[i] ?? ""}
            disabled={disabled}
            onChange={(e) => onChange(species.map((_, j) => (j === i ? e.target.value.replace(/\D/g, "").slice(0, 3) : (value[j] ?? ""))))}
          />
          <Formula f={f} />
        </span>
      ))}
    </div>
  );
}

function progressText(p: PracticeProgress | null): string {
  if (!p) return "Starting…";
  if (p.stage === "generating") return p.round === 1 ? "Writing problems…" : "Writing a few more…";
  if (p.stage === "verifying") return `Checking each answer (${p.checked} of ${p.total})…`;
  return "Dropped a problem that failed its check…";
}

/** Answers a model grades (the rest are checked by code, at no cost). */
const MODEL_GRADED = new Set<PracticeItem["type"]>(["short", "essay", "revise", "analysis", "task"]);

/** Answers checked by code from one line (a number, a formula, a quantity): in math and science, the check-in's box for the working sits above that line (PW1). */
const ANSWER_LINE = new Set<PracticeItem["type"]>(["numeric", "expression", "quantity"]);

export function ItemCard({ item, n, onUpdate, onAsk, band = null }: { item: PracticeItem; n: number; onUpdate: (i: PracticeItem) => void; /** Put this problem to the tutor beside the page, where there is one. */ onAsk?: ((text: string) => void) | undefined; /** The age band the page is laid out for: the youngest give a number or a word, with no formula box. */ band?: api.Band | null }) {
  const costs = useActionEstimates();
  // Math and science (not for the youngest): the check-in's answer box, with the formula editor and symbols (PW1).
  // For an answer checked by code, it holds the working, above the answer line; for a written one, the answer itself.
  const formulas = (item.pack === "math" || item.pack === "science") && band !== "k2";
  // Steps and answer in one box, graded as a check-in problem is (PW2), outside an exam; in an exam, the working
  // above the answer line (PW1), checked by code when the exam is finished.
  const worked = formulas && ANSWER_LINE.has(item.type) && !item.exam;
  const withWorking = formulas && ANSWER_LINE.has(item.type) && !!item.exam;
  const [working, setWorking] = useState(() => [...item.attempts].reverse().find((a) => a.kind === "answer")?.working ?? "");
  const [response, setResponse] = useState(item.type === "code" ? (item.starter ?? "") : item.type === "revise" ? (item.passage ?? "") : "");
  const [order, setOrder] = useState<number[]>(() => (item.events ?? []).map((_, i) => i));
  const [artistGuess, setArtistGuess] = useState("");
  const [yearGuess, setYearGuess] = useState("");
  const words = (response.trim().match(/\S+/g) ?? []).length;
  const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
  const unchanged = item.type === "revise" && norm(response) === norm(item.passage ?? "");
  const [coefs, setCoefs] = useState<string[]>([]);
  const [result, setResult] = useState<api.AttemptResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [hints, setHints] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const attempted = item.attempts.length > 0;
  const photoSubmitted = usePhotoSubmitted();

  async function check() {
    setBusy(true);
    setError(null);
    try {
      const answer =
        item.type === "equation"
          ? coefs.join(", ")
          : item.type === "chronology"
            ? order.join(",")
            : item.type === "identify"
              ? JSON.stringify({ artist: artistGuess.trim(), year: yearGuess.trim() })
              : response;
      const r = await api.attempt(item.id, answer, withWorking ? working : undefined, worked);
      // Submitted: the phone's photo for it is done with (PH10).
      photoSubmitted(`item:${item.id}`);
      setResult(r);
      onUpdate(r.item);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function reveal() {
    setBusy(true);
    try {
      const r = await api.reveal(item.id);
      onUpdate(r.item);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const appealed = [...item.attempts].reverse().find((a) => a.kind === "answer")?.appeal ?? null;
  const latest = item.attempts.at(-1);
  const last = result ?? (attempted ? { correct: latest!.correct, feedback: latest!.feedback ?? "", score: latest!.score, grader: latest!.model ? ("llm" as const) : ("deterministic" as const) } : null);
  // A multiple-choice question is answered once: its key shows with the result, so a second pick says nothing (as in a check-in).
  const choiceDone = item.type === "choice" && item.correctIndex !== undefined && !item.exam;

  return (
    <article className={`item panel ${last && !item.exam ? (last.correct ? "is-correct" : "is-wrong") : ""}`}>
      <div className="head-row">
        <span className="badge muted">Problem {n}</span>
        <span className="row-end">
          <span className="hint">{"●".repeat(item.difficulty)}{"○".repeat(3 - item.difficulty)}</span>
          {/* Not in an exam, which is closed-book: nothing is copied out or put to a tutor there. */}
          {/* The tutor is shown the working too, when there is some. */}
          {!item.exam && <ProblemTools parts={item} onAsk={onAsk && ((text) => {
            const work = (worked ? response : withWorking ? working : "").trim();
            onAsk(work ? `${text}\n\nMy working so far:\n${work}` : text);
          })} />}
        </span>
      </div>
      <ArtImage item={item} />
      <MathText text={item.prompt} />

      {item.type === "code" ? (
        <textarea className="code-input" rows={Math.min(14, Math.max(5, response.split("\n").length + 1))} spellCheck={false} value={response} onChange={(e) => setResponse(e.target.value)} aria-label="Your code" />
      ) : item.type === "identify" ? (
        <div className="identify-row">
          <input value={artistGuess} maxLength={200} placeholder="Artist" aria-label="Artist" autoComplete="off" onChange={(e) => setArtistGuess(e.target.value)} />
          <input value={yearGuess} inputMode="numeric" maxLength={5} placeholder="Year (about; −500 = 500 BCE)" aria-label="Year" autoComplete="off" onChange={(e) => setYearGuess(e.target.value.replace(/[^\d-]/g, ""))} />
        </div>
      ) : item.type === "task" ? (
        <>
          {item.rubric && (
            <details className="brief" open>
              <summary>What a strong attempt does</summary>
              <ul className="rubric">{item.rubric.map((r) => <li key={r}>{r}</li>)}</ul>
            </details>
          )}
          <textarea
            rows={item.original ? 16 : 7}
            value={response}
            maxLength={item.original ? 20_000 : 6000}
            aria-label={item.original ? "Your work" : "Your answer"}
            placeholder={item.original ? "Write or paste your work here: the whole argument, up to a few pages" : item.submit === "work" ? "Paste your work here" : "Do the task, then describe what you did and how it went against each point above"}
            onChange={(e) => setResponse(e.target.value)}
          />
          {item.original && (
            <p className={`hint${response.length >= 19_000 ? " warn" : ""}`}>
              {response.length.toLocaleString()} of 20,000 characters. You hand it in once.
            </p>
          )}
        </>
      ) : item.type === "analysis" ? (
        <textarea rows={5} value={response} maxLength={6000} placeholder={TYPE_HINT.analysis} aria-label="Your answer" onChange={(e) => setResponse(e.target.value)} />
      ) : item.type === "chronology" ? (
        <ChronologyInput events={item.events ?? []} order={order} onChange={setOrder} disabled={busy} />
      ) : item.type === "essay" || item.type === "revise" ? (
        <>
          {item.type === "revise" && item.passage && <blockquote className="passage">{item.passage}</blockquote>}
          {item.rubric && !item.solution && (
            <details className="brief">
              <summary>What a good answer does</summary>
              <ul className="rubric">{item.rubric.map((r) => <li key={r}>{r}</li>)}</ul>
            </details>
          )}
          <textarea rows={8} value={response} maxLength={20000} placeholder={TYPE_HINT.essay} aria-label="Your answer" onChange={(e) => setResponse(e.target.value)} />
          <span className="hint">
            {words} words{item.minWords && item.maxWords ? ` · the brief asks for ${item.minWords}–${item.maxWords}` : ""}
            {unchanged ? " · edit the passage, then check" : ""}
          </span>
        </>
      ) : worked ? (
        // As a check-in's problem (PW2): the steps and the answer in one box, graded on both.
        <WorkedAnswer
          rows={7}
          max={6000}
          value={response}
          onChange={setResponse}
          placeholder="Work it out: show your steps, then your answer"
          label="Your working and answer"
          above={<PhoneDraft k={`item:${item.id}`} current={response} onUse={setResponse} photoGradable />}
        />
      ) : item.type === "short" && formulas ? (
        // As a check-in's question in science: the answer with its formulas, as it reads under the box.
        <WorkedAnswer rows={4} max={4000} value={response} onChange={setResponse} placeholder={TYPE_HINT.short} label="Your answer" above={!item.exam && <PhoneDraft k={`item:${item.id}`} current={response} onUse={setResponse} />} />
      ) : item.type === "short" ? (
        <textarea rows={3} value={response} maxLength={4000} placeholder={TYPE_HINT.short} aria-label="Your answer" onChange={(e) => setResponse(e.target.value)} />
      ) : item.type === "choice" ? (
        <div className="options" role="radiogroup" aria-label="Choose one">
          {(item.options ?? []).map((o, i) => {
            const revealed = item.correctIndex !== undefined;
            const state = revealed ? (i === item.correctIndex ? "right" : String(i) === response ? "wrong" : "") : "";
            return (
              <label key={i} className={`option ${String(i) === response ? "selected" : ""} ${state}`}>
                <input type="radio" name={`choice-${item.id}`} checked={String(i) === response} disabled={choiceDone} onChange={() => setResponse(String(i))} />
                <span className="dot" aria-hidden="true" />
                <span className="option-label"><MathText text={o} /></span>
              </label>
            );
          })}
        </div>
      ) : item.type === "equation" ? (
        <EquationInput item={item} value={coefs} onChange={setCoefs} disabled={busy} />
      ) : withWorking ? (
        <div className="answer-with-working">
          <WorkedAnswer rows={5} value={working} onChange={setWorking} placeholder="Work it out: your steps (optional)" label="Your working" disabled={!!item.exam && attempted} />
          <div className="answer-line">
            <span className="answer-line-label" aria-hidden="true">Answer</span>
            {item.type === "quantity" ? (
              <input
                value={response}
                spellCheck={false}
                autoComplete="off"
                placeholder={TYPE_HINT.quantity}
                aria-label="Your answer"
                onChange={(e) => setResponse(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && response.trim() && !busy) void check();
                }}
              />
            ) : (
              <MathAnswer
                value={response}
                onChange={setResponse}
                onEnter={() => {
                  if (response.trim() && !busy && !(item.exam && attempted)) void check();
                }}
                placeholder={TYPE_HINT[item.type]}
                disabled={busy || (!!item.exam && attempted)}
              />
            )}
          </div>
          {!item.exam && <span className="hint">Only the answer is checked, by code. Your working is kept with it{onAsk ? ", and the tutor sees it when you ask about this problem" : ""}.</span>}
        </div>
      ) : item.type === "numeric" || item.type === "expression" ? (
        <MathAnswer
          value={response}
          onChange={setResponse}
          onEnter={() => {
            if (response.trim() && !busy && !(item.exam && attempted)) void check();
          }}
          placeholder={TYPE_HINT[item.type]}
          disabled={busy || (!!item.exam && attempted)}
        />
      ) : (
        <input
          value={response}
          spellCheck={false}
          autoComplete="off"
          placeholder={TYPE_HINT[item.type]}
          aria-label="Your answer"
          onChange={(e) => setResponse(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && response.trim() && !busy) void check();
          }}
        />
      )}
      {item.variables && item.variables.length > 0 && <span className="hint">Variables: {item.variables.join(", ")}</span>}

      {/* Kept answered too (PH10), to try again with; a multiple-choice problem, answered once, takes none. */}
      {!item.exam && !(item.type === "choice" && item.solution) && (
        item.type === "chronology" ? (
          <PhoneDraft
            k={`item:${item.id}`}
            current={order.join(",")}
            onUse={(t) => setOrder(t.split(",").map(Number))}
            describe={(t) => t.split(",").map((i, k) => `${k + 1}. ${item.events?.[Number(i)] ?? "?"}`).join("\n")}
          />
        ) : item.type === "choice" ? (
          <PhoneDraft k={`item:${item.id}`} current={response} onUse={setResponse} describe={(t) => item.options?.[Number(t)] ?? t} />
        ) : worked || (item.type === "short" && formulas) ? null : (
          // A photo of the work, read, goes into the working; a typed answer from the phone, into the answer line.
          <PhoneDraft k={`item:${item.id}`} current={response} onUse={setResponse} />
        )
      )}
      <div className="actions">
        {!choiceDone && <button
          type="button"
          className="btn"
          disabled={busy || (item.exam && attempted) || (item.type === "equation" ? coefs.filter(Boolean).length !== (item.reactants?.length ?? 0) + (item.products?.length ?? 0) : item.type === "chronology" ? false : item.type === "identify" ? !artistGuess.trim() && !yearGuess.trim() : !response.trim() || unchanged)}
          onClick={() => void check()}
        >
          {busy ? (item.exam ? "Saving…" : worked ? "Reading your answer…" : "Checking…") : item.exam ? (attempted ? "Answer recorded" : "Submit answer") : attempted ? "Submit again" : "Submit"}
        </button>}
        {item.type === "choice" && !item.exam && <span className="hint">Checked against the answer key. It counts half as much as a worked answer.</span>}
        {!item.exam && (MODEL_GRADED.has(item.type) || worked) && (
          <>
            {worked && <span className="hint">Graded on your steps and on reaching the right answer.</span>}
            <ActionCost estimate={costs?.grade} />
          </>
        )}
        {!item.exam && item.hints.length > hints && !item.solution && (
          <button type="button" className="btn ghost small" onClick={() => setHints(hints + 1)}>Hint</button>
        )}
        {!item.exam && !item.solution && (
          <button type="button" className="btn ghost small" disabled={busy} onClick={() => void reveal()} title="Counts as not knowing it yet">
            Show solution
          </button>
        )}
      </div>

      {hints > 0 && (
        <ul className="hints">
          {item.hints.slice(0, hints).map((h) => <li key={h}><MathText text={h} /></li>)}
        </ul>
      )}
      {last && last.feedback && (
        <div className={`fit ${appealed ? "replaced" : last.grader === "llm" ? (last.score >= 0.8 ? "ok" : last.score >= 0.5 ? "warn" : "error") : last.correct ? "ok" : "error"}`} aria-live="polite">
          {appealed ? <span className="hint">First grade, replaced by the second opinion below:</span> : null}
          {last.grader === "llm" ? (
            <>
              <strong>{Math.round((appealed ? appealed.originalScore : last.score) * 100)}%</strong>
              <MathText text={last.feedback} />
            </>
          ) : item.type === "choice" ? (
            <>
              <strong>{last.correct ? "✓ Right" : "✗ Not right"}</strong>
              <MathText text={last.feedback} />
            </>
          ) : (
            <strong>{last.correct ? "✓ " : "✗ "}{last.feedback}</strong>
          )}
          {result?.failures && result.failures.length > 0 && (
            <ul className="failures">
              {result.failures.map((f) => (
                <li key={f.test}><code>{f.test}</code> — {f.error}</li>
              ))}
            </ul>
          )}
          {result?.grader === "llm" && !worked && <span>Graded by your grader model against a rubric.</span>}
          {result && !result.counted && <span>Practice only: your first attempt is the one that counts toward mastery.</span>}
        </div>
      )}
      {item.exam && attempted && <p className="hint" aria-live="polite">✓ Answer recorded. You'll see how you did when you finish.</p>}
      {!item.exam && <SecondOpinion
        key={item.attempts.filter((a) => a.kind === "answer").length}
        item={item}
        onUpdate={(i) => {
          setResult(null);
          onUpdate(i);
        }}
      />}
      {error && <p className="alert error">{error}</p>}
      {item.solution && (
        <details className="solution" open={!!result && !result.correct}>
          <summary>
            {item.type === "short" || item.type === "essay" || item.type === "analysis" ? "Model answer" : item.type === "revise" ? "A strong revision" : item.type === "chronology" ? "Why this order" : item.type === "identify" ? "How to tell" : "Worked solution"}
            {item.answer ? <> · answer <code>{item.answer}</code></> : null}
            {item.coefficients ? <> · balanced <code>{item.coefficients.join(", ")}</code></> : null}
          </summary>
          {item.timeline && (
            <ol className="timeline">{item.timeline.map((t) => <li key={t.text}><strong>{t.year}</strong> {t.text}</li>)}</ol>
          )}
          <MathText text={item.solution} />
          {item.rubric && (
            <>
              <p className="hint">A full answer covers:</p>
              <ul className="rubric">{item.rubric.map((r) => <li key={r}>{r}</li>)}</ul>
            </>
          )}
        </details>
      )}
    </article>
  );
}

/** Practice a concept: generate verified problems, answer them, see worked solutions. */
export function Practice({ conceptId, onBack, onOpenGoal }: { conceptId: string; onBack: () => void; onOpenGoal: (slug: string) => void }) {
  const [state, setState] = useState<PracticeState | null>(null);
  const [progress, setProgress] = useState<PracticeProgress | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [difficulty, setDifficulty] = useState(2);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    api.getPractice(conceptId).then(setState).catch((e: Error) => setError(e.message));
    return () => abortRef.current?.abort();
  }, [conceptId]);

  async function generate() {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setGenerating(true);
    setError(null);
    setProgress(null);
    try {
      await api.generatePractice(conceptId, { count: 5, difficulty }, (e) => {
        if (e.type === "progress") setProgress(e.progress);
        else if (e.type === "done") setState((s) => (s ? { ...s, items: [...s.items, ...e.items] } : s));
        else setError(e.message);
      }, ctrl.signal);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setGenerating(false);
    }
  }

  // The tutor beside the problems (PT2): a problem's Ask the tutor opens it with the problem quoted.
  const tutor = usePracticeTutor({ slug: state?.goal.slug ?? "", conceptId, concept: state?.concept.title ?? null, formulas: ["math", "science"].includes(state?.concept.pack ?? ""), onOpenGoal });
  if (!state) return <section className="page">{error ? <p className="alert error">{error}</p> : <p className="muted thinking">Loading</p>}</section>;
  const { concept } = state;
  const answered = state.items.filter((i) => i.firstScore !== null);
  const score = answered.length ? Math.round((answered.reduce((s, i) => s + (i.firstScore ?? 0), 0) / answered.length) * 100) : null;

  return (
    // Answer on my phone (PH7): these problems, from a phone; one graded there is read again here.
    <PhoneAnswers
      target={state.supported && state.items.length > 0 ? `/api/concepts/${conceptId}/practice` : null}
      onGraded={() => void api.getPractice(conceptId).then(setState).catch(() => {})}
    >
    {(phoneButton) => (
    <section className={`page workspace ${tutor.open ? "with-tutor" : ""}`}>
      {tutor.node}
      <div className="page-head">
        <div className="head-row">
          <button type="button" className="btn ghost small" onClick={onBack}>← {state.goal.statement}</button>
          {score !== null && <span className="badge soft">{answered.length} answered · {score}% first-try</span>}
        </div>
        <h1>{concept.title}</h1>
        <p className="lede"><InlineText text={concept.masteryCriteria} /></p>
        {state.trend && state.trend.length >= 2 && (
          <div className="trend" aria-label="Recent scores, oldest first">
            <span className="hint">Recent scores</span>
            <span className="trend-bars" aria-hidden="true">
              {state.trend.map((t, i) => <span key={i} style={{ height: `${Math.max(8, t.score * 100)}%` }} title={`${Math.round(t.score * 100)}%`} />)}
            </span>
            <span className="hint">{state.trend.map((t) => `${Math.round(t.score * 100)}%`).slice(-4).join(" → ")}</span>
          </div>
        )}
        {phoneButton && <div className="step-tools">{phoneButton}</div>}
      </div>

      {!state.supported ? (
        <div className="panel"><p className="muted">Practice for this kind of concept is coming soon. Math, science, programming, history, writing, visual-art and skill concepts have it now.</p></div>
      ) : (
        <>
          {concept.pack === "visual-art" && <ArtUploads slug={state.goal.slug} />}
          {state.items.map((item, i) => (
            <ItemCard key={item.id} item={item} n={i + 1} onUpdate={(u) => setState((s) => (s ? { ...s, items: s.items.map((x) => (x.id === u.id ? u : x)) } : s))} onAsk={tutor.askAbout} band={state.band ?? null} />
          ))}

          <div className="panel next">
            {generating ? (
              <div aria-live="polite">
                <h2>Making problems</h2>
                <p className="muted thinking">{progressText(progress)}</p>
                <p className="hint">Every answer is checked before you see it.</p>
              </div>
            ) : (
              <div>
                <h2>{state.items.length ? "More practice" : "Start practicing"}</h2>
                <p className="muted">Five new problems. Every answer is checked before you see it, and your first try on each counts toward mastery.</p>
                <div className="pills" role="radiogroup" aria-label="Difficulty" style={{ marginTop: 10 }}>
                  {[1, 2, 3].map((d) => (
                    <label key={d} className={`pill ${difficulty === d ? "selected" : ""}`}>
                      <input type="radio" name="difficulty" checked={difficulty === d} onChange={() => setDifficulty(d)} />
                      {["Routine", "Standard", "Challenging"][d - 1]}
                    </label>
                  ))}
                </div>
              </div>
            )}
            {generating ? (
              <button type="button" className="btn ghost" onClick={() => abortRef.current?.abort()}>Cancel</button>
            ) : (
              <div className="cta">
                <button type="button" className="btn" onClick={() => void generate()}>{state.items.length ? "5 more problems" : "Make 5 problems"}</button>
                <EstimateNote estimate={state.estimate} />
              </div>
            )}
          </div>
          {error && <p className="alert error" role="alert">{error}</p>}
        </>
      )}
    </section>
    )}
    </PhoneAnswers>
  );
}
