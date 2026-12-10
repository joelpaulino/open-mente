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

/**
 * Which queued lesson the toast is about (QU2): one that failed or is ready, until dismissed (it needs the
 * learner); else the one being built; else the next one waiting. Null when there's nothing to say.
 * `dismissed`: each dismissed lesson's state when it was dismissed (failing again shows it again).
 */
export function toastItem(view: LessonQueueView | null, dismissed: ReadonlyMap<string, QueueItem["state"]>): QueueItem | null {
  const items = view?.items ?? [];
  const pick = (state: QueueItem["state"]) => items.find((i) => i.state === state && dismissed.get(i.id) !== state) ?? null;
  return pick("failed") ?? pick("ready") ?? pick("building") ?? pick("waiting");
}

/**
 * The lesson queue's toast (QU2): what is queued and how far along it is, wherever the learner is, with Cancel;
 * then Start when it's ready, or the reason and a retry when it failed.
 */
export function QueueToast({
  item,
  view,
  learners,
  onStart,
  onOpenQueue,
  onDismiss,
  onChanged,
}: {
  item: QueueItem;
  view: LessonQueueView;
  learners: LearnerRef[];
  onStart: (item: QueueItem) => void;
  onOpenQueue: () => void;
  onDismiss: (item: QueueItem) => void;
  /** The queue changed from here. */
  onChanged: (view: LessonQueueView) => void;
}) {
  const costs = useActionEstimates();
  const [error, setError] = useState<string | null>(null);
  const act = (p: Promise<LessonQueueView>) =>
    void p.then(
      (v) => {
        setError(null);
        onChanged(v);
      },
      (e: Error) => setError(e.message),
    );
  const mine = item.learnerId === (learners.find((l) => l.current)?.id ?? null);
  const others = view.items.filter((i) => i.id !== item.id && i.state !== "failed").length;
  const ahead = item.state === "waiting" ? view.items.filter((i) => i.state === "building").length + view.items.slice(0, view.items.indexOf(item)).filter((i) => i.state === "waiting").length : 0;
  const title =
    item.state === "building"
      ? "Building a queued lesson"
      : item.state === "ready"
        ? "Your queued lesson is ready"
        : item.state === "failed"
          ? "Couldn't build a queued lesson"
          : "Lesson queued";
  return (
    <div className={`toast queue-toast${item.state === "failed" ? " failed" : ""}`} role="status">
      <div className="toast-text">
        <strong>{title}</strong>
        <span className="muted toast-what" title={`${item.conceptTitle}: ${item.goalStatement}`}>
          {item.conceptTitle}
          {learners.length > 1 && ` · for ${item.learnerName ?? "you"}`}
        </span>
        {item.state !== "ready" && <span className={item.state === "failed" ? "error-text toast-error" : item.state === "building" ? "muted thinking" : "muted"} {...(item.state === "failed" ? { title: stateText(item, ahead) } : {})}>{view.held && item.state !== "failed" ? "Paused while you change models" : stateText(item, ahead)}</span>}
        {item.state === "ready" && !mine && <span className="hint">Show {item.learnerName ?? "that learner"} to start it.</span>}
        {others > 0 && <span className="hint">{others} more in the queue</span>}
        {error && <span className="error-text">{error}</span>}
      </div>
      <div className="toast-actions">
        {item.state === "ready" && mine && (
          <button type="button" className="btn small" onClick={() => onStart(item)}>
            Start
          </button>
        )}
        {item.state === "failed" && (
          <>
            <button type="button" className="btn secondary small" onClick={() => act(api.retryQueuedLesson(item.id))}>
              Try again
            </button>
            <ActionCost estimate={costs?.session} />
          </>
        )}
        {(item.state === "building" || item.state === "waiting") && (
          <button type="button" className="btn ghost small" onClick={() => act(api.unqueueLesson(item.id))}>
            Cancel
          </button>
        )}
        <button type="button" className="btn ghost small" onClick={onOpenQueue}>
          Queue
        </button>
        {(item.state === "ready" || item.state === "failed") && (
          <button type="button" className="btn ghost small" onClick={() => onDismiss(item)}>
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}
