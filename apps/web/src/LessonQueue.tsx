import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { LearnerRef, LessonQueueView, QueueItem } from "./api.ts";
import { ActionCost, useActionEstimates } from "./CostEstimate.tsx";
import { prepText } from "./Session.tsx";

/** What a queued lesson is doing, in words. `ahead`: how many lessons are built before it. */
function stateText(item: QueueItem, ahead: number): string {
  if (item.state === "building") return prepText(item.stage ? ({ stage: item.stage } as never) : null);
  if (item.state === "ready") return "Ready";
  if (item.state === "failed") return item.message ?? "Couldn't be built.";
  return ahead === 0 ? "Next" : `Waiting: ${ahead} before it`;
}

/**
 * The lesson queue (QU1): lessons asked for ahead, built one after another on this computer whatever page is
 * open, and for whichever learner. Each waits here, ready, until it is started. Changing models pauses it;
 * it goes on when that is done.
 */
export function LessonQueue({
  learners,
  onStart,
  onOpenGoal,
  onChanged,
}: {
  learners: LearnerRef[];
  /** Open a ready lesson (it belongs to the learner shown). */
  onStart: (item: QueueItem) => void;
  onOpenGoal: (slug: string) => void;
  /** The queue changed here (for the count beside its link). */
  onChanged?: () => void;
}) {
  const [view, setView] = useState<LessonQueueView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const costs = useActionEstimates();
  const shown = learners.find((l) => l.current)?.id ?? null;
  const nameOf = (item: QueueItem) => item.learnerName ?? "You";

  // Read again every few seconds while lessons are being built, less often when nothing is.
  const busy = !!view?.items.some((i) => i.state === "waiting" || i.state === "building");
  useEffect(() => {
    let live = true;
    const read = () =>
      api
        .getLessonQueue()
        .then((v) => live && (setView(v), setError(null)))
        .catch((e: Error) => live && setError(e.message));
    void read();
    const timer = setInterval(read, busy ? 2000 : 8000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [busy]);

  const act = (p: Promise<LessonQueueView>) =>
    void p.then(
      (v) => {
        setView(v);
        onChanged?.();
      },
      (e: Error) => setError(e.message),
    );

  // Lessons built before each waiting one: the one being built, and those waiting ahead of it.
  let ahead = view?.items.some((i) => i.state === "building") ? 1 : 0;
  return (
    <section className="lesson-queue">
      <h1>Queue</h1>
      <p className="muted">
        Lessons built ahead, one after another, while you do anything else. Add one with <strong>Queue</strong> beside a concept on a goal&rsquo;s page.
      </p>
      {view?.held && (
        <p className="queue-held" role="status">
          Paused while you change models: nothing new starts until you&rsquo;re done. A lesson being built goes on, and is built again with the new model if you change it before it&rsquo;s done.
        </p>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
      {view && view.items.length === 0 && <p className="hint">Nothing in the queue.</p>}
      {view && view.items.length > 0 && (
        <ol className="queue-list" role="list">
          {view.items.map((item, k) => {
            const before = ahead;
            if (item.state === "waiting") ahead++;
            const mine = item.learnerId === shown;
            return (
              <li key={item.id} className={`queue-item ${item.state}`} data-state={item.state}>
                <div className="queue-what">
                  <strong>{item.conceptTitle}</strong>
                  <span className="muted">
                    <button type="button" className="link" disabled={!mine} onClick={() => onOpenGoal(item.goalSlug)}>
                      {item.goalStatement}
                    </button>
                    {learners.length > 1 && <> · for {nameOf(item)}</>}
                  </span>
                  {item.context && <span className="hint">Focus: {item.context}</span>}
                  <span className={item.state === "failed" ? "error-text" : item.state === "building" ? "muted thinking" : "muted"}>{stateText(item, before)}</span>
                </div>
                <div className="queue-actions">
                  {item.state === "ready" &&
                    (mine ? (
                      <button type="button" className="btn small" onClick={() => onStart(item)}>
                        Start
                      </button>
                    ) : (
                      <span className="hint">Show {nameOf(item)} to start it</span>
                    ))}
                  {item.state === "failed" && (
                    <>
                      <button type="button" className="btn secondary small" onClick={() => act(api.retryQueuedLesson(item.id))}>
                        Try again
                      </button>
                      <ActionCost estimate={costs?.session} />
                    </>
                  )}
                  {item.state === "waiting" && (
                    <>
                      <button type="button" className="btn ghost small" aria-label={`Build ${item.conceptTitle} sooner`} title="Sooner" disabled={k === 0} onClick={() => act(api.moveQueuedLesson(item.id, -1))}>
                        ↑
                      </button>
                      <button type="button" className="btn ghost small" aria-label={`Build ${item.conceptTitle} later`} title="Later" disabled={k === view.items.length - 1} onClick={() => act(api.moveQueuedLesson(item.id, 1))}>
                        ↓
                      </button>
                    </>
                  )}
                  <button type="button" className="btn ghost small" onClick={() => act(api.unqueueLesson(item.id))}>
                    {item.state === "building" ? "Cancel" : "Remove"}
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
