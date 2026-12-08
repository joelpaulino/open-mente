import { CancelledError, ModelCallError } from "../models/runtime.ts";
import { friendlyModelError } from "../api/setup.ts";
import type { QueueRow, Store } from "../state/store.ts";
import type { PrepareProgress, SessionPreparer } from "./prepare.ts";

/** How long a hold lasts unless the page holding it says again that it still is (it says so every 20 s). */
const HOLD_MS = 60_000;

export interface LessonQueueView {
  items: QueueRow[];
  /** Paused while the learner changes models; it goes on when they are done. */
  held: boolean;
}

/**
 * The lesson queue (QU1): lessons the learner asked to have built, built one after another on the gateway,
 * whatever page the app shows and whichever learner it shows. Kept in the database, so it carries on after
 * the app is closed and opened again. Each lesson is built onto the shelf (`SessionPreparer.build`) and waits
 * there until it is started.
 *
 * The only thing that pauses it is changing models: the page holds it while the model settings are open
 * (a hold that lapses on its own if the page goes away), and the lesson being built then is stopped and built
 * again, with the new model, once the hold is let go.
 */
export class LessonQueue {
  readonly #store: Store;
  readonly #preparer: SessionPreparer;
  #running: { id: string; abort: AbortController; why: "held" | "removed" | null } | null = null;
  #heldUntil = 0;
  #wake: ReturnType<typeof setTimeout> | null = null;
  #idle: Promise<void> = Promise.resolve();
  #now: () => number;

  constructor(store: Store, preparer: SessionPreparer, now: () => number = Date.now) {
    this.#store = store;
    this.#preparer = preparer;
    this.#now = now;
  }

  /** Pick up where the queue was when the app last stopped. */
  start(): void {
    this.#store.tidyLessonQueue(true);
    this.#kick();
  }

  view(): LessonQueueView {
    this.#store.tidyLessonQueue();
    return { items: this.#store.lessonQueue(), held: this.held() };
  }

  held(): boolean {
    return this.#now() < this.#heldUntil;
  }

  add(goalId: string, conceptId: string, context: string | null): QueueRow {
    this.#store.tidyLessonQueue();
    // The same lesson asked for twice is one lesson: the first stays where it is.
    const same = this.#store.lessonQueue().find((q) => q.goalId === goalId && q.conceptId === conceptId && (q.context ?? null) === context);
    if (same) return same;
    const row = this.#store.enqueueLesson(goalId, conceptId, context);
    this.#kick();
    return row;
  }

  remove(id: string): void {
    this.#store.queueItem(id);
    if (this.#running?.id === id) {
      this.#running.why = "removed";
      this.#running.abort.abort();
    }
    this.#store.dequeueLesson(id);
  }

  retry(id: string): QueueRow {
    const row = this.#store.queueItem(id);
    if (row.state === "failed") this.#store.updateQueueItem(id, { state: "waiting", message: null, stage: null });
    this.#kick();
    return this.#store.queueItem(id);
  }

  move(id: string, by: -1 | 1): void {
    this.#store.queueItem(id);
    this.#store.moveQueueItem(id, by);
  }

  /**
   * Hold the queue while models are being changed (`on`), or let it go. A hold lapses after a minute unless it
   * is said again: a page that went away without letting go doesn't stop the queue for good.
   */
  hold(on: boolean): void {
    this.#heldUntil = on ? this.#now() + HOLD_MS : 0;
    if (on && this.#running && !this.#running.why) {
      this.#running.why = "held";
      this.#running.abort.abort();
    }
    if (this.#wake) clearTimeout(this.#wake);
    this.#wake = null;
    if (on) {
      this.#wake = setTimeout(() => this.#kick(), HOLD_MS + 50);
      this.#wake.unref?.();
    } else this.#kick();
  }

  /** Resolves once nothing is being built (for tests and shutdown). */
  async settled(): Promise<void> {
    let seen: Promise<void> | null = null;
    while (seen !== this.#idle) {
      seen = this.#idle;
      await seen;
    }
  }

  /** Build the next lesson that is waiting, unless one is being built or the queue is held. */
  #kick(): void {
    if (this.#running || this.held()) return;
    this.#store.tidyLessonQueue();
    const next = this.#store.lessonQueue().find((q) => q.state === "waiting");
    if (!next) return;
    const abort = new AbortController();
    this.#running = { id: next.id, abort, why: null };
    this.#idle = this.#build(next, abort).finally(() => {
      this.#running = null;
      this.#kick();
    });
  }

  async #build(item: QueueRow, abort: AbortController): Promise<void> {
    const store = this.#store;
    const gone = () => !store.lessonQueue().some((q) => q.id === item.id);
    store.updateQueueItem(item.id, { state: "building", stage: "planning", message: null });
    try {
      const session = await this.#preparer.build(item.goalId, item.conceptId, item.context, (p: PrepareProgress) => !gone() && store.updateQueueItem(item.id, { stage: p.stage }), abort.signal);
      if (gone()) {
        // Taken out of the queue just as it was finished: the lesson goes with it.
        store.updateSession(session.id, { status: "discarded" });
        return;
      }
      store.updateQueueItem(item.id, { state: "ready", stage: null, sessionId: session.id });
    } catch (err) {
      if (gone()) return;
      if (err instanceof CancelledError || abort.signal.aborted) {
        // Stopped for a change of models: built again, from the start, when the change is done.
        store.updateQueueItem(item.id, { state: "waiting", stage: null });
        return;
      }
      const message = err instanceof ModelCallError ? friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") : (err as Error).message;
      store.updateQueueItem(item.id, { state: "failed", stage: null, message });
    }
  }
}
