import { lazy, Suspense, useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import type { Note, Notebook, NoteHit, NoteInput } from "./api.ts";
import type { NoteLink } from "./NoteEditor.tsx";

// The editor is large: loaded when a note is first opened.
const NoteEditor = lazy(() => import("./NoteEditor.tsx"));

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
/** A note in a list: its title, else how it starts, else what it quotes. */
const nameOf = (n: Pick<Note, "title" | "text" | "quote">) => n.title.trim() || n.text.split("\n")[0]?.slice(0, 80) || (n.quote ? `“${n.quote.slice(0, 70)}${n.quote.length > 70 ? "…" : ""}”` : "Empty note");

/** What a notebook's notes can link to with `@`: its goal's concepts and resources. */
function useLinks(goalSlug: string | null): NoteLink[] {
  const [links, setLinks] = useState<NoteLink[]>([]);
  useEffect(() => {
    setLinks([]);
    if (!goalSlug) return;
    let live = true;
    void Promise.all([api.getGoal(goalSlug).catch(() => null), api.getLibrary(goalSlug).catch(() => null)]).then(([g, lib]) => {
      if (!live) return;
      setLinks([
        ...(g?.concepts ?? []).map((c) => ({ id: `concept:${c.id}`, label: c.title, kind: "concept" as const })),
        ...(lib?.sources ?? []).map((s) => ({ id: `resource:${s.id}`, label: s.title, kind: "resource" as const })),
      ]);
    });
    return () => {
      live = false;
    };
  }, [goalSlug]);
  return links;
}

/** A switch with its label; `hint` says what it does. */
function Switch({ on, onChange, label, hint }: { on: boolean; onChange: (on: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="note-switch" title={hint}>
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

/**
 * One notebook: its notes and the note being written (NB1). Used as the Notebooks page's main
 * column and as the panel beside a session. Edits save by themselves a moment after typing stops.
 */
export function NotebookPane({ notebookId, openNoteId = null, compact = false, movable = [], onChanged }: { notebookId: number; openNoteId?: number | null; compact?: boolean; movable?: Notebook[]; onChanged?: () => void }) {
  const [book, setBook] = useState<Notebook | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [openId, setOpenId] = useState<number | null>(openNoteId);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<"idle" | "saving" | "saved">("idle");
  const [fresh, setFresh] = useState<number | null>(null);
  const links = useLinks(book?.goalSlug ?? null);
  // What's typed but not yet saved, and the timer that will save it.
  const pending = useRef<{ id: number; input: NoteInput } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function flush() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    try {
      const saved = await api.updateNote(p.id, p.input);
      setNotes((list) => list.map((n) => (n.id === saved.id ? { ...saved, doc: n.doc } : n)));
      setSaving(pending.current ? "saving" : "saved");
      setError(null);
    } catch (e) {
      setSaving("idle");
      setError(`This note couldn't be saved: ${(e as Error).message}`);
    }
  }
  function edit(id: number, input: NoteInput) {
    pending.current = { id, input: { ...(pending.current?.id === id ? pending.current.input : {}), ...input } };
    setNotes((list) => list.map((n) => (n.id === id ? { ...n, ...input } : n)));
    setSaving("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 700);
  }

  useEffect(() => {
    let live = true;
    setBook(null);
    setNotes([]);
    setOpenId(openNoteId);
    setSaving("idle");
    api
      .getNotebook(notebookId)
      .then((r) => {
        if (!live) return;
        setBook(r.notebook);
        setNotes(r.notes);
        setError(null);
      })
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
      // Leaving the notebook: what was typed is saved first.
      void flush();
    };
  }, [notebookId, openNoteId]);

  async function open(id: number | null) {
    await flush();
    setFresh(null);
    setOpenId(id);
  }
  async function create() {
    await flush();
    try {
      const note = await api.addNote(notebookId, {});
      setNotes((list) => [note, ...list]);
      setFresh(note.id);
      setOpenId(note.id);
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function remove(note: Note) {
    if (!window.confirm(`Delete "${nameOf(note)}"? This can't be undone.`)) return;
    if (pending.current?.id === note.id) pending.current = null;
    try {
      await api.deleteNote(note.id);
      setNotes((list) => list.filter((n) => n.id !== note.id));
      setOpenId(null);
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function move(note: Note, to: number) {
    await flush();
    try {
      await api.updateNote(note.id, { notebookId: to });
      setNotes((list) => list.filter((n) => n.id !== note.id));
      setOpenId(null);
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const note = notes.find((n) => n.id === openId) ?? null;
  if (!book) return error ? <p className="error-text">{error}</p> : <p className="muted thinking">Opening your notebook…</p>;
  return (
    <div className={`notebook ${compact ? "compact" : ""}`}>
      <div className="notebook-head">
        <div>
          <h2>{book.kind === "general" ? "General notes" : book.title}</h2>
          {book.kind === "kept" && <p className="hint">Notes kept from a goal you deleted.</p>}
        </div>
        <Switch
          on={book.tutorReads}
          label="Your tutor reads this notebook"
          hint="Your tutor uses these notes when it writes lessons and answers you. Grading never sees them."
          onChange={(on) => void api.setNotebookTutorReads(book.id, on).then(setBook).catch((e) => setError((e as Error).message))}
        />
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      {note ? (
        <div className="note-open">
          <div className="note-bar">
            <button type="button" className="btn ghost small" onClick={() => void open(null)}>← All notes</button>
            <span className="muted note-saved" aria-live="polite">{saving === "saving" ? "Saving…" : saving === "saved" ? "Saved" : ""}</span>
          </div>
          <input className="note-title" value={note.title} maxLength={200} placeholder="Title" aria-label="Title" onChange={(e) => edit(note.id, { title: e.target.value })} />
          {note.quote && (
            <figure className="quote-card">
              <blockquote>{note.quote}</blockquote>
              {note.origin && <figcaption className="muted">Highlighted in {note.origin.kind === "session" ? "a session on" : ""} {note.origin.label}</figcaption>}
            </figure>
          )}
          <Suspense fallback={<p className="muted thinking">Opening the editor…</p>}>
            <NoteEditor key={note.id} doc={note.doc} links={links} autoFocus={fresh === note.id} onChange={(doc) => edit(note.id, { doc })} />
          </Suspense>
          <div className="note-foot">
            <Switch on={note.tutorReads} label="Your tutor reads this note" hint="Off: your tutor skips this note." onChange={(on) => edit(note.id, { tutorReads: on })} />
            <span className="row-end">
              {movable.filter((b) => b.id !== book.id).length > 0 && (
                <select aria-label="Move to another notebook" value="" onChange={(e) => e.target.value && void move(note, Number(e.target.value))}>
                  <option value="">Move to…</option>
                  {movable.filter((b) => b.id !== book.id).map((b) => <option key={b.id} value={b.id}>{b.kind === "general" ? "General notes" : b.title}</option>)}
                </select>
              )}
              <button type="button" className="btn danger secondary small" onClick={() => void remove(note)}>Delete note</button>
            </span>
          </div>
        </div>
      ) : (
        <>
          <div className="actions"><button type="button" className="btn" onClick={() => void create()}>New note</button></div>
          {notes.length === 0 ? (
            <p className="muted">No notes yet. Write one, or highlight something in a session and choose <strong>Add to notebook</strong>.</p>
          ) : (
            <ul className="note-list">
              {notes.map((n) => (
                <li key={n.id}>
                  <button type="button" onClick={() => void open(n.id)}>
                    <span className="note-name">{nameOf(n)}</span>
                    <span className="muted">
                      {n.quote ? "Highlight · " : ""}
                      {day(n.updatedAt)}
                      {!n.tutorReads ? " · not read by your tutor" : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/** The Notebooks page: every notebook, search across them, and the one that's open. */
export function Notebooks({ startSlug = null }: { startSlug?: string | null }) {
  const [books, setBooks] = useState<Notebook[] | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [noteId, setNoteId] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<NoteHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = () =>
    api
      .listNotebooks()
      .then((list) => {
        setBooks(list);
        setOpenId((cur) => cur ?? (list.find((b) => b.goalSlug && b.goalSlug === startSlug) ?? list[0])?.id ?? null);
      })
      .catch((e) => setError((e as Error).message));
  useEffect(() => {
    void reload();
  }, []);

  // Search as you type, a moment after you stop.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return setHits(null);
    let live = true;
    const t = setTimeout(() => void api.searchNotes(q).then((h) => live && setHits(h)).catch(() => live && setHits([])), 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  return (
    <section className="page notebooks">
      <div className="page-head">
        <h1>Notebooks</h1>
        <p className="muted">Your notes, kept in the app: one notebook for each goal and a general one. Your tutor reads them to teach you better; grading never sees them.</p>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="notebooks-grid">
        <aside className="panel notebooks-side">
          <input type="search" value={query} placeholder="Search all notes" aria-label="Search all notes" onChange={(e) => setQuery(e.target.value)} />
          {hits ? (
            hits.length === 0 ? (
              <p className="muted">No note has all of those words.</p>
            ) : (
              <ul className="note-list">
                {hits.map((h) => (
                  <li key={h.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenId(h.notebookId);
                        setNoteId(h.id);
                      }}
                    >
                      <span className="note-name">{h.title || h.snippet.slice(0, 60)}</span>
                      <span className="muted">{h.snippet}</span>
                      <span className="hint">{h.notebook}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : (
            <ul className="nav notebook-nav">
              {(books ?? []).map((b) => (
                <li key={b.id}>
                  <button
                    type="button"
                    className={b.id === openId ? "active" : ""}
                    onClick={() => {
                      setOpenId(b.id);
                      setNoteId(null);
                    }}
                  >
                    <span className="nav-title">{b.kind === "general" ? "General notes" : b.title}</span>
                    <span className="muted">{b.notes === 1 ? "1 note" : `${b.notes} notes`}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
        <div className="panel notebooks-main">
          {openId ? <NotebookPane notebookId={openId} openNoteId={noteId} movable={books ?? []} onChanged={() => void reload()} /> : <p className="muted thinking">Opening your notebooks…</p>}
        </div>
      </div>
    </section>
  );
}
