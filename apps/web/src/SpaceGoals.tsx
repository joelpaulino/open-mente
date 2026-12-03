import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { RecommendedGoal, SpaceGoals as SpaceGoalsView } from "./api.ts";
import { CostHint } from "./CostEstimate.tsx";

/**
 * A research space's Goals tab (RN3b, §13e): goals recommended for understanding the document at
 * the level you chose, when you ask for them (the button says what it costs); what the tutor
 * suggested in conversation; and the goals you started from here, with how far each has got.
 * Starting a goal calls no model: it is added to your goals, with the sections it names as its
 * document, and nothing is spent until you build its roadmap there. Reading never needs a goal.
 */
export function SpaceGoals({
  slug,
  version,
  onGoalStarted,
  onOpenGoal,
  onSection,
}: {
  slug: string;
  /** Changes when a goal was started or suggested elsewhere on the page: read again. */
  version: number;
  onGoalStarted: () => void;
  onOpenGoal: (slug: string) => void;
  /** Show a place in one of the space's documents. */
  onSection: (sourceId: number, block: number) => void;
}) {
  const [view, setView] = useState<SpaceGoalsView | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.getSpaceGoals(slug).then((v) => live && setView(v)).catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [slug, version]);

  async function recommend() {
    if (asking) return;
    setAsking(true);
    setError(null);
    try {
      setView(await api.recommendSpaceGoals(slug));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAsking(false);
    }
  }
  async function start(g: { title: string; why: string; sections?: string[] }) {
    if (busy) return;
    setBusy(g.title);
    setError(null);
    try {
      const r = await api.startSuggestedGoal(slug, g);
      setView((v) => (v ? { ...v, started: r.started } : v));
      onGoalStarted();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (!view) return <p className="muted thinking">{error ?? "Loading…"}</p>;
  const rec = view.recommended;
  // A section no longer in the space (its document was removed) is named, without a link.
  const place = (label: string) => view.sections.find((x) => x.label === label);
  const has = (title: string) => view.started.find((s) => s.title.toLowerCase() === title.toLowerCase());
  const row = (g: { title: string; why: string; sections?: string[]; hours?: number | null }) => {
    const started = has(g.title);
    return (
      <li key={g.title}>
        <span>
          <strong>{g.title}</strong>
          {g.why && <span className="hint">{g.why}</span>}
          {(g.sections?.length || g.hours) && (
            <span className="hint goal-from">
              {g.sections?.map((s, i) => (
                <span key={s}>
                  {i > 0 ? ", " : "From "}
                  {place(s) ? <button type="button" className="link" onClick={() => onSection(place(s)!.sourceId, place(s)!.block)}>{s}</button> : s}
                </span>
              ))}
              {g.hours ? `${g.sections?.length ? " · " : ""}about ${g.hours} hour${g.hours === 1 ? "" : "s"}` : ""}
            </span>
          )}
        </span>
        {started ? (
          <button type="button" className="btn ghost small" onClick={() => onOpenGoal(started.slug)}>Open goal</button>
        ) : (
          <button type="button" className="btn small" disabled={busy !== null} onClick={() => void start(g)}>{busy === g.title ? "Starting…" : "Start goal"}</button>
        )}
      </li>
    );
  };
  const group = (label: string, goals: RecommendedGoal[]) =>
    goals.length > 0 && (
      <>
        <h3 className="goals-group">{label}</h3>
        <ul className="tutor-goals" aria-label={label}>{goals.map(row)}</ul>
      </>
    );
  // Goals the tutor suggested in conversation that aren't among the recommended ones.
  const recommendedTitles = new Set([...(rec?.background ?? []), ...(rec?.ideas ?? [])].map((g) => g.title.toLowerCase()));
  const suggested = view.suggested.filter((g) => !recommendedTitles.has(g.title.toLowerCase()));
  const stale = !!rec && rec.depth !== view.depth;

  return (
    <div className="space-goals">
      <p className="hint">
        Goals for understanding this document at your level. Reading never needs one. Starting a goal is free: it's added to your goals with its sections as its document, and nothing is spent until you build its roadmap there.
      </p>
      {view.started.length > 0 && (
        <>
          <h3 className="goals-group">Started from this space</h3>
          <ul className="tutor-goals" aria-label="Goals started from this space">
            {view.started.map((g) => (
              <li key={g.slug}>
                <span>
                  <strong>{g.title}</strong>
                  <span className="hint">{g.total > 0 ? `${g.mastered} of ${g.total} concepts mastered` : "Its roadmap isn't built yet"}</span>
                </span>
                <button type="button" className="btn ghost small" onClick={() => onOpenGoal(g.slug)}>Open goal</button>
              </li>
            ))}
          </ul>
        </>
      )}
      {rec && rec.background.length + rec.ideas.length === 0 && <p className="muted">Nothing to recommend for this document at this level.</p>}
      {rec && group("Background this document assumes", rec.background)}
      {rec && group("Ideas in this document", rec.ideas)}
      {suggested.length > 0 && (
        <>
          <h3 className="goals-group">Suggested by your tutor</h3>
          <ul className="tutor-goals" aria-label="Goals your tutor suggested">{suggested.map(row)}</ul>
        </>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="tutor-ask-row">
        <button type="button" className={`btn ${rec ? "secondary" : ""} small`} disabled={asking || !view.ask} onClick={() => void recommend()}>
          {asking ? "Reading the document's sections…" : rec ? "Recommend again" : "Recommend goals"}
        </button>
        {view.ask?.estimate && <CostHint estimate={view.ask.estimate} />}
      </div>
      {stale && <p className="hint">These were recommended for another level than the one chosen now.</p>}
      {view.ask ? (
        <p className="hint">
          {view.ask.local ? `${view.ask.model} reads the document's section names and their opening lines on this computer.` : `The document's section names and their opening lines are sent to ${view.ask.model}.`}
        </p>
      ) : (
        <p className="hint">Connect a model in Settings to have goals recommended.</p>
      )}
    </div>
  );
}
