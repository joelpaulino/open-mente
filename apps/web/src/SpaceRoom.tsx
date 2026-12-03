import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { GoalSummary, SpaceDepth, SpaceView } from "./api.ts";
import { NotebookPane } from "./Notebooks.tsx";
import { Reader } from "./Reader.tsx";
import { MaterialForm, SpaceAsk } from "./Space.tsx";

/** A space is named 'Understand "<title>"' as a goal; on its own page it goes by the title. */
const titleOf = (statement: string) => statement.replace(/^Understand "(.*)"$/, "$1");

/**
 * A research space (D66): the document itself, to read, with its contents on the left and the tutor
 * and the notebook beside it. Nothing here is generated: the contents are the copy's own sections,
 * and a model is called only when you ask the tutor something.
 */
export function SpaceRoom({ summary, onEdit, onNotebooks }: { summary: GoalSummary; onEdit: () => void; onNotebooks: () => void }) {
  const { goal } = summary;
  const [view, setView] = useState<SpaceView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sourceId, setSourceId] = useState<number | null>(null);
  /** Where to bring the document to: a section picked in the contents, or the words a tutor answer rests on. */
  const [goto, setGoto] = useState<{ heading: string; seq: number } | null>(null);
  const [find, setFind] = useState<string | null>(null);
  const [tab, setTab] = useState<"tutor" | "notebook">("tutor");
  const [notebookId, setNotebookId] = useState<number | null>(null);
  const [notes, setNotes] = useState<{ refresh: number; noteId: number | null; openSeq: number; marks: number }>({ refresh: 0, noteId: null, openSeq: 0, marks: 0 });
  const [adding, setAdding] = useState(false);

  const load = () =>
    api
      .getSpace(goal.slug)
      .then((v) => {
        setView(v);
        setSourceId((id) => (id !== null && v.material.some((m) => m.sourceId === id) ? id : (v.material[0]?.sourceId ?? null)));
      })
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
    api.getGoalNotebook(goal.slug).then((b) => setNotebookId(b.notebook.id)).catch(() => {});
  }, [goal.slug]);

  async function setLevel(depth: SpaceDepth["id"]) {
    setError(null);
    try {
      await api.chooseSpaceDepth(goal.slug, depth);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const several = (view?.material.length ?? 0) > 1;
  const current = view?.material.find((m) => m.sourceId === sourceId) ?? null;

  return (
    <section className="space-room">
      <header className="space-head">
        <div>
          <h1>{titleOf(goal.statement)}</h1>
          {current && <p className="muted">{[several ? current.title : null, current.site, `${current.words.toLocaleString()} words`, current.sections.length === 1 ? null : `${current.sections.length} sections`].filter(Boolean).join(" · ")}</p>}
        </div>
        <span className="row-end">
          {view && (
            <label className="space-level">
              <span>Level</span>
              <select value={view.depth ?? ""} onChange={(e) => void setLevel(e.target.value as SpaceDepth["id"])} title={view.depth ? `Able to ${view.depths.find((d) => d.id === view.depth)?.can}` : undefined}>
                {!view.depth && <option value="" disabled>Choose…</option>}
                {view.depths.map((d) => (
                  <option key={d.id} value={d.id}>{d.label}</option>
                ))}
              </select>
            </label>
          )}
          <button type="button" className="btn ghost small" onClick={onEdit}>Edit</button>
        </span>
      </header>
      {error && <p className="error-text" role="alert">{error}</p>}
      {adding && (
        <div className="panel">
          <MaterialForm
            submit="Add to this space"
            onSubmit={async (input) => {
              await api.addSpaceMaterial(goal.slug, input);
              setAdding(false);
              await load();
            }}
            onCancel={() => setAdding(false)}
          />
        </div>
      )}
      <div className="space-cols">
        <nav className="space-contents" aria-label="Contents">
          {view?.material.map((m) => (
            <div key={m.sourceId}>
              {several ? (
                <div className="contents-doc">
                  <button type="button" className={m.sourceId === sourceId ? "active" : ""} onClick={() => setSourceId(m.sourceId)}>{m.title}</button>
                  <button
                    type="button"
                    className="link"
                    aria-label={`Remove ${m.title}`}
                    onClick={() => {
                      if (!window.confirm(`Remove "${m.title}" from this space? Its saved copy and highlights' marks go with it; your notes stay.`)) return;
                      void api.deleteSource(m.sourceId).then(load).catch((e: Error) => setError(e.message));
                    }}
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <div className="nav-label">Contents</div>
              )}
              {m.sourceId === sourceId && (
                <ul>
                  {m.sections.map((s, i) => (
                    <li key={i}>
                      <button type="button" onClick={() => setGoto((g) => ({ heading: s.heading, seq: (g?.seq ?? 0) + 1 }))}>{s.heading}</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
          {view && !adding && <button type="button" className="btn ghost small" onClick={() => setAdding(true)}>+ Add material</button>}
        </nav>

        <div className="space-doc">
          {sourceId !== null ? (
            <Reader
              key={sourceId}
              sourceId={sourceId}
              find={find}
              goto={goto}
              marksVersion={notes.marks}
              embedded
              onNoted={() => setNotes((n) => ({ ...n, refresh: n.refresh + 1 }))}
              onOpenNote={(id) => {
                setTab("notebook");
                setNotes((n) => ({ ...n, refresh: n.refresh + 1, noteId: id, openSeq: n.openSeq + 1 }));
              }}
              onBack={() => {}}
              onNotebooks={onNotebooks}
            />
          ) : (
            view && <p className="muted">This space has nothing to read yet. Add something on the left.</p>
          )}
        </div>

        <aside className="space-side" aria-label="Tutor and notebook">
          <div className="segmented" role="tablist" aria-label="Beside the document">
            <button type="button" role="tab" aria-selected={tab === "tutor"} className={tab === "tutor" ? "active" : ""} onClick={() => setTab("tutor")}>Tutor</button>
            <button type="button" role="tab" aria-selected={tab === "notebook"} className={tab === "notebook" ? "active" : ""} onClick={() => setTab("notebook")}>Notebook</button>
          </div>
          {/* Both stay mounted: a question half typed, or a note half written, survives a look at the other tab. */}
          <div hidden={tab !== "tutor"}>
            <SpaceAsk
              slug={goal.slug}
              onRead={(id, passage) => {
                setSourceId(id);
                setFind(passage ?? null);
              }}
              onKept={() => setNotes((n) => ({ ...n, refresh: n.refresh + 1 }))}
            />
          </div>
          <div hidden={tab !== "notebook"} className="space-notes">
            {notebookId !== null && <NotebookPane notebookId={notebookId} refresh={notes.refresh} openNoteId={notes.noteId} openSeq={notes.openSeq} compact onChanged={() => setNotes((n) => ({ ...n, marks: n.marks + 1 }))} />}
            <button type="button" className="btn ghost small" onClick={onNotebooks}>Open the full notebook</button>
          </div>
        </aside>
      </div>
    </section>
  );
}
