import type { PlanView, Store } from "../state/store.ts";
import type { PlanProgress } from "./planner.ts";

/** How a build ended. */
export type BuildEnd =
  | { type: "done"; plan: PlanView }
  | { type: "error"; message: string; problems?: string[] }
  | { type: "cancelled" };
export type BuildEvent = { type: "progress"; progress: PlanProgress } | BuildEnd;
export type BuildListener = (e: BuildEvent) => void;

/** What a page that wasn't listening can still learn about a goal's build (after a reload). */
export interface BuildStatus {
  building: boolean;
  /** The latest stage of the build that's running. */
  progress: PlanProgress | null;
  /** How the last build ended, until the next one starts. Null: none is known (the gateway restarted, or never built). */
  last: { state: "done" } | { state: "cancelled" } | { state: "failed"; message: string; problems?: string[] } | null;
}

/**
 * Roadmap builds that belong to the gateway, not to the request that asked for them (D59): a page
 * that reloads or closes doesn't stop the planner, and can listen again when it's back. One build
 * per goal; only Cancel stops it.
 */
export class PlanBuilds {
  readonly #running = new Map<string, { listeners: Set<BuildListener>; abort: AbortController; progress: PlanProgress | null; promise: Promise<void> }>();
  readonly #last = new Map<string, NonNullable<BuildStatus["last"]>>();

  isBuilding(goalId: string): boolean {
    return this.#running.has(goalId);
  }

  status(goalId: string): BuildStatus {
    const running = this.#running.get(goalId);
    return { building: !!running, progress: running?.progress ?? null, last: running ? null : (this.#last.get(goalId) ?? null) };
  }

  /**
   * Listen to the goal's build, starting one with `start` when none is running. `start` never
   * throws: it returns how the build ended. Resolves when the build has ended (the listener has
   * been told by then).
   */
  build(goalId: string, listener: BuildListener, start: (signal: AbortSignal, onProgress: (p: PlanProgress) => void) => Promise<BuildEnd>): Promise<void> {
    const running = this.#running.get(goalId);
    if (running) {
      running.listeners.add(listener);
      // Joining late: say where it is now.
      if (running.progress) listener({ type: "progress", progress: running.progress });
      return running.promise;
    }
    this.#last.delete(goalId);
    const listeners = new Set<BuildListener>([listener]);
    const abort = new AbortController();
    const entry = { listeners, abort, progress: null as PlanProgress | null, promise: Promise.resolve() };
    const emit = (e: BuildEvent) => {
      for (const l of [...listeners]) {
        try {
          l(e);
        } catch {
          // a listener whose page is gone
        }
      }
    };
    this.#running.set(goalId, entry);
    entry.promise = start(abort.signal, (p) => {
      entry.progress = p;
      emit({ type: "progress", progress: p });
    })
      .catch((err): BuildEnd => ({ type: "error", message: (err as Error).message }))
      .then((end) => {
        this.#running.delete(goalId);
        if (end.type === "done") this.#last.set(goalId, { state: "done" });
        else if (end.type === "cancelled") this.#last.set(goalId, { state: "cancelled" });
        else if (end.type === "error") this.#last.set(goalId, { state: "failed", message: end.message, ...(end.problems ? { problems: end.problems } : {}) });
        emit(end);
      });
    return entry.promise;
  }

  /** Cancelled, and still winding down. */
  isStopping(goalId: string): boolean {
    return this.#running.get(goalId)?.abort.signal.aborted ?? false;
  }

  /** Stop listening (the page went away). The build goes on. */
  leave(goalId: string, listener: BuildListener): void {
    this.#running.get(goalId)?.listeners.delete(listener);
  }

  /** Stop the goal's build: its model call is aborted and nothing is saved. */
  cancel(goalId: string): boolean {
    const running = this.#running.get(goalId);
    if (!running) return false;
    running.abort.abort();
    return true;
  }

  /** The goals whose roadmap is being built now. */
  building(): string[] {
    return [...this.#running].filter(([, r]) => !r.abort.signal.aborted).map(([id]) => id);
  }

  /** Stop every build (the models were changed: D107). */
  cancelAll(): number {
    for (const r of this.#running.values()) r.abort.abort();
    return this.#running.size;
  }

  /** Resolves once any build for the goal has ended. */
  async settled(goalId: string): Promise<void> {
    await this.#running.get(goalId)?.promise;
  }
}

/** Each store's roadmap builds: they outlive the request that started them (D59). */
const buildsByStore = new WeakMap<Store, PlanBuilds>();
export function planBuildsFor(store: Store): PlanBuilds {
  let b = buildsByStore.get(store);
  if (!b) buildsByStore.set(store, (b = new PlanBuilds()));
  return b;
}
