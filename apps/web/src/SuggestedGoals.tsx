import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { Suggested } from "./suggested.ts";

/** The goals already started from one goal's (or space's) tutor, and a way to read them again. */
export function useStartedGoals(fromSlug: string): { started: { title: string; slug: string }[]; setStarted: (s: { title: string; slug: string }[]) => void } {
  const [started, setStarted] = useState<{ title: string; slug: string }[]>([]);
  useEffect(() => {
    // (No goal to have started them from: the advisor's, which says itself what is started.)
    if (!fromSlug) return;
    let live = true;
    api.startedGoals(fromSlug).then((s) => live && setStarted(s)).catch(() => {});
    return () => {
      live = false;
    };
  }, [fromSlug]);
  return { started, setStarted };
}

/**
 * Goals a tutor suggested in a reply (D67), each with a button to start it as a goal of its own.
 * Starting one calls no model: it is added to your goals, and nothing is spent until you build its
 * roadmap there. You stay where you are; one already started is offered to open.
 */
export function SuggestedGoals({
  fromSlug,
  goals,
  started,
  onStarted,
  onOpenGoal,
  start: startGoal,
}: {
  fromSlug: string;
  goals: Suggested[];
  started: { title: string; slug: string }[];
  /** One was started: the goals started from here, now. */
  onStarted: (started: { title: string; slug: string }[]) => void;
  onOpenGoal: (slug: string) => void;
  /** How one is started, where it isn't started from a goal (the advisor's): the goals started, now. */
  start?: (g: Suggested) => Promise<{ title: string; slug: string }[]>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!goals.length) return null;
  async function start(g: Suggested) {
    if (busy) return;
    setBusy(g.title);
    setError(null);
    try {
      onStarted(startGoal ? await startGoal(g) : (await api.startSuggestedGoal(fromSlug, g)).started);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  return (
    <ul className="tutor-goals" aria-label="Suggested goals">
      {goals.map((g) => {
        const has = started.find((s) => s.title.toLowerCase() === g.title.toLowerCase());
        return (
          <li key={g.title}>
            <span>
              <strong>{g.title}</strong>
              {g.why && <span className="hint">{g.why}</span>}
            </span>
            {has ? (
              <button type="button" className="btn ghost small" onClick={() => onOpenGoal(has.slug)}>Open goal</button>
            ) : (
              <button type="button" className="btn small" disabled={busy !== null} onClick={() => void start(g)}>{busy === g.title ? "Starting…" : "Start goal"}</button>
            )}
          </li>
        );
      })}
      {error && <li className="error-text" role="alert">{error}</li>}
      <li className="hint">Starting a goal is free: it's added to your goals, and nothing is spent until you build its roadmap there.</li>
    </ul>
  );
}
