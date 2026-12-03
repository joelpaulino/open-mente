import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { Estimate, FeatureUsage, LibrarySource, SourceInput, SourceKind } from "./api.ts";
import { EstimateNote, FeatureUsageLine } from "./FeatureUsage.tsx";
import { coversText, ResourceTitle } from "./ResourceTitle.tsx";
import { ActionCost, useActionEstimates } from "./CostEstimate.tsx";
import { FileTextButton } from "./FileTextButton.tsx";

const KINDS: { kind: SourceKind; label: string }[] = [
  { kind: "text", label: "Book or text" },
  { kind: "paper", label: "Paper" },
  { kind: "video", label: "Video or lectures" },
  { kind: "site", label: "Website" },
  { kind: "person", label: "Person or group" },
  { kind: "tool", label: "Tool or simulation" },
];
const KIND_LABEL = Object.fromEntries(KINDS.map((k) => [k.kind, k.label])) as Record<SourceKind, string>;

interface Concept {
  id: string;
  title: string;
}
type Links = Record<string, { locator: string; assign: boolean }>;

const empty = { kind: "text" as SourceKind, title: "", url: "", note: "", excerpt: "" };

function SourceForm({ concepts, initial, onSave, onCancel }: { concepts: Concept[]; initial?: LibrarySource; onSave: (s: SourceInput) => Promise<void>; onCancel: () => void }) {
  const [f, setF] = useState(initial ? { kind: initial.kind, title: initial.title, url: initial.url ?? "", note: initial.note ?? "", excerpt: initial.excerpt ?? "" } : empty);
  const [links, setLinks] = useState<Links>(() => Object.fromEntries((initial?.concepts ?? []).map((c) => [c.conceptId, { locator: c.locator ?? "", assign: c.assign }])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (id: string) => setLinks((l) => (id in l ? Object.fromEntries(Object.entries(l).filter(([k]) => k !== id)) : { ...l, [id]: { locator: "", assign: false } }));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await onSave({
        kind: f.kind,
        title: f.title.trim(),
        url: f.url.trim() || null,
        note: f.note.trim() || null,
        excerpt: f.excerpt.trim() || null,
        concepts: Object.entries(links).map(([conceptId, l]) => ({ conceptId, locator: l.locator.trim() || null, assign: l.assign })),
      });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="source-form">
      <div className="grid two">
        <label className="field">
          <span>Kind</span>
          <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as SourceKind })}>
            {KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Title</span>
          <input value={f.title} maxLength={300} placeholder="Author, title (edition) — or a name" onChange={(e) => setF({ ...f, title: e.target.value })} />
        </label>
      </div>
      <label className="field">
        <span>Link <em>optional</em></span>
        <input value={f.url} maxLength={2000} placeholder="https://…" onChange={(e) => setF({ ...f, url: e.target.value })} />
      </label>
      <label className="field">
        <span>Note <em>optional: why you use it</em></span>
        <input value={f.note} maxLength={600} onChange={(e) => setF({ ...f, note: e.target.value })} />
      </label>
      <label className="field">
        <span>Text from it <em>optional: upload or paste a passage your lessons can teach from and quote (they read the first 6,000 characters); history questions are checked against it</em></span>
        <FileTextButton maxChars={60000} onText={(text, name) => setF((cur) => ({ ...cur, excerpt: text, title: cur.title.trim() ? cur.title : name }))} />
        <textarea rows={4} value={f.excerpt} maxLength={60000} onChange={(e) => setF({ ...f, excerpt: e.target.value })} />
      </label>
      <fieldset className="field source-concepts">
        <span>Which concepts does it cover?</span>
        {concepts.map((c) => (
          <div key={c.id} className="source-concept">
            <label className="check">
              <input type="checkbox" checked={c.id in links} onChange={() => toggle(c.id)} />
              <span>{c.title}</span>
            </label>
            {c.id in links && (
              <>
                <input
                  className="locator"
                  value={links[c.id]!.locator}
                  maxLength={120}
                  placeholder="Where? ch. 3, 12:30–20:00"
                  aria-label={`Where in the resource: ${c.title}`}
                  onChange={(e) => setLinks({ ...links, [c.id]: { ...links[c.id]!, locator: e.target.value } })}
                />
                <label className="check" title="Lessons on this concept give you a guide to this reading instead of a written explanation. One reading per concept: this replaces another resource's.">
                  <input type="checkbox" checked={links[c.id]!.assign} onChange={(e) => setLinks({ ...links, [c.id]: { ...links[c.id]!, assign: e.target.checked } })} />
                  <span>Assign as my reading</span>
                </label>
              </>
            )}
          </div>
        ))}
      </fieldset>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="btn" disabled={busy || f.title.trim().length < 2} onClick={() => void save()}>{busy ? "Saving…" : initial ? "Save" : "Add resource"}</button>
        <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * Vetting a source (N4): you assess it against a fixed rubric before relying on it. Graded by your
 * grader model, with one second opinion; recorded with the source, and never part of your standing.
 */
function Vetting({ source, rubric, estimate, onChange, onClose }: { source: LibrarySource; rubric: string[]; estimate: Estimate | undefined; onChange: (s: LibrarySource[]) => void; onClose: () => void }) {
  const costs = useActionEstimates();
  const [response, setResponse] = useState(source.assessment?.response ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (label: string, p: () => Promise<LibrarySource[]>) => {
    setBusy(label);
    setError(null);
    p()
      .then(onChange)
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(null));
  };
  const a = source.assessment;
  return (
    <div className="vetting">
      <p>{source.vettingQuestion}</p>
      <details className="brief">
        <summary>What a good assessment covers</summary>
        <ul className="rubric">{rubric.map((r) => <li key={r}>{r}</li>)}</ul>
      </details>
      <textarea rows={5} value={response} maxLength={6000} aria-label={`Your assessment of ${source.title}`} placeholder="A few sentences is enough" onChange={(e) => setResponse(e.target.value)} />
      {a && (
        <p>
          <span className={`badge ${a.score >= 0.8 ? "ok" : "muted"}`}>{pct(a.score)}</span>
          {a.originalScore !== null && <span className="muted"> second opinion (first grade: {pct(a.originalScore)})</span>} {a.feedback}
        </p>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="btn small" disabled={!!busy || response.trim().length === 0 || response.trim() === a?.response} onClick={() => run("assess", () => api.assessSource(source.id, response.trim()))}>
          {busy === "assess" ? "Grading…" : a ? "Assess again" : "Submit assessment"}
        </button>
        <EstimateNote estimate={estimate} />
        {a?.appealable && (
          <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => run("appeal", () => api.appealSourceAssessment(source.id))}>
            {busy === "appeal" ? "Getting a second opinion…" : "This grade looks wrong"}
          </button>
        )}
        {a?.appealable && <ActionCost estimate={costs?.appeal} />}
        <button type="button" className="btn ghost small" onClick={onClose}>Close</button>
      </div>
      <p className="muted">This is practice in judging resources. It's kept with the resource and doesn't change your mastery or standing.</p>
    </div>
  );
}

/**
 * Your library for a goal (N1): the sources you actually learn from, attached to the concepts they
 * cover. Lessons cite them; a source you assign for a concept becomes that session's reading. Your
 * tutor can suggest well-known sources, and nothing is used until you confirm it.
 */
/** Save a web article from its link; when the page can't be downloaded, say why (the error says to paste instead). */
function AddFromLink({ slug, onSaved }: { slug: string; onSaved: (sources: LibrarySource[], saved: api.SavedArticle) => void }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.addFromLink(slug, url.trim());
      setUrl("");
      onSaved(r.sources, r.saved);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="add-link"
      onSubmit={(e) => {
        e.preventDefault();
        if (url.trim() && !busy) void save();
      }}
    >
      <label className="field">
        <span>Save an article from the web <em>its text is kept so you can read and highlight it here</em></span>
        <span className="add-link-row">
          <input type="url" value={url} placeholder="https://…" maxLength={2000} onChange={(e) => setUrl(e.target.value)} />
          <button type="submit" className="btn secondary" disabled={busy || !url.trim()}>{busy ? "Saving…" : "Save article"}</button>
        </span>
      </label>
      {error && <p className="error-text" role="alert">{error}</p>}
    </form>
  );
}

/** For a page that can't be downloaded: paste its text as the copy to read. */
function PasteCopy({ source, onSaved, onClose }: { source: LibrarySource; onSaved: (sources: LibrarySource[]) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="paste-copy">
      <label className="field">
        <span>Paste the text of "{source.title}"</span>
        <textarea rows={6} value={text} maxLength={600000} placeholder="Open it in your browser, select the article, copy, and paste it here." onChange={(e) => setText(e.target.value)} />
      </label>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="actions">
        <button
          type="button"
          className="btn small"
          disabled={busy || text.trim().length < 200}
          onClick={() => {
            setBusy(true);
            setError(null);
            void api
              .pasteSnapshot(source.id, text.trim())
              .then(onSaved)
              .catch((e: Error) => setError(e.message))
              .finally(() => setBusy(false));
          }}
        >
          {busy ? "Saving…" : "Save as the copy to read"}
        </button>
        <button type="button" className="btn ghost small" onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}

const savedDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export function Library({ slug, concepts, onRead }: { slug: string; concepts: Concept[]; onRead: (sourceId: number) => void }) {
  const [sources, setSources] = useState<LibrarySource[] | null>(null);
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [rubric, setRubric] = useState<string[]>([]);
  const [usage, setUsage] = useState<FeatureUsage | undefined>(undefined);
  const [estimates, setEstimates] = useState<{ suggest: Estimate; vet: Estimate } | null>(null);
  const [vetting, setVetting] = useState<number | null>(null);
  // Saving a copy of a resource's link: which one is being downloaded, and which one needs pasting instead.
  const [copying, setCopying] = useState<number | null>(null);
  const [pasting, setPasting] = useState<number | null>(null);
  async function saveCopy(id: number) {
    setCopying(id);
    setError(null);
    setNote(null);
    try {
      setSources(await api.refreshSnapshot(id));
    } catch (e) {
      // The message says why; pasting is the way around it.
      setError((e as Error).message);
      setPasting(id);
    } finally {
      setCopying(null);
    }
  }
  useEffect(
    () =>
      void api
        .getLibrary(slug)
        .then((r) => {
          setSources(r.sources);
          setRubric(r.vettingRubric);
          setUsage(r.usage);
          setEstimates(r.estimates);
        })
        .catch((e: Error) => setError(e.message)),
    [slug],
  );
  const title = new Map(concepts.map((c) => [c.id, c.title]));
  const name = (id: string) => title.get(id) ?? "?";
  const run = (p: Promise<LibrarySource[]>) => {
    setError(null);
    return p.then(setSources).catch((e: Error) => setError(e.message));
  };

  async function suggest() {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const r = await api.suggestSources(slug);
      setSources(r.sources);
      setNote(r.suggested ? null : "No new suggestions this time.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const active = (sources ?? []).filter((s) => s.status === "active");
  const suggested = (sources ?? []).filter((s) => s.status === "suggested");

  return (
    <div className="panel library">
      <div className="head-row">
        <div>
          <h2>Resources</h2>
          <p className="muted">The books, papers, videos, sites and people you learn from. Lessons cite them, and a resource you assign becomes that lesson's reading.</p>
        </div>
        <span className="row-end">
          <button type="button" className="btn ghost small" disabled={busy} onClick={() => void suggest()} title="Your tutor model proposes well-known resources; you decide which to keep">
            {busy ? "Asking your tutor…" : "Suggest resources"}
          </button>
          <EstimateNote estimate={estimates?.suggest} />
          <button type="button" className="btn secondary small" onClick={() => setEditing("new")}>Add a resource</button>
        </span>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      {note && <p className="muted" role="status">{note}</p>}
      <AddFromLink
        slug={slug}
        onSaved={(list, saved) => {
          setSources(list);
          setError(null);
          setNote(`Saved ${saved.words.toLocaleString()} words${saved.site ? ` from ${saved.site}` : ""}, retrieved ${savedDay(saved.retrievedAt)}: "${saved.title}".`);
        }}
      />

      {editing === "new" && (
        <SourceForm
          concepts={concepts}
          onCancel={() => setEditing(null)}
          onSave={async (s) => {
            setSources(await api.addSource(slug, s));
            setEditing(null);
          }}
        />
      )}

      {suggested.length > 0 && (
        <div className="suggested">
          <h3>Suggested by your tutor</h3>
          <p className="muted">Check that each one exists and suits you before keeping it ("find it" searches the web for the title). Nothing here is used until you do.</p>
          <ul className="source-list">
            {suggested.map((s) => (
              <li key={s.id}>
                <span>
                  <span className="tag">{KIND_LABEL[s.kind]}</span> <ResourceTitle title={s.title} url={s.url} search />
                  {s.note ? ` — ${s.note}` : ""}
                  {s.concepts.length > 0 && <span className="muted source-covers"> Covers: {coversText(s.concepts, name)}</span>}
                </span>
                <span className="row-end">
                  <button type="button" className="btn small" onClick={() => void run(api.confirmSource(s.id))}>Keep</button>
                  <button type="button" className="btn ghost small" onClick={() => void run(api.deleteSource(s.id))}>Dismiss</button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {sources && active.length === 0 && suggested.length === 0 && editing !== "new" && <p className="muted">No resources yet. Add what you're already reading or watching for this goal.</p>}
      <ul className="source-list">
        {active.map((s) =>
          editing === s.id ? (
            <li key={s.id} className="editing">
              <SourceForm
                concepts={concepts}
                initial={s}
                onCancel={() => setEditing(null)}
                onSave={async (input) => {
                  setSources(await api.updateSource(s.id, input));
                  setEditing(null);
                }}
              />
            </li>
          ) : (
            <li key={s.id}>
              <span>
                <span className="tag">{KIND_LABEL[s.kind]}</span>{" "}
                <ResourceTitle title={s.title} url={s.url} />
                {s.note ? ` — ${s.note}` : ""}
                <span className="muted source-covers">
                  {" "}
                  {s.concepts.length
                    ? `Covers: ${coversText(s.concepts, name)}`
                    : "Not attached to a concept yet."}
                  {s.snapshot ? ` · ${s.snapshot.via === "link" ? "copy saved" : "text pasted"} ${savedDay(s.snapshot.retrievedAt)}, ${s.snapshot.words.toLocaleString()} words` : s.excerpt ? " · has pasted text" : ""}
                </span>
                {pasting === s.id && (
                  <PasteCopy
                    source={s}
                    onClose={() => setPasting(null)}
                    onSaved={(list) => {
                      setSources(list);
                      setPasting(null);
                      setError(null);
                    }}
                  />
                )}
                {s.needsVetting && vetting !== s.id && (
                  <span className="vet-nudge">
                    You've assigned this as a reading but haven't assessed it.{" "}
                    <button type="button" className="link" onClick={() => setVetting(s.id)}>Assess it</button>
                  </span>
                )}
                {vetting === s.id && <Vetting source={s} rubric={rubric} estimate={estimates?.vet} onChange={setSources} onClose={() => setVetting(null)} />}
              </span>
              <span className="row-end">
                {s.snapshot ? (
                  <button type="button" className="btn secondary small" onClick={() => onRead(s.id)}>Read</button>
                ) : s.url ? (
                  <button type="button" className="btn ghost small" disabled={copying === s.id} onClick={() => void saveCopy(s.id)} title="Keep a copy of this page's text to read and highlight here">
                    {copying === s.id ? "Saving…" : "Save a copy to read"}
                  </button>
                ) : (
                  <button type="button" className="btn ghost small" onClick={() => setPasting(s.id)}>Paste text to read</button>
                )}
                <button type="button" className="btn ghost small" onClick={() => setVetting(vetting === s.id ? null : s.id)}>
                  {s.assessment ? `Assessed ${Math.round(s.assessment.score * 100)}%` : "Assess it"}
                </button>
                <button type="button" className="btn ghost small" onClick={() => setEditing(s.id)}>Edit</button>
                <button type="button" className="btn ghost small" onClick={() => void run(api.deleteSource(s.id))} aria-label={`Remove ${s.title}`}>Remove</button>
              </span>
            </li>
          ),
        )}
      </ul>
      <FeatureUsageLine what="this goal's resources" usage={usage} />
    </div>
  );
}
