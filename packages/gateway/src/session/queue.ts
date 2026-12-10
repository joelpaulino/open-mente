import { CancelledError, ModelCallError } from "../models/runtime.ts";
import { friendlyModelError } from "../api/setup.ts";
import { StateError, type QueueRow, type Store } from "../state/store.ts";
import type { Blueprint } from "./blueprint.ts";
import type { PrepareProgress, SessionPreparer } from "./prepare.ts";

/** How long a hold lasts unless the page holding it says again that it still is (it says so every 20 s). */
const HOLD_MS = 60_000;
/** The most lessons the queue holds at once: waiting, being built, built and not started, or failed. */
export const QUEUE_MAX = 5;
/** How long the queue rests after one lesson before it starts building the next. */
const GAP_MS = 5000;

export interface LessonQueueView {
  items: QueueRow[];
  /** Paused while the learner changes models; it goes on when they are done. */
  held: boolean;
}

/** Why a lesson can't be made about this concept now, or null when it can (the checks "Study" makes). */
export type Studyable = (goalId: string, conceptId: string) => string | null;

/**
 * The lesson queue (QU1): lessons the learner asked to have built, built one after another on the gateway,
 * whatever page the app shows and whichever learner it shows. Kept in the database, so it carries on after
 * the app is closed and opened again. Each lesson is built onto the shelf (`SessionPreparer.build`) and waits
 * there until it is started.
 *
 * The only thing that pauses it is changing models: the page holds it while the model settings are open (a hold
 * that lapses on its own if the page goes away), and nothing new starts while it is held. Changing the models
 * cancels the lesson being built (D107): it goes back to wait, and is built with the new models once the hold is
 * let go.
 */
export class LessonQueue {
  readonly #store: Store;
  readonly #preparer: SessionPreparer;
  readonly #studyable: Studyable;
  #running: { id: string; abort: AbortController; why: "models" | "removed" | null } | null = null;
  #heldUntil = 0;
  #wake: ReturnType<typeof setTimeout> | null = null;
  readonly #gapMs: number;
  /** No lesson starts before this time: the rest after the last one. */
  #restUntil = 0;
  #rest: ReturnType<typeof setTimeout> | null = null;
  #idle: Promise<void> = Promise.resolve();
  #now: () => number;

