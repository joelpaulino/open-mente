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

/** A block's text with the passages already highlighted marked in it. */
function marked(text: string, quotes: string[]): ReactNode {
  const spans: [number, number][] = [];
  for (const q of quotes) {
    const at = q.length >= 3 ? text.indexOf(q) : -1;
    if (at >= 0) spans.push([at, at + q.length]);
  }
  if (!spans.length) return text;
  spans.sort((a, b) => a[0] - b[0]);
  const out: ReactNode[] = [];
  let pos = 0;
  for (const [from, to] of spans) {
    if (from < pos) continue;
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
export function Reader({ sourceId, onBack, onNotebooks }: { sourceId: number; onBack: () => void; onNotebooks: () => void }) {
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
      if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !inside(sel.anchorNode) || !inside(sel.focusNode)) return setPick(null);
      const text = squash(sel.toString());
      const r = sel.getRangeAt(0).getBoundingClientRect();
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
  const quotes = highlights.map((h) => squash(h.quote ?? ""));
  const when = published(snapshot.published);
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
          const text = marked(b.text, quotes);
          if (b.type === "heading") return <h2 key={i}>{text}</h2>;
          if (b.type === "quote") return <blockquote key={i}>{text}</blockquote>;
          if (b.type === "code") return <pre key={i}>{b.text}</pre>;
          if (b.type === "item") return <p key={i} className="reader-item">{text}</p>;
          return <p key={i}>{text}</p>;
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
