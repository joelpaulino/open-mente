import { FormulaText } from "./MathText.tsx";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import type { Note, Notebook, NoteHit, NoteInput, NoteSummary } from "./api.ts";
import type { NoteLink } from "./NoteEditor.tsx";

// The editor is large: loaded when a note is first opened.
const NoteEditor = lazy(() => import("./NoteEditor.tsx"));

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
/** A note in a list: its title, else how it starts, else what it quotes. */
const nameOf = (n: Pick<Note, "title" | "text" | "quote">) => n.title.trim() || n.text.split("\n")[0]?.slice(0, 80) || (n.quote ? `“${n.quote.replace(/\s+/g, " ").slice(0, 70)}${n.quote.replace(/\s+/g, " ").length > 70 ? "…" : ""}”` : "Empty note");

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
 * `openSeq` changing opens `openNoteId`; `refresh` changing re-reads the list. Neither closes a note
 * that is being written.
 */
export function NotebookPane({
  notebookId,
  openNoteId = null,
  openSeq = 0,
  refresh = 0,
  compact = false,
  footer = false,
  movable = [],
  onChanged,
  onShow,
  notFound,
}: {
  notebookId: number;
  openNoteId?: number | null;
  openSeq?: number;
  refresh?: number;
  compact?: boolean;
  /** In a drawer: whether the tutor reads it, and New note / New question, are in a footer fixed at its bottom. */
  footer?: boolean;
  movable?: Notebook[];
  onChanged?: () => void;
  /** Show the passage a note was highlighted on, in its document or its lesson (NB6). A message back says why it can't be. */
  onShow?: (note: NoteSummary) => string | void | Promise<string | void>;
  /** Notes whose passage isn't in the text shown beside the notebook any more (NB6b). */
  notFound?: ReadonlySet<number>;
}) {
  const [book, setBook] = useState<Notebook | null>(null);
  /** Why a note's passage couldn't be shown. */
  const [showSaid, setShowSaid] = useState<{ noteId: number; text: string } | null>(null);
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  // The open note, with its document as the editor started from it (the editor holds what's typed since).
  const [note, setNote] = useState<Note | null>(null);
  // Deleting the open note: asked in a bar of its own, in place of the note's actions.
  const [deleting, setDeleting] = useState(false);
  useEffect(() => setDeleting(false), [note?.id]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [fresh, setFresh] = useState<number | null>(null);
  const links = useLinks(book?.goalSlug ?? null);
  // What's typed but not yet saved, by note, and the timer that will save it.
  const pending = useRef(new Map<number, NoteInput>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  /** Save everything that's waiting. What fails stays waiting (under anything typed since) and is tried again. */
  async function flush(): Promise<boolean> {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const batch = [...pending.current];
    pending.current = new Map();
    let ok = true;
    for (const [id, input] of batch) {
      try {
        const saved = await api.updateNote(id, input);
        // Only what the gateway works out comes back: what's on screen is newer than what was sent.
        if (live.current) setNotes((list) => list.map((n) => (n.id === id ? { ...n, text: saved.text, updatedAt: saved.updatedAt } : n)));
      } catch (e) {
        ok = false;
        pending.current.set(id, { ...input, ...pending.current.get(id) });
        if (live.current) setError(`This note couldn't be saved: ${(e as Error).message} It will be tried again when you type or leave the note.`);
      }
    }
    if (live.current) {
      if (ok) setError(null);
      setSaving(!ok ? "failed" : pending.current.size ? "saving" : "saved");
    }
    return ok;
  }
  function edit(id: number, input: NoteInput) {
    pending.current.set(id, { ...pending.current.get(id), ...input });
    const { doc: _doc, ...shown } = input;
    setNotes((list) => list.map((n) => (n.id === id ? { ...n, ...shown } : n)));
    setNote((n) => (n && n.id === id ? { ...n, ...shown } : n));
    setSaving("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 700);
  }

  const readList = () =>
    api.getNotebook(notebookId).then((r) => {
      if (!live.current) return;
      setBook(r.notebook);
      // A title being typed is newer than the one just read.
      setNotes(r.notes.map((n) => ({ ...n, ...(pending.current.get(n.id)?.title !== undefined ? { title: pending.current.get(n.id)!.title! } : {}) })));
    });

  async function open(id: number | null, isNew = false) {
    await flush();
    if (!live.current) return;
    setFresh(isNew ? id : null);
    if (id === null) return setNote(null);
    try {
      const full = await api.getNote(id);
      if (live.current) setNote(full);
    } catch (e) {
      if (live.current) setError((e as Error).message);
    }
  }

  // Another notebook: start from its list. What was typed in the last one is saved first.
  useEffect(() => {
    let current = true;
    setBook(null);
    setNotes([]);
    setNote(null);
    setSaving("idle");
    void flush()
      .then(readList)
      .then(() => current && setError(null))
      .catch((e) => current && live.current && setError((e as Error).message));
    return () => {
      current = false;
      void flush();
    };
  }, [notebookId]);
  // Asked to open a note (a hit of the notes' search, "Open" on a highlight just added).
  useEffect(() => {
    if (openNoteId !== null) void open(openNoteId);
  }, [notebookId, openNoteId, openSeq]);
  // Something was added from outside (a highlight): show it, after saving what's being typed.
  useEffect(() => {
    if (refresh > 0) void flush().then(readList).catch(() => {});
  }, [refresh]);

  async function create(kind: "note" | "question" = "note") {
    await flush();
    try {
      const made = await api.addNote(notebookId, kind === "question" ? { kind } : {});
      const { doc: _doc, ...summary } = made;
      setNotes((list) => [summary, ...list]);
      setFresh(made.id);
      setNote(made);
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function remove(n: Note) {
    pending.current.delete(n.id);
    try {
      await api.deleteNote(n.id);
      setNotes((list) => list.filter((x) => x.id !== n.id));
      setNote(null);
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function move(n: Note, to: number) {
    if (!(await flush())) return;
    try {
      await api.updateNote(n.id, { notebookId: to });
      setNotes((list) => list.filter((x) => x.id !== n.id));
      setNote(null);
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!book) return error ? <p className="error-text">{error}</p> : <p className="muted thinking">Opening your notebook…</p>;
  const others = movable.filter((b) => b.id !== book.id);
  // The open note's own controls: whether the tutor reads it, what it is, where it goes, and deleting it.
  const noteFoot = (note: Note) =>
    deleting ? (
      <div className="note-foot note-delete" role="alertdialog" aria-label="Delete this note" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setDeleting(false))}>
        <span>Delete this note? It can't be undone.</span>
        <span className="row-end">
          <button type="button" className="btn ghost small" autoFocus onClick={() => setDeleting(false)}>Cancel</button>
          <button type="button" className="btn danger small" onClick={() => (setDeleting(false), void remove(note))}>Delete it</button>
        </span>
      </div>
    ) : (
      <div className="note-foot">
        <Switch on={note.tutorReads} label="Your tutor reads this note" hint="Off: your tutor skips this note." onChange={(on) => edit(note.id, { tutorReads: on })} />
        <span className="row-end">
          {note.kind !== "explanation" && (
            <button type="button" className="btn ghost small" onClick={() => edit(note.id, { kind: note.kind === "question" ? "note" : "question" })}>
              {note.kind === "question" ? "Make it a plain note" : "Make it a question"}
            </button>
          )}
          {others.length > 0 && (
            <select aria-label="Move to another notebook" value="" onChange={(e) => e.target.value && void move(note, Number(e.target.value))}>
              <option value="">Move to…</option>
              {others.map((b) => <option key={b.id} value={b.id}>{b.kind === "general" ? "General notes" : b.title}</option>)}
            </select>
          )}
          <button type="button" className="btn danger secondary small" onClick={() => setDeleting(true)}>Delete note</button>
        </span>
      </div>
    );
  const reads = (
    <Switch
      on={book.tutorReads}
      label="Your tutor reads this notebook"
      hint="Your tutor uses these notes when it writes lessons and answers you. Grading never sees them."
      onChange={(on) => void api.setNotebookTutorReads(book.id, on).then(setBook).catch((e) => setError((e as Error).message))}
    />
  );
  const actions = (
    <div className="actions">
      <button type="button" className="btn" onClick={() => void create()}>New note</button>
      <button type="button" className="btn secondary" onClick={() => void create("question")} title="Something you still want to understand: your tutor sees it first and comes back to it">New question</button>
    </div>
  );
  return (
    <div className={`notebook ${compact ? "compact" : ""} ${footer ? "with-foot" : ""}`}>
      <div className="notebook-head">
        <div>
          <h2>{book.kind === "general" ? "General notes" : book.title}</h2>
          {book.kind === "kept" && <p className="hint">Notes kept from a goal you deleted.</p>}
        </div>
        {!footer && reads}
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      {note ? (
        <div className="note-open">
          <div className="note-bar">
            <button type="button" className="btn ghost small" onClick={() => void open(null)}>← All notes</button>
            <span className="muted note-saved" aria-live="polite">{saving === "saving" ? "Saving…" : saving === "saved" ? "Saved" : saving === "failed" ? "Not saved" : ""}</span>
          </div>
          {note.kind === "question" && (
            <div className="note-kind">
              <span className={`badge ${note.answered ? "soft" : ""}`}>{note.answered ? "Question · answered" : "Open question"}</span>
              <Switch on={note.answered} label="I can answer this now" hint="An open question is the first thing your tutor sees in your notes." onChange={(on) => edit(note.id, { answered: on })} />
            </div>
          )}
          {note.kind === "explanation" && (
            <p className="hint note-kind">Your explanation{note.origin ? (note.origin.kind === "resource" ? `, from explaining back what your tutor said about ${note.origin.label}` : `, from your answer in a lesson on ${note.origin.label}`) : ""}. You can improve it here; {note.origin?.kind === "resource" ? "explaining that reply back again" : "answering that question again"} replaces it. Grading doesn't read it back.</p>
          )}
          <input
            className="note-title"
            value={note.title}
            maxLength={200}
            placeholder={note.kind === "question" ? "What do you want to understand?" : "Title"}
            aria-label={note.kind === "question" ? "Your question" : "Title"}
            onChange={(e) => edit(note.id, { title: e.target.value })}
          />
          {note.quote && (
            <figure className="quote-card">
              <blockquote><FormulaText text={note.quote} /></blockquote>
              {note.origin && (
                <figcaption className="muted">
                  Highlighted in {note.origin.kind === "session" ? "a lesson on " : ""}{note.origin.label}
                  {onShow && ((note.origin.kind === "resource" && note.origin.resourceId !== undefined) || (note.origin.kind === "session" && note.origin.sessionId)) && !notFound?.has(note.id) && (
                    <>
                      {" · "}
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          setShowSaid(null);
                          void Promise.resolve(onShow(note)).then((said) => said && setShowSaid({ noteId: note.id, text: said }));
                        }}
                      >
                        Show in text
                      </button>
                    </>
                  )}
                </figcaption>
              )}
              {showSaid?.noteId === note.id && <p className="hint note-not-found" role="status">{showSaid.text}</p>}
              {notFound?.has(note.id) && (
                <p className="hint note-not-found">Not found in the current text: it was corrected or written again since. Your note is kept.</p>
              )}
            </figure>
          )}
          <Suspense fallback={<p className="muted thinking">Opening the editor…</p>}>
            <NoteEditor key={note.id} doc={note.doc} links={links} autoFocus={fresh === note.id} onChange={(doc) => edit(note.id, { doc })} />
          </Suspense>
          {note.origin?.by === "tutor" && <p className="hint note-kind">A reply from your tutor that you kept{note.origin.label ? `, from a lesson on ${note.origin.label}` : ""}.</p>}
          {!footer && noteFoot(note)}
        </div>
      ) : (
        <>
          {!footer && actions}
          {notes.length === 0 ? (
            <p className="muted">No notes yet. Write one, or highlight something in a lesson and choose <strong>Add note</strong>.</p>
          ) : (
            <ul className="note-list">
              {notes.map((n) => (
                <li key={n.id}>
                  <button type="button" onClick={() => void open(n.id)}>
                    <span className="note-name">{nameOf(n)}</span>
                    <span className="muted">
                      {n.kind === "question" ? (n.answered ? "Question, answered · " : "Open question · ") : n.kind === "explanation" ? "Your explanation · " : n.origin?.by === "tutor" ? "From your tutor · " : n.quote ? "Highlight · " : ""}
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
      {footer && (
        <div className="notebook-foot">
          {note ? noteFoot(note) : (
            <>
              {reads}
              {actions}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The Notebooks page: every notebook, search across them, and the one that's open. */
export function Notebooks({ startSlug = null, onShow }: { startSlug?: string | null; /** Show the passage a note came from: its document, or its lesson in the goal it belongs to. */ onShow?: (note: NoteSummary, goalSlug: string | null) => string | void | Promise<string | void> }) {
  const [books, setBooks] = useState<Notebook[] | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [noteId, setNoteId] = useState<number | null>(null);
  // Counts the asks to open a note, so asking for the same one twice opens it twice.
  const [openSeq, setOpenSeq] = useState(0);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<NoteHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = () =>
    api
      .listNotebooks()
      .then((list) => {
        setBooks(list);
        // The open notebook can leave the list (a deleted goal's, once its last note is gone).
        setOpenId((cur) => (cur && list.some((b) => b.id === cur) ? cur : ((list.find((b) => b.goalSlug && b.goalSlug === startSlug) ?? list[0])?.id ?? null)));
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
                        setOpenSeq((n) => n + 1);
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
                  {/* (The name is cut short to fit: hovering the row shows all of it.) */}
                  <button
                    type="button"
                    title={b.kind === "general" ? "General notes" : b.title}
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
          {openId ? <NotebookPane notebookId={openId} openNoteId={noteId} openSeq={openSeq} movable={books ?? []} onChanged={() => void reload()} {...(onShow ? { onShow: (note: NoteSummary) => onShow(note, books?.find((b) => b.id === openId)?.goalSlug ?? null) } : {})} /> : <p className="muted thinking">Opening your notebooks…</p>}
        </div>
      </div>
    </section>
  );
}
