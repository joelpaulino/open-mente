import { useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import type { Estimate, PaperMark, Worksheet, WorksheetProgress, WorksheetSummary } from "./api.ts";
import { ConfirmButton } from "./Confirm.tsx";
import { ActionCost } from "./CostEstimate.tsx";
import { ItemCard } from "./Practice.tsx";

/** How many problems a worksheet can have, and over how many concepts (the gateway's limits). */
const COUNTS = [5, 10, 15, 20];
const CONCEPTS_MAX = 6;

const result = (w: { problems: number; answered: number; right: number }) =>
  w.answered === 0 ? `${w.problems} problem${w.problems === 1 ? "" : "s"} · not started` : w.answered < w.problems ? `${w.answered} of ${w.problems} answered · ${w.right} right` : `${w.right} of ${w.problems} right`;

function progressText(p: WorksheetProgress | null): string {
  if (!p) return "Starting…";
  const about = p.concept ? ` for “${p.concept}”` : "";
  if (p.stage === "concept") return `Writing problems${about} (${p.done + 1} of ${p.total})…`;
  if (p.stage === "generating") return p.round === 1 ? `Writing problems${about}…` : `Writing a few more${about}…`;
  if (p.stage === "verifying") return `Checking each answer${about} (${p.checked} of ${p.total})…`;
  return "Dropped a problem that failed its check…";
}

/**
 * A goal's worksheets, and making one (D103): choose the concepts and how many problems; they are
 * written and proved like practice problems, then kept together as a set to do on screen.
 */
export function WorksheetsPanel({ slug, concepts, onOpen }: { slug: string; /** Concepts that can be on a worksheet (they have practice of their own). */ concepts: { id: string; title: string }[]; onOpen: (id: string) => void }) {
  const [list, setList] = useState<WorksheetSummary[] | null>(null);
  const [making, setMaking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [count, setCount] = useState(10);
  const [title, setTitle] = useState("");
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<WorksheetProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    api.listWorksheets(slug).then(setList).catch(() => setList([]));
    return () => abort.current?.abort();
  }, [slug]);

  // What it would take, on the button: it depends on how many concepts are written for, and how many problems.
  useEffect(() => {
    if (!making || picked.length === 0) return setEstimate(null);
    let stale = false;
    api.worksheetEstimate(slug, picked.length, Math.max(count, picked.length)).then((e) => !stale && setEstimate(e)).catch(() => {});
    return () => {
      stale = true;
    };
  }, [slug, making, picked.length, count]);

  async function make() {
    const ctrl = new AbortController();
    abort.current = ctrl;
    setBusy(true);
    setError(null);
    setProgress(null);
    try {
      await api.makeWorksheet(
        slug,
        { conceptIds: picked, count: problems, title: title.trim() || null },
        (e) => {
          if (e.type === "progress") setProgress(e.progress);
          else if (e.type === "done") onOpen(e.worksheet.id);
          else setError(e.message);
        },
        ctrl.signal,
      );
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (concepts.length === 0) return null;
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < CONCEPTS_MAX ? [...p, id] : p));
  // Each concept chosen gets at least one problem.
  const problems = Math.max(count, COUNTS.find((n) => n >= picked.length) ?? count);
  return (
    <div className="panel worksheets">
      <div className="head-row">
        <div>
          <h2>Worksheets</h2>
          <p className="muted">A set of problems to do in one sitting, checked like practice.</p>
        </div>
        {!making && <button type="button" className="btn secondary small" onClick={() => setMaking(true)}>Make a worksheet</button>}
      </div>

      {making && (
        <div className="worksheet-maker">
          <fieldset className="field">
            <legend>What it covers <em>— up to {CONCEPTS_MAX} concepts</em></legend>
            <div className="worksheet-concepts">
              {concepts.map((c) => (
                <label key={c.id} className="check">
                  <input type="checkbox" checked={picked.includes(c.id)} disabled={busy || (!picked.includes(c.id) && picked.length >= CONCEPTS_MAX)} onChange={() => toggle(c.id)} />
                  <span>{c.title}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid-2">
            <label className="field">
              <span>Problems</span>
              <select value={problems} disabled={busy} onChange={(e) => setCount(Number(e.target.value))}>
                {COUNTS.map((n) => <option key={n} value={n} disabled={n < picked.length}>{n}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Title <em>optional</em></span>
              <input value={title} maxLength={120} disabled={busy} placeholder="e.g. Friday review" onChange={(e) => setTitle(e.target.value)} />
            </label>
          </div>
          <div className="actions">
            <button type="button" className="btn" disabled={busy || picked.length === 0} onClick={() => void make()}>{busy ? "Making it…" : "Make worksheet"}</button>
            {!busy && <ActionCost estimate={estimate} />}
            {busy ? (
              <button type="button" className="btn ghost small" onClick={() => abort.current?.abort()}>Cancel</button>
            ) : (
              <button type="button" className="btn ghost small" onClick={() => setMaking(false)}>Close</button>
            )}
            {busy && <span className="hint" role="status">{progressText(progress)}</span>}
          </div>
          {picked.length === 0 && <p className="hint">Choose at least one concept.</p>}
          {error && <p className="alert error">{error}</p>}
        </div>
      )}

      {list && list.length > 0 && (
        <ul className="worksheet-list" role="list">
          {list.map((w) => (
            <li key={w.id}>
              <button type="button" className="link" onClick={() => onOpen(w.id)}>{w.title}</button>
              <span className="hint">{result(w)} · {w.code}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One worksheet: its problems in order, answered and checked as on the practice page, and how it went. */
export function WorksheetPage({ id, onBack }: { id: string; onBack: () => void }) {
  const [sheet, setSheet] = useState<Worksheet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pdf, setPdf] = useState<{ busy: boolean; saved?: Awaited<ReturnType<typeof api.saveWorksheetPdf>> }>({ busy: false });
  // Results from paper (WS3): the marks chosen so far, by problem; null while the form is closed.
  const [paper, setPaper] = useState<Record<string, PaperMark> | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  async function saveMarks() {
    if (!paper) return;
    setSaving(true);
    setError(null);
    try {
      // Only problems still unanswered: one answered on its card since it was marked here keeps that answer.
      const unanswered = new Set((sheet?.items ?? []).filter((i) => i.attempts.length === 0).map((i) => i.id));
      const r = await api.saveWorksheetMarks(id, Object.entries(paper).filter(([itemId]) => unanswered.has(itemId)).map(([itemId, mark]) => ({ itemId, mark })));
      setSheet(r.worksheet);
      setPaper(null);
      setSaved(`${r.recorded} result${r.recorded === 1 ? "" : "s"} saved from paper${r.skipped ? ` (${r.skipped} already answered, left as they were)` : ""}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function downloadPdf() {
    setPdf({ busy: true });
    setError(null);
    try {
      setPdf({ busy: false, saved: await api.saveWorksheetPdf(id) });
    } catch (e) {
      setPdf({ busy: false });
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    api.getWorksheet(id).then(setSheet).catch((e: Error) => setError(e.message));
  }, [id]);

  if (!sheet) return <section className="page">{error ? <p className="alert error">{error}</p> : <p className="muted thinking">Loading</p>}</section>;
  // By first answers, which are the ones that count (a solution looked at first counts as not right).
  const first = sheet.items.map((i) => i.attempts[0]);
  const answered = first.filter(Boolean).length;
  const right = first.filter((a) => a?.kind === "answer" && a.correct).length;
  const done = sheet.items.length > 0 && answered === sheet.items.length;
  const open = sheet.items.map((item, i) => ({ item, n: i + 1 })).filter(({ item }) => item.attempts.length === 0);
  const marked = paper ? open.filter(({ item }) => paper[item.id]).length : 0;
  return (
    <section className="page worksheet" {...(sheet.band ? { "data-band": sheet.band } : {})}>
      <div className="page-head">
        <div className="head-row">
          <button type="button" className="btn ghost small" onClick={onBack}>← {sheet.goal.statement}</button>
          <span className="badge soft" role="status">{result({ problems: sheet.items.length, answered, right })}</span>
        </div>
        <h1>{sheet.title}</h1>
        <p className="lede">
          {sheet.concepts.map((c) => c.title).join(" · ")}
          <span className="hint"> · worksheet {sheet.code}</span>
        </p>
        {/* On paper (WS2): the same problems with room to answer and the answer key on a page of its own. Made by the app; no model is called, so there is no cost to show. */}
        <div className="actions">
          <button type="button" className="btn secondary small" disabled={pdf.busy} onClick={() => void downloadPdf()}>{pdf.busy ? "Making the PDF…" : "Download PDF"}</button>
          {pdf.saved ? (
            <span className="hint" role="status">
              Saved as <code>{pdf.saved.file}</code> in <code>{pdf.saved.folder}</code>{pdf.saved.shown ? ", now open in your file manager" : ""}.
              {pdf.saved.plainMath ? " Its formulas are shown as typed: the sheet couldn't be typeset with them drawn." : ""}
            </span>
          ) : (
            <span className="hint">For paper: the problems with room to answer, and the answer key on its own page.</span>
          )}
        </div>
        {/* Done on paper (WS3): the marks made by hand are entered here. No model is called, so there is no cost to show. */}
        {(open.length > 0 || saved) && (
          <div className="actions">
            {open.length > 0 && !paper && <button type="button" className="btn secondary small" onClick={() => (setSaved(null), setPaper({}))}>Enter results from paper</button>}
            {saved ? <span className="hint" role="status">{saved}</span> : !paper && <span className="hint">Done on paper? Mark each problem right, partly right or not right, with the answer key.</span>}
          </div>
        )}
        {/* Fewer than asked for is said: each problem is proved before it is shown, and some weren't. */}
        {sheet.asked && <p className="hint">{sheet.items.length} of the {sheet.asked} problems asked for: the others didn't pass the checker.</p>}
      </div>

      {paper && open.length > 0 && (
        <form className="panel paper-marks" onSubmit={(e) => (e.preventDefault(), void saveMarks())}>
          <h2>Results from paper</h2>
          <p className="muted">Mark the problems that were done, with the answer key. A mark counts toward the concept like an answer checked here, and is kept as “marked by hand”. Leave a problem unmarked to answer it here later.</p>
          <ul role="list">
            {open.map(({ item, n }) => (
              <li key={item.id}>
                <fieldset disabled={saving}>
                  <legend>Problem {n}</legend>
                  {(["right", "partly", "wrong"] as const).map((m) => (
                    <label key={m} className="check">
                      <input type="radio" name={`mark-${item.id}`} checked={paper[item.id] === m} onChange={() => setPaper((p) => (p ? { ...p, [item.id]: m } : p))} />
                      <span>{m === "right" ? "Right" : m === "partly" ? "Partly right" : "Not right"}</span>
                    </label>
                  ))}
                  {paper[item.id] && <button type="button" className="link" onClick={() => setPaper((p) => (p ? Object.fromEntries(Object.entries(p).filter(([k]) => k !== item.id)) : p))}>Clear</button>}
                </fieldset>
              </li>
            ))}
          </ul>
          <div className="actions">
            <button type="submit" className="btn" disabled={saving || marked === 0}>{saving ? "Saving…" : marked === 0 ? "Save results" : `Save ${marked} result${marked === 1 ? "" : "s"}`}</button>
            <button type="button" className="btn ghost small" disabled={saving} onClick={() => setPaper(null)}>Close</button>
            <span className="hint">A saved mark can't be changed: the first answer is the one that counts.</span>
          </div>
        </form>
      )}

      {sheet.items.map((item, i) => (
        <ItemCard key={item.id} item={item} n={i + 1} onUpdate={(next) => setSheet((s) => (s ? { ...s, items: s.items.map((x) => (x.id === next.id ? { ...x, ...next } : x)) } : s))} />
      ))}

      {done && (
        <p className={`fit ${right === sheet.items.length ? "ok" : right * 2 >= sheet.items.length ? "warn" : "error"}`} role="status">
          <strong>{right} of {sheet.items.length} right on the first try.</strong> Each answer has counted toward its concept, as practice does.
        </p>
      )}

      <div className="actions">
        <ConfirmButton className="btn ghost small" ask="Remove this worksheet?" yes="Remove worksheet" onConfirm={() => void api.deleteWorksheet(sheet.id).then(onBack).catch((e: Error) => setError(e.message))}>
          Remove worksheet
        </ConfirmButton>
        <span className="hint">Its problems stay with their concepts as practice, and what was answered still counts.</span>
      </div>
      {error && <p className="alert error">{error}</p>}
    </section>
  );
}
