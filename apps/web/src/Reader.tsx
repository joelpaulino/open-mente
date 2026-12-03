import { HighlightNote } from "./HighlightNote.tsx";
import { ConfirmButton } from "./Confirm.tsx";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import katex from "katex";
import * as api from "./api.ts";
import { NotebookPane } from "./Notebooks.tsx";
import { selectionText } from "./selection.ts";
import { anchorOf, fingerprint, useNoteMarks, type Anchor } from "./marks.ts";
import { NoteChoices } from "./NoteChoices.tsx";
import type { Note, NoteSummary, Snapshot } from "./api.ts";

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
      const block = blocks[i]!;
      // Beside formulas a plain dollar sign is stored as "\$" and shown (so selected) as "$".
      const stored = block.math ? q.replace(/(^|[^\\$])\$(?=\d)/g, "$1\\$") : q;
      const found = [q, stored].map((t) => ({ t, from: block.text.indexOf(t) })).find((x) => x.from >= 0);
      if (!found) continue;
      at.set(i, [...(at.get(i) ?? []), [found.from, found.from + found.t.length]]);
      break;
    }
  }
  return at;
}

/** Formulas in a block's text: `$$…$$` on their own line, `$…$` inline. "\$" is a dollar sign. */
// An escaped dollar is matched first and left alone, so no lookbehind is needed (older webviews lack it).
const FORMULA = /(\\\$)|(\$\$[^$]+\$\$|\$(?:\\.|[^$\\\n])+\$)/g;

function Formula({ tex, display }: { tex: string; display: boolean }) {
  let html = "";
  try {
    html = katex.renderToString(tex, { throwOnError: false, displayMode: display });
  } catch {
    html = "";
  }
  // What can't be typeset is shown as it was written.
  return html ? <span className={display ? "reader-formula" : undefined} dangerouslySetInnerHTML={{ __html: html }} /> : <code>{tex}</code>;
}

/**
 * A block's text with its marked spans (overlapping ones run together) and, in a block that has
 * formulas, each formula typeset. Spans are positions in the stored text, so a mark can cover text,
 * a formula, or both.
 */
