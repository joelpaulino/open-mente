import { useEffect, useRef, useState, type ReactNode } from "react";
import * as api from "./api.ts";
import type { NoteSummary, Snapshot } from "./api.ts";

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
/** A date the page gave for itself, if it reads as one. */
const published = (p: string | null) => {
  if (!p) return null;
  const d = new Date(p);
  return Number.isNaN(d.getTime()) ? p : day(d.toISOString());
};
const squash = (t: string) => t.replace(/\s+/g, " ").trim();

/**
 * Where each saved passage is marked: in the first block that contains it, once (a short phrase
 * isn't marked everywhere it occurs). A passage that runs across blocks isn't marked; it is still
 * in the notebook.
 */
function placeMarks(blocks: Snapshot["blocks"], quotes: string[]): Map<number, [number, number][]> {
  const at = new Map<number, [number, number][]>();
  for (const q of quotes) {
    if (q.length < 3) continue;
    for (let i = 0; i < blocks.length; i++) {
      const from = blocks[i]!.text.indexOf(q);
      if (from < 0) continue;
      at.set(i, [...(at.get(i) ?? []), [from, from + q.length]]);
      break;
    }
  }
  return at;
}

/** A block's text with its marked spans; overlapping ones run together. */
function marked(text: string, spans: [number, number][] | undefined): ReactNode {
  if (!spans?.length) return text;
  const merged: [number, number][] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  const out: ReactNode[] = [];
  let pos = 0;
  for (const [from, to] of merged) {
    if (from > pos) out.push(text.slice(pos, from));
    out.push(<mark key={from}>{text.slice(from, to)}</mark>);
    pos = to;
  }
  if (pos < text.length) out.push(text.slice(pos));
  return out;
}

/**
 * The reader (RD1): a resource's saved copy, to read and highlight in. A highlight becomes a quote
 * card in the goal's notebook, linked to this resource; the gateway keeps it only if the passage is
 * really in the copy.
 */
