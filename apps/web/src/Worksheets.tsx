import { useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import type { Estimate, PaperMark, Worksheet, WorksheetProgress, WorksheetSummary } from "./api.ts";
import { ConfirmButton } from "./Confirm.tsx";
import { ActionCost } from "./CostEstimate.tsx";
import { Modal } from "./Modal.tsx";
import { ItemCard } from "./Practice.tsx";
import { PhoneAnswers } from "./PhoneLink.tsx";
import { usePracticeTutor } from "./PracticeTutor.tsx";

/** How many problems a worksheet can have, and over how many concepts (the gateway's limits). */
const COUNTS = [5, 10, 15, 20];
const CONCEPTS_MAX = 6;

const result = (w: { problems: number; answered: number; right: number }) =>
  w.answered === 0 ? `${w.problems} problem${w.problems === 1 ? "" : "s"} · not started` : w.answered < w.problems ? `${w.answered} of ${w.problems} answered · ${w.right} right` : `${w.right} of ${w.problems} right`;

/** What deleting a worksheet keeps: said beside every Delete. */
const KEPT = "Its problems stay with their concepts as practice, and what was answered still counts.";

/**
 * A worksheet in a list (the goal's page, the Worksheet button): its title opens it; how far it is done; and
 * Delete, asked first (WS7).
 */
function WorksheetRow({ w, disabled = false, onOpen, onDeleted }: { w: WorksheetSummary; disabled?: boolean; onOpen: (id: string) => void; onDeleted: (id: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <li>
      <button type="button" className="link" disabled={disabled} onClick={() => onOpen(w.id)}>{w.title}</button>
      <span className="hint">{result(w)} · {w.code}</span>
      <ConfirmButton
        className="btn ghost small worksheet-delete"
        disabled={disabled}
        label={`Delete worksheet ${w.title}`}
        ask={`Delete “${w.title}” and its saved PDFs? ${KEPT}`}
        yes="Delete worksheet"
        onConfirm={() =>
          void api.deleteWorksheet(w.id).then(
            () => onDeleted(w.id),
            (e: Error) => setError(e.message),
          )
        }
      >
        Delete
      </ConfirmButton>
      {error && <span className="error-text">{error}</span>}
    </li>
  );
}

function progressText(p: WorksheetProgress | null): string {
  if (!p) return "Starting…";
  const about = p.concept ? ` for “${p.concept}”` : "";
  if (p.stage === "concept") return `Writing problems${about} (${p.done + 1} of ${p.total})…`;
  if (p.stage === "generating") return p.round === 1 ? `Writing problems${about}…` : `Writing a few more${about}…`;
  if (p.stage === "verifying") return `Checking each answer${about} (${p.checked} of ${p.total})…`;
  return "Dropped a problem that failed its check…";
}

/**
 * Making a worksheet (D103), in a dialog opened from the strip at the right of a goal's page or of a
 * lesson: choose the concepts and how many problems; they are written and proved like practice
 * problems, then kept together as a set. With one concept to choose from (a lesson's), it is the one.
 */
export function WorksheetMaker({
  slug,
  concepts,
  stay = false,
  preset,
  onOpen,
  onClose,
  onDeleted,
}: {
  slug: string;
  /** Concepts that can be on a worksheet (they have practice of their own). */
  concepts: { id: string; title: string }[];
  /** Made from a lesson: say it is ready and let the learner choose to open it, instead of leaving the lesson at once. */
  stay?: boolean;
  /** What the tutor offered (WS5): the form starts from it. */
  preset?: { count: number; title: string } | null;
  onOpen: (id: string) => void;
  onClose: () => void;
  /** A worksheet was deleted here (WS7): lists elsewhere read theirs again. */
  onDeleted?: () => void;
}) {
  const only = concepts.length === 1 ? concepts[0]! : null;
  const [picked, setPicked] = useState<string[]>(only ? [only.id] : []);
  const [count, setCount] = useState(preset?.count ?? 10);
  const [title, setTitle] = useState(preset?.title ?? "");
  // How the problems are worded (WS8): names, places, what the learners know. Only the wording; the maths is the same.
  const [wording, setWording] = useState("");
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<WorksheetProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<Worksheet | null>(null);
  const abort = useRef<AbortController | null>(null);
  // The goal's worksheets (WS6): opened from the same button that makes one. Not when the tutor offered one: then
  // the form is what was asked for.
  const listed = !preset;
  const [sheets, setSheets] = useState<WorksheetSummary[] | null>(null);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (!listed) return;
    let live = true;
    api
      .listWorksheets(slug)
      .then((l) => live && setSheets(l))
      .catch(() => live && setSheets([]));
    return () => {
      live = false;
    };
  }, [slug, listed]);

  // What it would take, on the button: it depends on how many concepts are written for, and how many problems.
  useEffect(() => {
    if (picked.length === 0) return setEstimate(null);
    let stale = false;
    api.worksheetEstimate(slug, picked.length, Math.max(count, picked.length)).then((e) => !stale && setEstimate(e)).catch(() => {});
    return () => {
      stale = true;
    };
  }, [slug, picked.length, count]);

  async function make() {
    const ctrl = new AbortController();
    abort.current = ctrl;
    setBusy(true);
    setError(null);
    setProgress(null);
    try {
      await api.makeWorksheet(
        slug,
        { conceptIds: picked, count: problems, title: title.trim() || null, wording: wording.trim() || null },
        (e) => {
          if (e.type === "progress") setProgress(e.progress);
          else if (e.type === "done") stay ? setMade(e.worksheet) : onOpen(e.worksheet.id);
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

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < CONCEPTS_MAX ? [...p, id] : p));
  // Each concept chosen gets at least one problem.
  const problems = Math.max(count, COUNTS.find((n) => n >= picked.length) ?? count);
  if (made)
    return (
      <Modal title="Your worksheet is ready" onClose={onClose}>
        <p>“{made.title}”: {made.items.length} problem{made.items.length === 1 ? "" : "s"}. It is kept on the goal's page. Opening it leaves this lesson, which you can come back to from the goal's page; finish what you were answering first.</p>
        <div className="actions">
          <button type="button" className="btn ghost" onClick={onClose}>Back to the lesson</button>
          <button type="button" className="btn" onClick={() => onOpen(made.id)}>Open worksheet</button>
        </div>
      </Modal>
    );
  return (
    <Modal title={listed ? "Worksheets" : "Make a worksheet"} onClose={onClose} busy={busy}>
      <div className="worksheet-maker">
        {listed && sheets && sheets.length > 0 && (
          <section className="worksheet-existing" aria-label="Your worksheets">
            <h3>Your worksheets</h3>
            {stay && <p className="hint">Opening one leaves this lesson; you can come back to it from the goal's page.</p>}
            <ul className="worksheet-list" role="list">
              {sheets.map((w) => (
                <WorksheetRow key={w.id} w={w} disabled={busy} onOpen={onOpen} onDeleted={(id) => {
                    setSheets((l) => l?.filter((x) => x.id !== id) ?? l);
                    onDeleted?.();
                  }} />
              ))}
            </ul>
          </section>
        )}
        {listed && sheets && sheets.length > 0 && <h3 className="worksheet-new">Make a new one</h3>}
        <p className="muted">A set of problems to do in one sitting, on screen or on paper, checked like practice.</p>
        {only ? (
          <p>Problems on “{only.title}”.</p>
        ) : (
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
        )}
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
        <label className="field">
          <span>Wording <em>optional</em></span>
          <textarea
            value={wording}
            maxLength={500}
            rows={2}
            disabled={busy}
            placeholder="e.g. Use the names Ana, Kofi and Mei; set the problems at a market in Accra"
            onChange={(e) => setWording(e.target.value)}
          />
        </label>
        <p className="hint worksheet-wording-hint">Names, places or what your learners know, to tell the problems with. What each problem asks and how it is checked stay the same. It is sent to your model with the request.</p>
        {picked.length === 0 && <p className="hint">Choose at least one concept.</p>}
        {busy && <p className="hint" role="status">{progressText(progress)}</p>}
        {error && <p className="alert error">{error}</p>}
        <div className="actions">
          {busy ? (
            <button type="button" className="btn ghost" onClick={() => abort.current?.abort()}>Cancel</button>
          ) : (
            <button type="button" className="btn ghost" onClick={onClose}>Close</button>
          )}
          {!busy && <ActionCost estimate={estimate} />}
          <button type="button" className="btn" disabled={busy || picked.length === 0} onClick={() => void make()}>{busy ? "Making it…" : "Make worksheet"}</button>
        </div>
      </div>
    </Modal>
  );
}

/** A goal's worksheets (D103), on its page: each with how far it is done. Made from the strip at the right. */
export function WorksheetsPanel({ slug, onOpen }: { slug: string; onOpen: (id: string) => void }) {
  const [list, setList] = useState<WorksheetSummary[] | null>(null);
  useEffect(() => {
    api.listWorksheets(slug).then(setList).catch(() => setList([]));
  }, [slug]);
  if (!list || list.length === 0) return null;
  return (
    <div className="panel worksheets">
      <div>
        <h2>Worksheets</h2>
        <p className="muted">Sets of problems to do in one sitting, checked like practice.</p>
      </div>
      <ul className="worksheet-list" role="list">
        {list.map((w) => (
          <WorksheetRow key={w.id} w={w} onOpen={onOpen} onDeleted={(id) => setList((l) => l?.filter((x) => x.id !== id) ?? l)} />
        ))}
      </ul>
    </div>
  );
}

/** One worksheet: its problems in order, answered and checked as on the practice page, and how it went. */
export function WorksheetPage({ id, onBack, onOpenGoal }: { id: string; onBack: () => void; onOpenGoal: (slug: string) => void }) {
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

  // The tutor beside the problems (PT2): a problem's Ask the tutor opens it with the problem quoted.
  const tutor = usePracticeTutor({ slug: sheet?.goal.slug ?? "", formulas: (sheet?.items ?? []).some((i) => ["math", "science"].includes(i.pack ?? "")), onOpenGoal });
  if (!sheet) return <section className="page">{error ? <p className="alert error">{error}</p> : <p className="muted thinking">Loading</p>}</section>;
  // By first answers, which are the ones that count (a solution looked at first counts as not right).
  const first = sheet.items.map((i) => i.attempts[0]);
  const answered = first.filter(Boolean).length;
  const right = first.filter((a) => a?.kind === "answer" && a.correct).length;
  const done = sheet.items.length > 0 && answered === sheet.items.length;
  const open = sheet.items.map((item, i) => ({ item, n: i + 1 })).filter(({ item }) => item.attempts.length === 0);
  const marked = paper ? open.filter(({ item }) => paper[item.id]).length : 0;
  return (
    // Answer on my phone (PH7): this worksheet's problems, from a phone; one graded there is read again here.
    <PhoneAnswers target={sheet.items.length > 0 ? `/api/worksheets/${sheet.id}` : null} onGraded={() => void api.getWorksheet(id).then(setSheet).catch(() => {})}>
    {(phoneButton) => (
    <section className={`page worksheet workspace ${tutor.open ? "with-tutor" : ""}`} {...(sheet.band ? { "data-band": sheet.band } : {})}>
      {tutor.node}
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
          {phoneButton}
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
        <ItemCard key={item.id} item={item} n={i + 1} onUpdate={(next) => setSheet((s) => (s ? { ...s, items: s.items.map((x) => (x.id === next.id ? { ...x, ...next } : x)) } : s))} onAsk={tutor.askAbout} band={sheet.band ?? null} />
      ))}

      {done && (
        <p className={`fit ${right === sheet.items.length ? "ok" : right * 2 >= sheet.items.length ? "warn" : "error"}`} role="status">
          <strong>{right} of {sheet.items.length} right on the first try.</strong> Each answer has counted toward its concept, as practice does.
        </p>
      )}

      <div className="actions">
        <ConfirmButton className="btn ghost small" ask="Delete this worksheet and its saved PDFs?" yes="Delete worksheet" onConfirm={() => void api.deleteWorksheet(sheet.id).then(onBack).catch((e: Error) => setError(e.message))}>
          Delete worksheet
        </ConfirmButton>
        <span className="hint">{KEPT}</span>
      </div>
      {error && <p className="alert error">{error}</p>}
    </section>
    )}
    </PhoneAnswers>
  );
}
