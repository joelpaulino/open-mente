import { sourcesFor, sourcesPrompt, sourceTextsFor, type LessonSource } from "../library/library.ts";
import { tutorBrief } from "../standing/transcript.ts";
import type { Config } from "../config.ts";
import { loadConfig } from "../config.ts";
import { CancelledError, type ModelTarget, type Streamer } from "../models/runtime.ts";
import { generateItems } from "../packs/generate.ts";
import { packFor } from "../packs/registry.ts";
import type { ConceptView, SessionRow, Store } from "../state/store.ts";
import type { Verifier } from "../verify/verifier.ts";
import type { ArtLibrary } from "../art/library.ts";
import { buildBlueprint, inputsHash, type Blueprint } from "./blueprint.ts";
import { generateLesson, type VerifiedLesson } from "./lesson.ts";
import { withUsage } from "../usage/scope.ts";

export type PrepareProgress =
  | { stage: "planning" }
  | { stage: "lesson" }
  | { stage: "practice"; detail?: string }
  | { stage: "ready" };

export interface SessionAssets {
  lesson: VerifiedLesson | null;
  itemIds: string[];
  /** Problems from an earlier concept, mixed in for retrieval practice (interleaving). */
  reviewItemIds?: string[];
  /** Which earlier concept they're from. */
  reviewConcept?: { id: string; title: string } | null;
  models: { lesson?: string | null; practice?: string | null };
  rejectedPractice: number;
  /** The learner's own sources for the focus concept (N1), as the lesson was told about them. */
  sources?: SessionSource[];
  /** The source this session assigned as its reading, in place of a model-written lesson (N1). */
  reading?: SessionSource | null;
}

/** A library source as a session shows it (the pasted text stays in the library). */
export type SessionSource = Omit<LessonSource, "excerpt">;
const forSession = ({ excerpt: _excerpt, ...s }: LessonSource): SessionSource => s;

export interface PreparerDeps {
  store: Store;
  streamer: Streamer;
  verifier?: Verifier | undefined;
  /** Artworks for visual-art practice. */
  art?: ArtLibrary | undefined;
  home: string;
  now?: () => Date;
  resolve?: (ref: string, config: Config) => Promise<ModelTarget>;
}

/**
 * The concept to interleave: one already studied (mastered or in progress, with evidence), with a
 * practice pack, that isn't today's focus, practiced longest ago.
 */
export function interleaveCandidate(store: Store, concepts: ConceptView[], focusId: string): ConceptView | null {
  const studied = concepts.filter((c) => c.id !== focusId && c.mastery.evidenceCount > 0 && (c.status === "mastered" || c.status === "in_progress") && packFor(c));
  if (studied.length === 0) return null;
  const last = new Map(
    store.db
      .all<{ concept_id: string; ts: string }>(`SELECT concept_id, MAX(ts) AS ts FROM evidence WHERE concept_id IN (${studied.map(() => "?").join(",")}) GROUP BY concept_id`, ...studied.map((c) => c.id))
      .map((r) => [r.concept_id, r.ts]),
  );
  return [...studied].sort((a, b) => (last.get(a.id) ?? "").localeCompare(last.get(b.id) ?? ""))[0] ?? null;
}

/** Difficulty follows mastery: routine until it's half there, challenging near mastery. */
function difficultyFor(estimate: number | null): number {
  if (estimate === null || estimate < 0.5) return 1;
  return estimate < 0.8 ? 2 : 3;
}

/**
 * Builds study sessions ahead of time (DESIGN §8.4). One preparation per goal at a time: a
 * background tick and a learner clicking "Start session" share the same in-flight work.
 */
export class SessionPreparer {
  readonly #deps: PreparerDeps;
  readonly #inflight = new Map<string, { promise: Promise<SessionRow>; listeners: Set<(p: PrepareProgress) => void>; abort: AbortController; chosenId: string | null }>();

  constructor(deps: PreparerDeps) {
    this.#deps = deps;
  }

