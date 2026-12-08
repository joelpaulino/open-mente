import { Cron } from "croner";
import { CancelledError } from "../models/runtime.ts";
import type { Store } from "../state/store.ts";
import { nextSlot } from "./blueprint.ts";
import type { SessionPreparer } from "./prepare.ts";
import { withUsage } from "../usage/scope.ts";

/** How far ahead of a study time the next session is prepared. */
export const PREPARE_AHEAD_MS = 24 * 3600_000;

/**
 * Background preparation (DESIGN §8.4 step 1): every 15 minutes, make sure each active goal with
 * a roadmap has a fresh session ready before its next study time. After a session ends, the next
 * one is prepared right away.
 */
export class SessionScheduler {
  readonly #store: Store;
  readonly #preparer: SessionPreparer;
  readonly #now: () => Date;
  #cron: Cron | null = null;

  readonly #allowed: () => boolean | Promise<boolean>;

  /**
   * `allowed` is asked before each background preparation: false when the learner turned
   * prepare-ahead off or the monthly budget is reached (DESIGN §13, D21).
   */
  constructor(store: Store, preparer: SessionPreparer, now: () => Date = () => new Date(), allowed: () => boolean | Promise<boolean> = () => true) {
    this.#store = store;
    this.#preparer = preparer;
    this.#now = now;
    this.#allowed = allowed;
  }

  start(): void {
    this.#cron = new Cron("*/15 * * * *", { protect: true }, () => this.tick());
    // First check shortly after launch, not during it.
    setTimeout(() => void this.tick(), 60_000).unref();
  }

  stop(): void {
    this.#cron?.stop();
  }

  /** Goals that need a session prepared now. Exposed for tests. */
  due(): string[] {
    const now = this.#now();
    // Each learner has their own study times (D99): lessons are prepared for whoever studies next, shown or not.
    const soon = new Set(
      this.#store
        .listLearners()
        .filter((l) => {
          const slot = nextSlot(l, now);
          return slot && new Date(slot.start).getTime() - now.getTime() <= PREPARE_AHEAD_MS;
        })
        .map((l) => l.id),
    );
    if (!soon.size) return [];
    return this.#store
      .allGoals()
      .filter((g) => soon.has(g.learnerId))
      // A research space is read, not studied in sessions (D66): a path left from its first design isn't prepared.
      .filter((g) => g.status === "active" && !g.space && this.#store.concepts(g.id).length > 0 && !this.#preparer.isPreparing(g.id))
      .filter((g) => {
        const s = this.#store.currentSession(g.id);
        // The next lesson is waiting in the lesson queue (QU1): nothing to prepare ahead.
        if ((!s || (s.status === "ready" && !this.#preparer.isFresh(s))) && this.#preparer.shelvedNext?.(g.id)) return false;
        if (!s) return true;
        if (s.status === "active" || s.status === "preparing") return false;
        if (s.status === "failed") return now.getTime() - new Date(s.createdAt).getTime() > 3600_000; // retry hourly
        return !this.#preparer.isFresh(s);
      })
      .map((g) => g.id);
  }

  async tick(): Promise<void> {
    for (const goalId of this.due()) {
      try {
        // Checked per goal: an earlier preparation in this tick may have used up the budget.
        if (!(await this.#allowed())) return;
        // Background preparation: the ledger marks these calls as not started by the learner.
        await withUsage({ background: true }, () => this.#preparer.prepare(goalId));
      } catch (err) {
        if (!(err instanceof CancelledError)) console.error(`[scheduler] couldn't prepare a session for ${goalId}: ${(err as Error).message}`);
      }
    }
  }

  /** Prepare the next session for a goal soon (after a session ends). */
  kick(goalId: string): void {
    setTimeout(async () => {
      try {
        if (!(await this.#allowed())) return;
        if (!this.#store.currentSession(goalId) && this.#preparer.shelvedNext?.(goalId)) return; // waiting in the lesson queue (QU1)
        await withUsage({ background: true }, () => this.#preparer.prepare(goalId));
      } catch (err) {
        if (!(err instanceof CancelledError)) console.error(`[scheduler] ${(err as Error).message}`);
      }
    }, 1000).unref();
  }
}
