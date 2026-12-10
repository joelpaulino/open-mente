import { ConfirmButton } from "./Confirm.tsx";
import { useEffect, useState } from "react";
import { LuMessageCircleQuestion, LuNotebookPen, LuTarget } from "react-icons/lu";
import * as api from "./api.ts";
import type { GoalSummary, SpaceDepth, SpaceView } from "./api.ts";
import { costText } from "./CostEstimate.tsx";
import { PanelResizer, panelFitsBesideSidebar, useLessonPanel } from "./LessonPanel.tsx";
import { NotebookPane } from "./Notebooks.tsx";
import { Reader } from "./Reader.tsx";
import { MaterialForm } from "./Space.tsx";
import { SpaceTutor, type TutorRequest } from "./SpaceTutor.tsx";
import { SpaceGoals } from "./SpaceGoals.tsx";

/** A space is named 'Understand "<title>"' as a goal; on its own page it goes by the title. */
const titleOf = (statement: string) => statement.replace(/^Understand "(.*)"$/, "$1");

/**
 * A research space (D66): the document itself, to read, with its contents above it and the tutor,
 * the notebook and its goals beside it. Laid out as a lesson is (D88): the tools are a strip down
 * the right edge and the open one is a panel docked beside it. Nothing here is generated: the
 * contents are the copy's own sections, and a model is called only when you ask the tutor something.
 */