  #now(): Date {
    return this.#deps.now?.() ?? new Date();
  }

  isPreparing(goalId: string): boolean {
    return this.#inflight.has(goalId);
  }

  /** Is this prepared session still right for the learner's current state? */
  isFresh(session: SessionRow): boolean {
    // A session on a concept the learner picked stays about that concept.
    const prepared = session.blueprint as Blueprint;
    const bp = buildBlueprint(this.#deps.store, session.goalId, this.#now(), prepared.chosen ? prepared.focus?.conceptId : null);
    return inputsHash(this.#deps.store, bp) === session.inputsHash;
  }

  /**
   * Return a fresh ready/active session, preparing (or re-preparing a stale one) if needed.
   * With `regenerate`, throw away the current unfinished session (even an active one) and make a new one.
   */
  async ensure(goalId: string, onProgress?: (p: PrepareProgress) => void, regenerate = false, chosenId: string | null = null): Promise<SessionRow> {
    const current = this.#deps.store.currentSession(goalId);
    if (chosenId) {
      // "Study" a concept: keep a session already about it, else replace whatever is unfinished.
      const focus = (current?.blueprint as Blueprint | undefined)?.focus?.conceptId;
      if (current && focus === chosenId && (current.status === "active" || (current.status === "ready" && this.isFresh(current)))) return current;
      // Already being made for this concept (a second click, a remount): join it, with progress.
      if (this.#inflight.get(goalId)?.chosenId === chosenId) return this.prepare(goalId, onProgress, chosenId);
      if (this.#inflight.has(goalId)) this.cancel(goalId);
      await this.#inflight.get(goalId)?.promise.catch(() => {});
      const now = this.#deps.store.currentSession(goalId);
      if (now?.status === "ready" && (now.blueprint as Blueprint | undefined)?.focus?.conceptId === chosenId && this.isFresh(now)) return now;
      if (now && now.status !== "done" && (now.blueprint as Blueprint | undefined)?.focus?.conceptId !== chosenId) {
        this.#deps.store.updateSession(now.id, { status: "discarded" });
      }
      return this.prepare(goalId, onProgress, chosenId);
    }
    if (regenerate) {
      if (this.#inflight.has(goalId)) this.cancel(goalId);
      // Let a cancelled run record its "discarded" status before replacing it.
      await this.#inflight.get(goalId)?.promise.catch(() => {});
      if (current && current.status !== "done") this.#deps.store.updateSession(current.id, { status: "discarded" });
      return this.prepare(goalId, onProgress);
    }
    if (current?.status === "active") return current;
    if (current?.status === "ready" && this.isFresh(current)) return current;
    const prepared = await this.prepare(goalId, onProgress);
    // Joining a preparation that started earlier (e.g. the background scheduler's) can return a
    // session that went out of date while it was being made (the learner answered something
    // meanwhile). Make a fresh one rather than hand back a session that can't be started.
    if (prepared.status === "ready" && !this.isFresh(prepared)) return this.prepare(goalId, onProgress);
    return prepared;
  }

  /** Stop an in-flight preparation: model calls are aborted and the half-made session discarded. */
  cancel(goalId: string): boolean {
    const running = this.#inflight.get(goalId);
    if (!running) return false;
    running.abort.abort();
    return true;
  }

  /** Resolves once any in-flight preparation for the goal has finished (or been cancelled). */
  async settled(goalId: string): Promise<void> {
    await this.#inflight.get(goalId)?.promise.catch(() => {});
  }

  prepare(goalId: string, onProgress?: (p: PrepareProgress) => void, chosenId: string | null = null): Promise<SessionRow> {
    const running = this.#inflight.get(goalId);
    if (running) {
      if (onProgress) running.listeners.add(onProgress);
      return running.promise;
    }
    const listeners = new Set<(p: PrepareProgress) => void>(onProgress ? [onProgress] : []);
    const emit = (p: PrepareProgress) => listeners.forEach((l) => l(p));
    const abort = new AbortController();
    const promise = this.#run(goalId, emit, abort.signal, chosenId).finally(() => this.#inflight.delete(goalId));
    this.#inflight.set(goalId, { promise, listeners, abort, chosenId });
    return promise;
  }

  async #run(goalId: string, emit: (p: PrepareProgress) => void, signal: AbortSignal, chosenId: string | null): Promise<SessionRow> {
    const { store, home } = this.#deps;
    emit({ stage: "planning" });
    const config = await loadConfig(home);
    if (!config.models.primary) throw new Error("Connect a model first.");
    const blueprint: Blueprint = buildBlueprint(store, goalId, this.#now(), chosenId);
    const hash = inputsHash(store, blueprint);
    store.discardUnstartedSessions(goalId);
    const id = store.createSession(goalId, hash, blueprint);
    const llm = { streamer: this.#deps.streamer, config, signal, ...(this.#deps.resolve ? { resolve: this.#deps.resolve } : {}) };

    // Every model call below is billed to this goal and session (usage ledger).
    return withUsage({ goalId, sessionId: id }, () => this.#fill(id, goalId, blueprint, llm, emit, signal));
  }

  async #fill(
    id: string,
    goalId: string,
    blueprint: Blueprint,
    llm: { streamer: Streamer; config: Config; signal: AbortSignal; resolve?: (ref: string, config: Config) => Promise<ModelTarget> },
    emit: (p: PrepareProgress) => void,
    signal: AbortSignal,
  ): Promise<SessionRow> {
    const { store } = this.#deps;
    const stopIfCancelled = () => {
      if (signal.aborted) throw new CancelledError();
    };
    try {
      const assets: SessionAssets = { lesson: null, itemIds: [], models: {}, rejectedPractice: 0 };
      if (blueprint.focus) {
        const goal = store.getGoal(goalId);
        const concepts = store.concepts(goalId);
        const concept = concepts.find((c) => c.id === blueprint.focus!.conceptId)!;
        stopIfCancelled();
        emit({ stage: "lesson" });
        const own = sourcesFor(store, concept.id);
        assets.sources = own.sources.map(forSession);
        assets.reading = own.reading ? forSession(own.reading) : null;
        const { lesson, model } = await generateLesson({ ...llm, ...(this.#deps.verifier ? { verifier: this.#deps.verifier } : {}) }, goal, concept, {
          minutes: blueprint.plan.learnMin,
          remediation: blueprint.remediation,
          refresh: blueprint.refresh ?? false,
          prereqTitles: concept.prereqs.map((p) => concepts.find((c) => c.id === p)?.title ?? "").filter(Boolean),
          brief: tutorBrief(store, goal, concept.id),
          sources: sourcesPrompt(own),
        });
        stopIfCancelled();
        assets.lesson = lesson;
        assets.models.lesson = model;

        const pack = packFor(concept);
        if (blueprint.practiceCount > 0 && pack && (!pack.needsVerifier || this.#deps.verifier)) {
          emit({ stage: "practice" });
          const r = await generateItems(
            pack,
            { ...llm, verifier: this.#deps.verifier, art: this.#deps.art, goal, sourceTexts: sourceTextsFor(store, concept.id) },
            {
              concept,
              count: blueprint.practiceCount,
              difficulty: difficultyFor(concept.mastery.estimate),
              avoid: store.items(concept.id).map((i) => String((i.body as { prompt?: string }).prompt ?? "")),
              onProgress: (p) => p.stage === "verifying" && emit({ stage: "practice", detail: `checking ${p.checked} of ${p.total}` }),
            },
          );
          stopIfCancelled();
          assets.itemIds = r.items.map((item) => store.addItem(concept.id, pack.id, item.type, item, item.difficulty, r.model));
          assets.models.practice = r.model;
          assets.rejectedPractice = r.rejected.length;

          // Interleaving: two problems on the earlier concept practiced longest ago, so older
          // material gets retrieved, not just recognised on a flashcard.
          const earlier = interleaveCandidate(store, concepts, concept.id);
          const earlierPack = earlier ? packFor(earlier) : undefined;
          if (earlier && earlierPack && (!earlierPack.needsVerifier || this.#deps.verifier) && (earlierPack.minutesPerItem ?? 5) < 10) {
            emit({ stage: "practice", detail: `a review of ${earlier.title}` });
            const rr = await generateItems(
              earlierPack,
              { ...llm, verifier: this.#deps.verifier, art: this.#deps.art, goal, sourceTexts: sourceTextsFor(store, earlier.id) },
              { concept: earlier, count: 2, difficulty: difficultyFor(earlier.mastery.estimate), avoid: store.items(earlier.id).map((i) => String((i.body as { prompt?: string }).prompt ?? "")), maxRounds: 1 },
            ).catch(() => null);
            stopIfCancelled();
            if (rr?.items.length) {
              assets.reviewItemIds = rr.items.map((item) => store.addItem(earlier.id, earlierPack.id, item.type, item, item.difficulty, rr.model));
              assets.reviewConcept = { id: earlier.id, title: earlier.title };
            }
          }
        }
      }
      const done = store.updateSession(id, { status: "ready", assets, preparedAt: true });
      emit({ stage: "ready" });
      return done;
    } catch (err) {
      if (signal.aborted || err instanceof CancelledError) {
        store.updateSession(id, { status: "discarded", error: "Cancelled." });
        throw new CancelledError();
      }
      store.updateSession(id, { status: "failed", error: (err as Error).message });
      throw err;
    }
  }
}
