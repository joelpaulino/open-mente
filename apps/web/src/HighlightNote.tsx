import { FormulaText } from "./MathText.tsx";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import type { Note, Notebook, NoteOrigin } from "./api.ts";

const NoteEditor = lazy(() => import("./NoteEditor.tsx"));

/** Whether a note's document has anything in it: words, a formula or a picture. */
const written = (doc: Record<string, unknown> | null) => !!doc && /"type":"(text|math|image)"/.test(JSON.stringify(doc));

/**
 * A note on a highlight (NB5, D64): a small editor by the selected passage, with the passage as a
 * quote card and a box below it for your own words, with a title if you like. Save keeps both in the notebook
 * you pick; with nothing written, the passage alone. ⌘↵ saves, Esc cancels.
 */
export function HighlightNote({
  quote,
  at,
  notebookId,
  origin,
  onSaved,
  onCancel,
}: {
  quote: string;
  /** Where the selection is on screen: the editor opens just below it, or above it when there's no room below. */
  at: { x: number; top: number; bottom: number };
  /** The notebook of what is being read: where the note goes unless another is picked. */
  notebookId: number;
  origin: NoteOrigin;
  onSaved: (note: Note) => void;
  onCancel: () => void;
}) {
  const [books, setBooks] = useState<Notebook[]>([]);
  const [book, setBook] = useState(notebookId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const doc = useRef<Record<string, unknown> | null>(null);
  useEffect(() => {
    let live = true;
    api.listNotebooks().then((b) => live && setBooks(b)).catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  async function save() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.addNote(book, { quote, origin, ...(title.trim() ? { title: title.trim() } : {}), ...(written(doc.current) ? { doc: doc.current! } : {}) }));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  const WIDTH = 400;
  const HEIGHT = 370;
  // Below the selection; above it when there's no room below and there is above.
  const top = at.bottom + 8 + HEIGHT <= window.innerHeight || at.top - HEIGHT - 8 < 8 ? Math.max(8, Math.min(at.bottom + 8, window.innerHeight - HEIGHT - 8)) : at.top - HEIGHT - 8;
  return (
    <div
      className="highlight-note panel"
      role="dialog"
      aria-label="Add a note on this passage"
      // It grows as you write: never past the bottom of the window, where Save would be out of reach.
      style={{ left: Math.max(8, Math.min(at.x - WIDTH / 2, window.innerWidth - WIDTH - 8)), top, width: Math.min(WIDTH, window.innerWidth - 16), maxHeight: window.innerHeight - top - 8 }}
      // ⌘↵ saves before the editor sees it (it would add a line break first).
      onKeyDownCapture={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          e.stopPropagation();
          void save();
        }
      }}
      // Esc cancels, unless something inside used it (leaving a formula, closing the @ menu).
      onKeyDown={(e) => e.key === "Escape" && !e.defaultPrevented && onCancel()}
    >
      <input className="note-title note-title-inline" value={title} maxLength={200} placeholder="Title (optional)" aria-label="Title" onChange={(e) => setTitle(e.target.value)} />
      <figure className="quote-card">
        <blockquote><FormulaText text={quote} /></blockquote>
      </figure>
      <Suspense fallback={<p className="muted thinking">Opening the editor…</p>}>
        <NoteEditor doc={{ type: "doc", content: [{ type: "paragraph" }] }} links={[]} autoFocus onChange={(d) => (doc.current = d)} />
      </Suspense>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="highlight-note-foot">
        {books.length > 1 ? (
          <select aria-label="Notebook" value={book} onChange={(e) => setBook(Number(e.target.value))}>
            {books.map((b) => (
              <option key={b.id} value={b.id}>{b.kind === "general" ? "General notes" : b.title}</option>
            ))}
          </select>
        ) : (
          <span />
        )}
        <span className="row-end">
          <button type="button" className="btn ghost small" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn small" disabled={busy} title="⌘↵" onClick={() => void save()}>{busy ? "Saving…" : "Save"}</button>
        </span>
      </div>
    </div>
  );
}