export function Reader({ sourceId, find = null, onBack, onNotebooks }: { sourceId: number; /** A passage to scroll to and point out (a search result). */ find?: string | null; onBack: () => void; onNotebooks: () => void }) {
  const [data, setData] = useState<{ source: { id: number; title: string; url: string | null; goalSlug: string }; snapshot: Snapshot } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notebookId, setNotebookId] = useState<number | null>(null);
  const [highlights, setHighlights] = useState<NoteSummary[]>([]);
  const [pick, setPick] = useState<{ text: string; x: number; y: number } | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const body = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    api
      .getSnapshot(sourceId)
      .then(async (d) => {
        if (!live) return;
        setData(d);
        const book = await api.getGoalNotebook(d.source.goalSlug).catch(() => null);
        if (!live || !book) return;
        setNotebookId(book.notebook.id);
        setHighlights(book.notes.filter((n) => n.quote && n.origin?.kind === "resource" && n.origin.resourceId === sourceId));
      })
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [sourceId]);

  // A selection inside the article offers "Add to notebook" by it.
  useEffect(() => {
    const inside = (n: Node | null | undefined) => !!n && !!body.current?.contains(n);
    const onSelect = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !body.current) return setPick(null);
      // The part of the selection that's in the article (a triple click on the last paragraph ends just outside it).
      const range = sel.getRangeAt(0).cloneRange();
      if (!inside(range.startContainer) && !inside(range.endContainer)) return setPick(null);
      if (!inside(range.startContainer)) range.setStart(body.current, 0);
      if (!inside(range.endContainer)) range.setEnd(body.current, body.current.childNodes.length);
      const text = squash(range.toString());
      const r = range.getBoundingClientRect();
      if (text.length < 3 || (r.width === 0 && r.height === 0) || r.bottom < 0 || r.top > window.innerHeight) return setPick(null);
      setPick({ text: text.slice(0, 4000), x: Math.min(Math.max(8, r.left + r.width / 2 - 70), window.innerWidth - 160), y: Math.max(8, r.top - 40) });
    };
    const hide = () => setPick(null);
    document.addEventListener("selectionchange", onSelect);
    window.addEventListener("scroll", hide, true);
    return () => {
      document.removeEventListener("selectionchange", onSelect);
      window.removeEventListener("scroll", hide, true);
    };
  }, []);
  // Opened from a search result: bring the passage into view and point it out for a moment.
  // The passage starts at a block, or partway into one: look for as much of its first line as possible
  // before settling for less (a short start like "Example" is in many blocks).
  const found = (() => {
    if (!data || !find) return -1;
    const lines = find.split("\n").filter((l) => l.trim());
    for (const probe of [lines[0]?.slice(0, 200), lines[0]?.slice(0, 60), lines[1]?.slice(0, 200)]) {
      if (!probe || probe.length < 12) continue;
      const at = data.snapshot.blocks.findIndex((b) => b.text.includes(probe));
      if (at >= 0) return at;
    }
    return lines[0] ? data.snapshot.blocks.findIndex((b) => b.text.includes(lines[0]!)) : -1;
  })();
  useEffect(() => {
    if (found < 0) return;
    const el = body.current?.children[found];
    el?.scrollIntoView({ block: "center" });
  }, [found]);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), 6000);
    return () => clearTimeout(t);
  }, [said]);

  async function highlight(text: string) {
    if (!notebookId || !data) return;
    try {
      const { doc: _doc, ...note } = await api.addNote(notebookId, { quote: text, origin: { kind: "resource", label: data.source.title.slice(0, 200), resourceId: data.source.id } });
      setHighlights((h) => [...h, note]);
      setSaid({ ok: true, text: "Added to your notebook" });
    } catch (e) {
      setSaid({ ok: false, text: (e as Error).message });
    }
  }
  async function refresh() {
    if (!data) return;
    // Text the learner pasted (often because the page couldn't be downloaded) isn't replaced without asking.
    if (data.snapshot.via === "paste" && !window.confirm("Replace the text you pasted with a copy downloaded from the link?")) return;
    setBusy(true);
    setError(null);
    try {
      await api.refreshSnapshot(data.source.id);
      setData(await api.getSnapshot(data.source.id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!data) {
    return (
      <section className="page reader">
        <div className="page-head"><button type="button" className="btn ghost small" onClick={onBack}>← Back</button></div>
        {error ? <p className="error-text" role="alert">{error}</p> : <p className="muted thinking">Opening your saved copy…</p>}
      </section>
    );
  }
  const { source, snapshot } = data;
  const marks = placeMarks(snapshot.blocks, highlights.map((h) => squash(h.quote ?? "")));
  const when = published(snapshot.published);
  const at = (i: number) => (i === found ? "reader-found" : undefined);
  return (
    <section className="page reader">
      <div className="page-head">
        <div className="head-row">
          <button type="button" className="btn ghost small" onClick={onBack}>← Back</button>
          <span className="row-end">
            {highlights.length > 0 && <button type="button" className="btn ghost small" onClick={onNotebooks}>{highlights.length === 1 ? "1 highlight" : `${highlights.length} highlights`} in your notebook</button>}
            {source.url && <a className="btn ghost small" href={source.url} target="_blank" rel="noreferrer noopener">Open the original</a>}
          </span>
        </div>
        <h1>{snapshot.title}</h1>
        <p className="muted">{[snapshot.byline, snapshot.site, when].filter(Boolean).join(" · ")}</p>
        <p className="hint reader-copy">
          {snapshot.via === "link" ? "A copy saved" : "Text you pasted"} on {day(snapshot.retrievedAt)} · {snapshot.words.toLocaleString()} words. Highlights and quotes use this copy, even if the page changes.{" "}
          {source.url && (
            <button type="button" className="link" disabled={busy} onClick={() => void refresh()}>{busy ? "Saving a new copy…" : "Save a new copy"}</button>
          )}
        </p>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="panel reader-body" ref={body}>
        {snapshot.blocks.map((b, i) => {
          const text = marked(b.text, marks.get(i));
          if (b.type === "heading") return <h2 key={i} className={at(i)}>{text}</h2>;
          if (b.type === "quote") return <blockquote key={i} className={at(i)}>{text}</blockquote>;
          if (b.type === "code") return <pre key={i} className={at(i)}>{text}</pre>;
          if (b.type === "item") return <p key={i} className={`reader-item ${at(i) ?? ""}`}>{text}</p>;
          return <p key={i} className={at(i)}>{text}</p>;
        })}
      </div>
      {pick && notebookId && (
        <div className="ask-selection" style={{ left: pick.x, top: pick.y }} onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              void highlight(pick.text);
              setPick(null);
              window.getSelection()?.removeAllRanges();
            }}
          >
            Add to notebook
          </button>
        </div>
      )}
      {said && (
        <div className="toast note-added" role="status">
          {said.ok ? <span className="toast-text"><strong>{said.text}</strong></span> : <span className="error-text">{said.text}</span>}
          {said.ok && <button type="button" className="btn ghost small" onClick={onNotebooks}>Open</button>}
        </div>
      )}
    </section>
  );
}