function rendered(block: Snapshot["blocks"][number], spans: [number, number][] | undefined, typeset = true): ReactNode {
  const text = block.text;
  const merged: [number, number][] = [];
  for (const [from, to] of [...(spans ?? [])].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  const math = typeset && !!block.math;
  // The text in pieces: plain runs and formulas, each with where it starts.
  const pieces: { at: number; text: string; formula: boolean }[] = [];
  if (math) {
    let pos = 0;
    for (const m of text.matchAll(FORMULA)) {
      if (m[1]) continue;
      if (m.index > pos) pieces.push({ at: pos, text: text.slice(pos, m.index), formula: false });
      pieces.push({ at: m.index, text: m[0], formula: true });
      pos = m.index + m[0].length;
    }
    if (pos < text.length) pieces.push({ at: pos, text: text.slice(pos), formula: false });
  } else pieces.push({ at: 0, text, formula: false });

  const plain = (t: string) => (math ? t.replaceAll("\\$", "$") : t);
  const out: ReactNode[] = [];
  for (const p of pieces) {
    const end = p.at + p.text.length;
    if (p.formula) {
      const display = p.text.startsWith("$$");
      const node = <Formula key={p.at} tex={p.text.slice(display ? 2 : 1, display ? -2 : -1)} display={display} />;
      out.push(merged.some(([from, to]) => from < end && to > p.at) ? <mark key={`f${p.at}`}>{node}</mark> : node);
      continue;
    }
    let pos = p.at;
    for (const [from, to] of merged) {
      if (to <= pos || from >= end) continue;
      const a = Math.max(from, pos);
      const b = Math.min(to, end);
      if (a > pos) out.push(plain(text.slice(pos, a)));
      out.push(<mark key={`m${a}`}>{plain(text.slice(a, b))}</mark>);
      pos = b;
    }
    if (pos < end) out.push(plain(text.slice(pos, end)));
  }
  return out;
}

/**
 * The reader (RD1): a resource's saved copy, to read and highlight in. A highlight becomes a quote
 * card in the goal's notebook, linked to this resource; the gateway keeps it only if the passage is
 * really in the copy.
 */
export function Reader({
  sourceId,
  find = null,
  goto = null,
  embedded = false,
  marksVersion = 0,
  onNoted,
  onAsk,
  askCost = null,
  onOpenNote,
  onBack,
  onNotebooks,
}: {
  sourceId: number;
  /** A passage to scroll to and point out (a search result). */
  find?: string | null;
  /** Where to bring the text to (`seq` changes with each request): a block of the copy to put at the top, or `find` again. */
  goto?: { block: number | null; seq: number } | null;
  /** Inside a research space: the page around it has the way back and the notebook, so the reader shows neither. */
  embedded?: boolean;
  /** Changes when the notebook changed outside the reader: the marks are read again. */
  marksVersion?: number;
  /** A highlight was added. */
  onNoted?: () => void;
  /** In a space: take the selected passage to the tutor, to ask about it or to have it explained simply. */
  onAsk?: (text: string, explain: boolean) => void;
  /** What a question to the tutor costs, to show on "Explain simply", which asks at once. */
  askCost?: string | null;
  /** Open a note where the page around the reader keeps the notebook. */
  onOpenNote?: (noteId: number) => void;
  onBack: () => void;
  onNotebooks: () => void;
}) {
  const [data, setData] = useState<{ source: { id: number; title: string; url: string | null; goalSlug: string }; snapshot: Snapshot } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notebookId, setNotebookId] = useState<number | null>(null);
  const [highlights, setHighlights] = useState<NoteSummary[]>([]);
  const [pick, setPick] = useState<{ text: string; x: number; y: number; top: number; bottom: number } | null>(null);
  /** A passage being noted: its editor stays open while the page scrolls or the selection goes. */
  const [noting, setNoting] = useState<{ text: string; x: number; top: number; bottom: number; anchor: Anchor | null } | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // The goal's notebook beside the article: write while you read; a highlight shows up in it at once.
  const [notes, setNotes] = useState<{ open: boolean; refresh: number; noteId: number | null; openSeq: number }>({ open: false, refresh: 0, noteId: null, openSeq: 0 });
  const [lastAdded, setLastAdded] = useState<number | null>(null);
  /** The passages highlighted in this copy, from the goal's notebook. */
  const readHighlights = (slug: string) =>
    api
      .getGoalNotebook(slug)
      .then((book) => {
        setNotebookId(book.notebook.id);
        setHighlights(book.notes.filter((n) => n.quote && n.origin?.kind === "resource" && n.origin.resourceId === sourceId));
      })
      .catch(() => {});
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

  // A selection inside the article offers "Add note" by it.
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
      // A formula in the selection is kept as its TeX, as the copy has it.
      const text = squash(selectionText(range));
      const r = range.getBoundingClientRect();
      if (text.length < 3 || (r.width === 0 && r.height === 0) || r.bottom < 0 || r.top > window.innerHeight) return setPick(null);
      // x is the middle of the selection: the buttons are centred on it when shown, however many there are.
      setPick({ text: text.slice(0, 4000), x: r.left + r.width / 2, y: Math.max(8, r.top - 40), top: r.top, bottom: r.bottom });
    };
    // The buttons sit by the selection, so they go when the text moves under them. Something else
    // scrolling (the tutor's panel following a reply) leaves them where they are.
    const hide = (e: Event) => {
      const moved = e.target;
      // The page or a container of the article scrolled, or something inside the article did (a wide formula or code block).
      if (moved === document || (moved instanceof Node && !!body.current && (moved.contains(body.current) || body.current.contains(moved)))) setPick(null);
    };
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
  const loaded = !!data;
  useEffect(() => {
    // Asked for a section instead: that wins over a passage found earlier.
    if (found < 0 || (goto && goto.block !== null)) return;
    const el = body.current?.children[found];
    el?.scrollIntoView({ block: "center" });
  }, [found, goto?.seq]);
  // A section picked in a space's contents: the block it starts at goes to the top.
  useEffect(() => {
    if (!goto || goto.block === null || !loaded) return;
    (body.current?.children[goto.block] ?? body.current)?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [goto?.seq, loaded]);
  useEffect(() => {
    if (marksVersion && data) void readHighlights(data.source.goalSlug);
  }, [marksVersion]);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), 6000);
    return () => clearTimeout(t);
  }, [said]);

  // A marked passage that has your own words on it shows a note marker; pointing at it shows the
  // words, and clicking it opens the note (NB6). The passage's background is the reader's own mark.
  const copyVersion = useMemo(() => (data ? `${data.source.id}:${fingerprint(data.snapshot.blocks.map((b) => b.text).join("\n"))}` : ""), [data]);
  const noteMarks = useNoteMarks(
    body,
    // A passage highlighted in this copy (it has its anchor) is reported when it can't be found any more.
    highlights.map((n) => ({ id: n.id, quote: n.quote, text: n.origin?.by === "tutor" ? "" : n.text, anchor: n.origin?.anchor ?? null, expected: !!n.origin?.anchor })),
    { paint: false, onOpen: (noteId) => (onOpenNote ? onOpenNote(noteId) : setNotes((n) => ({ open: true, refresh: n.refresh + 1, noteId, openSeq: n.openSeq + 1 }))), version: copyVersion },
  );

  /** A note on a passage was saved (NB5): it is marked in the text, and the notebook beside it shows it. */
  function noted({ doc: _doc, ...note }: Note) {
    setNoting(null);
    // In another notebook than this goal's, it isn't one of this copy's marks here.
    if (note.notebookId === notebookId) setHighlights((h) => [...h, note]);
    setLastAdded(note.notebookId === notebookId ? note.id : null);
    setNotes((n) => (n.open ? { ...n, refresh: n.refresh + 1 } : n));
    onNoted?.();
    setSaid({ ok: true, text: "Added to your notebook" });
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
        {!embedded && <div className="page-head"><button type="button" className="btn ghost small" onClick={onBack}>← Back</button></div>}
        {error ? <p className="error-text" role="alert">{error}</p> : <p className="muted thinking">Opening your saved copy…</p>}
      </section>
    );
  }
  const { source, snapshot } = data;
  const marks = placeMarks(snapshot.blocks, highlights.map((h) => squash(h.quote ?? "")));
  const when = published(snapshot.published);
  const at = (i: number) => (i === found && !(goto && goto.block !== null) ? "reader-found" : undefined);
  return (
    <section className={`page reader ${notes.open ? "with-notes" : ""}`}>
      <div className="page-head">
        <div className="head-row">
          {!embedded && <button type="button" className="btn ghost small" onClick={onBack}>← Back</button>}
          <span className="row-end">
            {!embedded && highlights.length > 0 && <button type="button" className="btn ghost small" onClick={onNotebooks}>{highlights.length === 1 ? "1 highlight" : `${highlights.length} highlights`} in your notebook</button>}
            {source.url && <a className="btn ghost small" href={source.url} target="_blank" rel="noreferrer noopener">Open the original</a>}
            {!embedded && notebookId && <button type="button" className="btn secondary small" onClick={() => setNotes((n) => ({ ...n, open: !n.open }))}>Notes</button>}
          </span>
        </div>
        {/* In a space the page around the reader names the document. */}
        {!embedded && <h1>{snapshot.title}</h1>}
        <p className="muted">{[snapshot.byline, embedded ? null : snapshot.site, when].filter(Boolean).join(" · ")}</p>
        <p className="hint reader-copy">
          {snapshot.via === "link" ? "A copy saved" : "Text you pasted"} on {day(snapshot.retrievedAt)} · {snapshot.words.toLocaleString()} words. Highlights and quotes use this copy, even if the page changes.{" "}
          {source.url && (
            // Text the learner pasted (often because the page couldn't be downloaded) isn't replaced without asking.
            <ConfirmButton className="link" disabled={busy} skip={snapshot.via !== "paste"} ask="Replace the text you pasted with a copy downloaded from the link?" yes="Replace it" onConfirm={() => void refresh()}>{busy ? "Saving a new copy…" : "Save a new copy"}</ConfirmButton>
          )}
        </p>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="panel reader-body" ref={body}>
        {snapshot.blocks.map((b, i) => {
          const text = rendered(b, marks.get(i));
          if (b.type === "figure") {
            return (
              <figure key={i} className={at(i)}>
                {b.image !== undefined && <img src={api.snapshotImageUrl(source.id, b.image, snapshot.retrievedAt)} alt={b.text || "Figure"} loading="lazy" />}
                {b.text && <figcaption className="muted">{b.text}</figcaption>}
              </figure>
            );
          }
          if (b.type === "heading") return <h2 key={i} className={at(i)}>{text}</h2>;
          if (b.type === "quote") return <blockquote key={i} className={at(i)}>{text}</blockquote>;
          if (b.type === "code") return <pre key={i} className={at(i)}>{rendered(b, marks.get(i), false)}</pre>;
          if (b.type === "item") return <p key={i} className={`reader-item ${at(i) ?? ""}`}>{text}</p>;
          return <p key={i} className={at(i)}>{text}</p>;
        })}
      </div>
      {/* While a note is being written, a new selection doesn't offer to replace it. */}
      {pick && notebookId && !noting && (
        <div className="ask-selection" style={{ left: Math.max(8, Math.min(pick.x - (onAsk ? 190 : 70), window.innerWidth - (onAsk ? 400 : 160))), top: pick.y }} onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
          {onAsk &&
            ([["Ask the tutor", false], ["Explain simply", true]] as const).map(([label, explain]) => (
              <button
                key={label}
                type="button"
                className={`btn small ${explain ? "secondary" : ""}`}
                onClick={() => {
                  onAsk(pick.text, explain);
                  setPick(null);
                  window.getSelection()?.removeAllRanges();
                }}
              >
                {label}
                {explain && askCost && <span className="ask-cost">{askCost}</span>}
              </button>
            ))}
          <button
            type="button"
            className={`btn small ${onAsk ? "secondary" : ""}`}
            onClick={() => {
              // Where in the copy it is, worked out now (the selection is still there).
              const sel = window.getSelection();
              const anchor = body.current && sel && sel.rangeCount > 0 && body.current.contains(sel.anchorNode) && body.current.contains(sel.focusNode) ? anchorOf(body.current, sel.getRangeAt(0)) : null;
              setNoting({ text: pick.text, x: pick.x, top: pick.top, bottom: pick.bottom, anchor });
              setPick(null);
            }}
          >
            Add note
          </button>
        </div>
      )}
      <NoteChoices at={noteMarks.choices} onOpen={(noteId) => (onOpenNote ? onOpenNote(noteId) : setNotes((n) => ({ open: true, refresh: n.refresh + 1, noteId, openSeq: n.openSeq + 1 })))} onClose={noteMarks.closeChoices} />
      {noteMarks.tip && <div className="note-mark-tip" role="tooltip" style={{ left: Math.max(8, Math.min(noteMarks.tip.x + 12, window.innerWidth - 300)), top: Math.min(noteMarks.tip.y + 18, window.innerHeight - 110) }}>{noteMarks.tip.text}</div>}
      {noting && notebookId && data && (
        <HighlightNote
          key={noting.text}
          quote={noting.text}
          at={noting}
          notebookId={notebookId}
          origin={{ kind: "resource", label: data.source.title.slice(0, 200), resourceId: data.source.id, ...(noting.anchor ? { anchor: noting.anchor } : {}) }}
          onSaved={noted}
          onCancel={() => setNoting(null)}
        />
      )}
      {said && (
        <div className="toast note-added" role="status">
          {said.ok ? <span className="toast-text"><strong>{said.text}</strong></span> : <span className="error-text">{said.text}</span>}
          {said.ok && lastAdded !== null && (
            <button type="button" className="btn ghost small" onClick={() => (onOpenNote ? onOpenNote(lastAdded) : setNotes((n) => ({ open: true, refresh: n.refresh + 1, noteId: lastAdded, openSeq: n.openSeq + 1 })))}>Open</button>
          )}
        </div>
      )}
      {notebookId && notes.open && (
        <aside className="tutor notes-drawer" aria-label="Notes">
          <div className="head-row">
            <strong>Notes</strong>
            <button type="button" className="btn ghost small" onClick={() => setNotes((n) => ({ ...n, open: false }))}>Close</button>
          </div>
          <div className="notes-drawer-body">
            <NotebookPane
              notebookId={notebookId}
              refresh={notes.refresh}
              openNoteId={notes.noteId}
              openSeq={notes.openSeq}
              compact
              onChanged={() => data && void readHighlights(data.source.goalSlug)}
              notFound={new Set(noteMarks.missing)}
              onShow={(note) => {
                // A passage of this copy: brought into view here.
                if (note.origin?.kind === "resource" && note.origin.resourceId === data?.source.id && noteMarks.reveal(note.id)) return;
                return "That passage isn't in this document: open it from the Notebooks page.";
              }}
            />
          </div>
        </aside>
      )}
    </section>
  );
}