export function SpaceRoom({
  summary,
  onChanged,
  onEdit,
  onNotebooks,
  onGoalStarted,
  onOpenGoal,
}: {
  summary: GoalSummary;
  /** The goal behind the space changed (its level). */
  onChanged: () => void;
  onEdit: () => void;
  onNotebooks: () => void;
  /** A goal the tutor suggested was started. */
  onGoalStarted: () => void;
  onOpenGoal: (slug: string) => void;
}) {
  const { goal } = summary;
  const [view, setView] = useState<SpaceView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sourceId, setSourceId] = useState<number | null>(null);
  /**
   * Where to bring the document to: a section picked in the contents (the block it starts at), or
   * the words a tutor answer rests on. One at a time, and each request counts, so asking for the
   * same place twice goes there twice.
   */
  const [place, setPlace] = useState<{ block: number | null; find: string | null; seq: number }>({ block: null, find: null, seq: 0 });
  const open = (id: number, at: { block?: number; find?: string } = {}) => {
    setSourceId(id);
    setPlace((p) => ({ block: at.block ?? null, find: at.find ?? null, seq: p.seq + 1 }));
  };
  /**
   * The tool that was last open (all three stay mounted), and whether its panel is showing. A space
   * opens with the tutor beside the document where the window has room for it and the sidebar;
   * in a narrower one it opens on the document alone, as a lesson does, and a tool is one click away.
   */
  const [tab, setTab] = useState<"tutor" | "notebook" | "goals">("tutor");
  const [panelOpen, setPanelOpen] = useState(panelFitsBesideSidebar);
  const panel = useLessonPanel(panelOpen);
  /** A tool's button in the strip: opens its panel, or closes it when it is the one showing. */
  const toggle = (t: typeof tab) => {
    if (t === "goals") setGoalsSeen(true);
    setPanelOpen(!(panelOpen && tab === t));
    setTab(t);
  };
  /** Counts goals started on this page, so the Goals tab reads them again. */
  const [goalsVersion, setGoalsVersion] = useState(0);
  /** The Goals tab has been opened: it is read then, not before. */
  const [goalsSeen, setGoalsSeen] = useState(false);
  const [notebookId, setNotebookId] = useState<number | null>(null);
  const [notes, setNotes] = useState<{ refresh: number; noteId: number | null; openSeq: number; marks: number }>({ refresh: 0, noteId: null, openSeq: 0, marks: 0 });
  const [adding, setAdding] = useState(false);
  /** A passage selected in the document and sent to the tutor. */
  const [request, setRequest] = useState<TutorRequest | null>(null);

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
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const several = (view?.material.length ?? 0) > 1;
  const current = view?.material.find((m) => m.sourceId === sourceId) ?? null;

  return (
    <section className={`space-room workspace ${panelOpen ? "with-tutor" : ""}`}>
      <nav className="lesson-rail" aria-label="Tools for this document">
        <button type="button" className={panelOpen && tab === "tutor" ? "active" : ""} aria-pressed={panelOpen && tab === "tutor"} onClick={() => toggle("tutor")}>
          <LuMessageCircleQuestion aria-hidden="true" />
          <span>Ask the tutor</span>
        </button>
        <button type="button" className={panelOpen && tab === "notebook" ? "active" : ""} aria-pressed={panelOpen && tab === "notebook"} onClick={() => toggle("notebook")}>
          <LuNotebookPen aria-hidden="true" />
          <span>Notes</span>
        </button>
        <button type="button" className={panelOpen && tab === "goals" ? "active" : ""} aria-pressed={panelOpen && tab === "goals"} onClick={() => toggle("goals")}>
          <LuTarget aria-hidden="true" />
          <span>Goals</span>
        </button>
      </nav>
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
                  <button type="button" className={m.sourceId === sourceId ? "active" : ""} onClick={() => open(m.sourceId)}>{m.title}</button>
                  <ConfirmButton className="link" label={`Remove ${m.title}`} ask={`Remove "${m.title}" from this space? Its saved copy and highlights' marks go with it; your notes stay.`} yes="Remove it" onConfirm={() => void api.deleteSource(m.sourceId).then(load).catch((e: Error) => setError(e.message))}>
                    Remove
                  </ConfirmButton>
                </div>
              ) : (
                <div className="nav-label">Contents</div>
              )}
              {m.sourceId === sourceId && (
                <ul>
                  {m.sections.map((s, i) => (
                    <li key={i}>
                      <button type="button" onClick={() => open(m.sourceId, { block: s.block })}>{s.heading}</button>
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
              find={place.find}
              goto={place.seq ? { block: place.block, seq: place.seq } : null}
              marksVersion={notes.marks}
              embedded
              onNoted={() => setNotes((n) => ({ ...n, refresh: n.refresh + 1 }))}
              askCost={view?.ask?.estimate ? costText(view.ask.estimate) : null}
              onAsk={(text, explain) => {
                setTab("tutor");
                setPanelOpen(true);
                setRequest((r) => ({ sourceId, text, explain, seq: (r?.seq ?? 0) + 1 }));
              }}
              onOpenNote={(id) => {
                setTab("notebook");
                setPanelOpen(true);
                setNotes((n) => ({ ...n, refresh: n.refresh + 1, noteId: id, openSeq: n.openSeq + 1 }));
              }}
              onBack={() => {}}
              onNotebooks={onNotebooks}
            />
          ) : (
            view && <p className="muted">This space has nothing to read yet. Add something above.</p>
          )}
        </div>

        {panelOpen && <PanelResizer {...panel} />}
        {/* Hidden, not removed, when closed: what is in it stays as it was. */}
        <aside className="tutor space-side" hidden={!panelOpen} aria-label={tab === "tutor" ? "Ask the tutor" : tab === "notebook" ? "Notes" : "Goals"}>
          <div className="head-row">
            <h2>{tab === "tutor" ? "Ask the tutor" : tab === "notebook" ? "Notes" : "Goals"}</h2>
            <button type="button" className="icon-btn" aria-label="Close" onClick={() => setPanelOpen(false)}>×</button>
          </div>
          <div className="space-side-body">
          {/* These two stay mounted from the start: a question half typed, or a note half written, survives a look at the other tab. */}
          <div hidden={tab !== "tutor"}>
            <SpaceTutor
              slug={goal.slug}
              request={request}
              current={current ? { sourceId: current.sourceId, title: current.title } : null}
              onRead={(id, passage) => open(id, passage ? { find: passage } : {})}
              onKept={() => setNotes((n) => ({ ...n, refresh: n.refresh + 1 }))}
              onGoalStarted={() => {
                setGoalsVersion((n) => n + 1);
                onGoalStarted();
              }}
              onOpenGoal={onOpenGoal}
            />
          </div>
          {/* Read when it is first looked at (and again when a goal was started in the conversation), then kept: a recommendation being made isn't lost by looking at another tab. */}
          {goalsSeen && (
            <div hidden={tab !== "goals"}>
              <SpaceGoals slug={goal.slug} version={goalsVersion} onGoalStarted={onGoalStarted} onOpenGoal={onOpenGoal} onSection={(id, block) => open(id, { block })} />
            </div>
          )}
          <div hidden={tab !== "notebook"} className="space-notes">
            {notebookId !== null && <NotebookPane notebookId={notebookId} refresh={notes.refresh} openNoteId={notes.noteId} openSeq={notes.openSeq} compact footer onShow={(note) => {
              // A passage of one of this space's documents: that document, at the passage.
              const id = note.origin?.kind === "resource" ? note.origin.resourceId : undefined;
              if (id !== undefined && view?.material.some((m) => m.sourceId === id) && note.quote) return void open(id, { find: note.quote });
              return "That passage isn't in this space's documents: open it from the Notebooks page.";
            }} onChanged={() => setNotes((n) => ({ ...n, marks: n.marks + 1 }))} />}
            <button type="button" className="btn ghost small" onClick={onNotebooks}>Open the full notebook</button>
          </div>
          </div>
        </aside>
      </div>
    </section>
  );
}