  constructor(store: Store, preparer: SessionPreparer, opts: { studyable: Studyable; now?: () => number; gapMs?: number }) {
    this.#store = store;
    this.#preparer = preparer;
    this.#studyable = opts.studyable;
    this.#now = opts.now ?? Date.now;
    this.#gapMs = opts.gapMs ?? GAP_MS;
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
    // The same lesson asked for twice is one lesson: the first stays where it is (one that failed is tried again).
    const same = this.#store.lessonQueue().find((q) => q.goalId === goalId && q.conceptId === conceptId && (q.context ?? null) === context);
    if (same && same.state !== "failed") return same;
    // A lesson on it is ready (or under way) already: that one is what to open.
    const already = this.#alreadyThere(goalId, conceptId, context);
    if (already) throw new StateError("conflict", already);
    if (same) return this.retry(same.id);
    if (this.#store.lessonQueue().length >= QUEUE_MAX) throw new StateError("conflict", `The queue holds ${QUEUE_MAX} lessons at most: start or remove one first.`);
    const row = this.#store.enqueueLesson(goalId, conceptId, context);
    this.#kick();
    return row;
  }

  /** Why this lesson needn't be built: one on the concept (with this focus) is ready or under way already. */
  #alreadyThere(goalId: string, conceptId: string, context: string | null): string | null {
    // Set aside when another lesson was opened (PK1): its row goes back to it.
    const parked = this.#preparer.parked(goalId).find((p) => (p.blueprint as Blueprint).focus?.conceptId === conceptId && (context === null || ((p.blueprint as Blueprint).context ?? null) === context));
    if (parked) return `A lesson on "${(parked.blueprint as Blueprint).focus!.title}" is ${parked.status === "active" ? "under way" : "ready"} already: ${parked.status === "active" ? "Continue" : "Start"} it.`;
    const current = this.#store.currentSession(goalId);
    const bp = current?.blueprint as Blueprint | undefined;
    const fresh = current?.status === "active" || (current?.status === "ready" && this.#preparer.isFresh(current));
    if (!current || !fresh || bp?.focus?.conceptId !== conceptId || (bp.context ?? null) !== context) return null;
    return `A lesson on "${bp.focus.title}" is ${current.status === "active" ? "under way" : "ready"} already: Start it.`;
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
    if (this.#wake) clearTimeout(this.#wake);
    this.#wake = null;
    if (on) {
      this.#wake = setTimeout(() => this.#kick(), HOLD_MS + 50);
      this.#wake.unref?.();
    } else this.#kick();
  }

  /** The models were changed: the lesson being built with the old ones is cancelled, and waits to be built again. */
  modelsChanged(): void {
    if (this.#running && !this.#running.why) {
      this.#running.why = "models";
      this.#running.abort.abort();
    }
  }

  /** The lesson being built now, if any. */
  building(): QueueRow | null {
    if (!this.#running || this.#running.abort.signal.aborted) return null;
    return this.#store.lessonQueue().find((q) => q.id === this.#running!.id) ?? null;
  }

  /** Resolves once nothing is being built (for tests and shutdown). */
  async settled(): Promise<void> {
    let seen: Promise<void> | null = null;
    while (seen !== this.#idle) {
      seen = this.#idle;
      await seen;
    }
  }

  /** Build the next lesson that is waiting, unless one is being built, the queue is resting or it is held. */
  #kick(): void {
    if (this.#running || this.held()) return;
    // Never longer than the gap, even if the clock was set back during it.
    const rest = Math.min(this.#restUntil - this.#now(), this.#gapMs);
    if (rest > 0) {
      if (!this.#rest) {
        this.#rest = setTimeout(() => {
          this.#rest = null;
          this.#kick();
        }, rest);
        this.#rest.unref?.();
      }
      return;
    }
    this.#store.tidyLessonQueue();
    const next = this.#store.lessonQueue().find((q) => q.state === "waiting");
    if (!next) return;
    const abort = new AbortController();
    this.#running = { id: next.id, abort, why: null };
    this.#idle = this.#build(next, abort).finally(() => {
      this.#running = null;
      this.#restUntil = this.#now() + this.#gapMs;
      this.#kick();
    });
  }

  async #build(item: QueueRow, abort: AbortController): Promise<void> {
    const store = this.#store;
    const gone = () => !store.queueItemExists(item.id);
    // Still something a lesson can be made about: it may have become a big topic, been broken down or linked since.
    // (Or studied another way since it was queued: then there is nothing to build.)
    const why = this.#studyable(item.goalId, item.conceptId) ?? this.#alreadyThere(item.goalId, item.conceptId, item.context);
    if (why) return void store.updateQueueItem(item.id, { state: "failed", stage: null, message: why });
    store.updateQueueItem(item.id, { state: "building", stage: "planning", message: null });
    try {
      const session = await this.#preparer.build(item.goalId, item.conceptId, item.context, (p: PrepareProgress) => !gone() && store.updateQueueItem(item.id, { stage: p.stage }), abort.signal);
      if (gone()) {
        // Taken out of the queue just as it was finished: the lesson goes with it.
        store.updateSession(session.id, { status: "discarded" });
        return;
      }
      if ((session.blueprint as Blueprint).focus?.conceptId !== item.conceptId) {
        store.updateSession(session.id, { status: "discarded" });
        return void store.updateQueueItem(item.id, { state: "failed", stage: null, message: "A lesson can't be made about this concept now." });
      }
      store.updateQueueItem(item.id, { state: "ready", stage: null, sessionId: session.id });
    } catch (err) {
      if (gone()) return;
      if (err instanceof CancelledError || abort.signal.aborted) {
        // Stopped because the models changed: built again, from the start, with the new ones.
        store.updateQueueItem(item.id, { state: "waiting", stage: null });
        return;
      }
      const message = err instanceof ModelCallError ? friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") : (err as Error).message;
      store.updateQueueItem(item.id, { state: "failed", stage: null, message });
    }
  }
}
