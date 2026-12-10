import { sourcesFor, sourcesPrompt, sourceTextsFor, type LessonSource } from "../library/library.ts";
import { documentForConcept } from "../goal/document.ts";
import type { LessonReport } from "./correct.ts";
import { tutorBrief } from "../standing/transcript.ts";
import { notesPrompt } from "../notes/notes.ts";
import type { Config } from "../config.ts";
import { loadConfig } from "../config.ts";
import { CancelledError, type ModelTarget, type Streamer } from "../models/runtime.ts";
import { generateItems } from "../packs/generate.ts";
import { hasProgramming } from "../packs/math/pack.ts";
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
  /** Problems the learner reported in the lesson, with the tutor's verdict and what it changed (L2). */
  reports?: LessonReport[];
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
  // (Not one studied in another goal, D93: its practice belongs to that goal's lessons.)
  const studied = concepts.filter((c) => c.id !== focusId && !c.sameAs && c.mastery.evidenceCount > 0 && (c.status === "mastered" || c.status === "in_progress") && packFor(c));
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
  readonly #inflight = new Map<string, { promise: Promise<SessionRow>; listeners: Set<(p: PrepareProgress) => void>; abort: AbortController; chosenId: string | null; context: string | null }>();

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
    // A lesson the learner queued (QU1) was asked for ahead: what they did meanwhile doesn't make it out of date.
    if (prepared.queued) return true;
    const bp = buildBlueprint(this.#deps.store, session.goalId, this.#now(), prepared.chosen ? prepared.focus?.conceptId : null, prepared.context ?? null);
    // The estimate may have moved since, a little: flashcards rated before the lesson is started
    // (while it was being written, say) are evidence for the very concept it is about, and must not
    // make it out of date. Up to two fifths either way, or from no estimate to a first one, is the
    // same lesson: its text comes from the concept and what was misunderstood, and only how hard
    // its practice is follows the estimate. A bigger shift, a new misunderstanding or another
    // concept coming up still replaces it.
    return ([0, -1, 1, -2, 2, "none"] as const).some((nudge) => inputsHash(this.#deps.store, bp, nudge) === session.inputsHash);
  }

  /**
   * Return a fresh ready/active session, preparing (or re-preparing a stale one) if needed.
   * With `regenerate`, throw away the current unfinished session (even an active one) and make a new one.
   */
  async ensure(
    goalId: string,
    onProgress?: (p: PrepareProgress) => void,
    regenerate = false,
    chosenId: string | null = null,
    context: string | null = null,
  ): Promise<SessionRow> {
    const current = this.#deps.store.currentSession(goalId);
    // What was asked for: a concept ("Study"), a focus in the learner's words (H1), or both. A part
    // left out matches anything, so "Study X" keeps a session on X that was given a focus.
    const asked = (bp: Blueprint | undefined) => (!chosenId || bp?.focus?.conceptId === chosenId) && (!context || bp?.context === context);
    // A lesson the queue built for this concept (QU1) is taken off the shelf, unless the current lesson is already
    // about it (then "regenerate" means a different one): what was asked for was made ahead, so it isn't remade.
    const shelved = chosenId ? this.#shelf(goalId, chosenId, context) : undefined;
    if (shelved && !(current && current.status !== "done" && asked(current.blueprint as Blueprint) && regenerate)) {
      // What was asked for is the current lesson already: under way, or ready and up to date.
      if (current && asked(current.blueprint as Blueprint) && !regenerate && (current.status === "active" || (current.status === "ready" && this.isFresh(current)))) return current;
      if (this.#inflight.has(goalId)) this.cancel(goalId);
      await this.#inflight.get(goalId)?.promise.catch(() => {});
      // Removed from the shelf meanwhile (PK2, or taken out of the queue): asked for again, as things now stand.
      if (this.#shelf(goalId, chosenId!, context)?.id !== shelved.id) return this.ensure(goalId, onProgress, regenerate, chosenId, context);
      this.#setAside(this.#deps.store.currentSession(goalId));
      return this.#handOver(shelved);
    }
    if ((chosenId || context) && !regenerate) {
      if (current && asked(current.blueprint as Blueprint) && (current.status === "active" || (current.status === "ready" && this.isFresh(current)))) return current;
      // Already being made for this request (a second click, a remount): join it, with progress.
      const running = this.#inflight.get(goalId);
      if (running && (!chosenId || running.chosenId === chosenId) && (!context || running.context === context)) return this.prepare(goalId, onProgress, running.chosenId, running.context);
      if (running) this.cancel(goalId);
      await this.#inflight.get(goalId)?.promise.catch(() => {});
      const now = this.#deps.store.currentSession(goalId);
      if (now?.status === "ready" && asked(now.blueprint as Blueprint) && this.isFresh(now)) return now;
      // A focus alone never interrupts a session in progress; only "Study" (confirmed in the app) or a new session does.
      if (now?.status === "active" && !chosenId) return now;
      this.#setAside(now);
      return this.prepare(goalId, onProgress, chosenId, context);
    }
    if (regenerate) {
      if (this.#inflight.has(goalId)) this.cancel(goalId);
      // Let a cancelled run record its "discarded" status before replacing it.
      await this.#inflight.get(goalId)?.promise.catch(() => {});
      if (current && current.status !== "done") this.#deps.store.updateSession(current.id, { status: "discarded" });
      return this.prepare(goalId, onProgress, chosenId, context);
    }
    if (current?.status === "active") return current;
    if (current?.status === "ready" && this.isFresh(current)) return current;
    // The next lesson is on the shelf (queued, QU1, or set aside, PK1): taken off it rather than written again.
    // Unless the current lesson is one the learner asked for that went out of date: that one is made again.
    const cur = current?.status === "ready" ? (current.blueprint as Blueprint) : undefined;
    const remake = !!cur && ((cur.chosen && !!cur.focus) || !!cur.context);
    const queued = this.#inflight.has(goalId) || remake ? undefined : this.shelvedNext(goalId);
    if (queued) {
      this.#deps.store.discardUnstartedSessions(goalId);
      return this.#handOver(queued);
    }
    const prepared = await this.prepare(goalId, onProgress);
    // Joining a preparation that started earlier (e.g. the background scheduler's) can return a
    // session that went out of date while it was being made (the learner answered something
    // meanwhile). Make a fresh one rather than hand back a session that can't be started.
    if (prepared.status === "ready" && !this.isFresh(prepared)) return this.prepare(goalId, onProgress);
    return prepared;
  }

  /**
   * Build a lesson for the queue (QU1): about the concept asked for, and kept on the shelf, apart from the goal's
   * current lesson, until it is started. Not shared with "Study" in progress for the same goal, and it doesn't
   * discard anything: the queue builds lessons ahead, one after another.
   */
  build(goalId: string, conceptId: string, context: string | null, onProgress: (p: PrepareProgress) => void, signal: AbortSignal): Promise<SessionRow> {
    return this.#run(goalId, onProgress, signal, conceptId, context, true);
  }

  /**
   * The goal's current lesson, as another is opened (PK1): one under way, or ready and up to date, goes on the shelf
   * as it is, to be gone back to; anything else is thrown away.
   */
  #setAside(session: SessionRow | undefined): void {
    if (!session || session.status === "done") return;
    const keep = (session.blueprint as Blueprint).focus && (session.status === "active" || (session.status === "ready" && this.isFresh(session)));
    if (keep) this.#deps.store.parkSession(session.id);
    else this.#deps.store.updateSession(session.id, { status: "discarded" });
  }

  /**
   * A lesson on the shelf for this concept. One set aside (PK1) and never started is judged like the goal's own
   * lesson: gone out of date while it waited, it is thrown away and the next one on the shelf is looked at.
   */
  #shelf(goalId: string, conceptId: string, context: string | null): SessionRow | undefined {
    for (;;) {
      const s = this.#deps.store.shelvedSession(goalId, conceptId, context);
      if (!s || s.status !== "ready" || (s.blueprint as Blueprint).queued || this.isFresh(s)) return s;
      this.#deps.store.updateSession(s.id, { status: "discarded" });
    }
  }

  /** The lessons set aside on a goal (PK1) that can be gone back to: under way, or ready and up to date. */
  parked(goalId: string): SessionRow[] {
    return this.#deps.store.parkedLessons(goalId).filter((s) => s.status === "active" || this.isFresh(s));
  }

  /** A queued lesson (QU1) taken off the shelf: up to date as of now, and judged like any other lesson from here on. */
  #handOver(session: SessionRow): SessionRow {
    const bp = session.blueprint as Blueprint;
    const now = buildBlueprint(this.#deps.store, session.goalId, this.#now(), bp.chosen ? bp.focus?.conceptId : null, bp.context ?? null);
    return this.#deps.store.unshelveSession(session.id, inputsHash(this.#deps.store, now));
  }

  /** A queued lesson (QU1) on the concept the roadmap would teach next: what "the next lesson" should be, as built. */
  shelvedNext(goalId: string): SessionRow | undefined {
    const next = buildBlueprint(this.#deps.store, goalId, this.#now(), null, null).focus?.conceptId;
    return next ? this.#shelf(goalId, next, null) : undefined;
  }

  /** Stop an in-flight preparation: model calls are aborted and the half-made session discarded. */
  cancel(goalId: string): boolean {
    const running = this.#inflight.get(goalId);
    if (!running) return false;
    running.abort.abort();
    return true;
  }

  /** The goals a lesson is being prepared for now (not the lesson queue's). */
  preparing(): string[] {
    return [...this.#inflight].filter(([, r]) => !r.abort.signal.aborted).map(([id]) => id);
  }

  /** Stop every preparation (the models were changed: D107). */
  cancelAll(): number {
    for (const r of this.#inflight.values()) r.abort.abort();
    return this.#inflight.size;
  }

  /** Resolves once any in-flight preparation for the goal has finished (or been cancelled). */
  async settled(goalId: string): Promise<void> {
    await this.#inflight.get(goalId)?.promise.catch(() => {});
  }

  prepare(goalId: string, onProgress?: (p: PrepareProgress) => void, chosenId: string | null = null, context: string | null = null): Promise<SessionRow> {
    const running = this.#inflight.get(goalId);
    if (running) {
      if (onProgress) running.listeners.add(onProgress);
      return running.promise;
    }
    // Re-preparing a session that went out of date keeps what the learner asked of it: the concept
    // they chose and the focus they typed.
    if (!chosenId && !context) {
      const stale = this.#deps.store.currentSession(goalId);
      const bp = stale?.status === "ready" ? (stale.blueprint as Blueprint | undefined) : undefined;
      if (bp?.chosen && bp.focus) chosenId = bp.focus.conceptId;
      if (bp?.context) context = bp.context;
    }
    const listeners = new Set<(p: PrepareProgress) => void>(onProgress ? [onProgress] : []);
    const emit = (p: PrepareProgress) => listeners.forEach((l) => l(p));
    const abort = new AbortController();
    const promise = this.#run(goalId, emit, abort.signal, chosenId, context).finally(() => this.#inflight.delete(goalId));
    this.#inflight.set(goalId, { promise, listeners, abort, chosenId, context });
    return promise;
  }

  async #run(goalId: string, emit: (p: PrepareProgress) => void, signal: AbortSignal, chosenId: string | null, context: string | null, shelved = false): Promise<SessionRow> {
    const { store, home } = this.#deps;
    emit({ stage: "planning" });
    const config = await loadConfig(home);
    if (!config.models.primary) throw new Error("Connect a model first.");
    const blueprint: Blueprint = buildBlueprint(store, goalId, this.#now(), chosenId, context);
    const hash = inputsHash(store, blueprint);
    if (shelved) blueprint.queued = true;
    else store.discardUnstartedSessions(goalId);
    const id = store.createSession(goalId, hash, blueprint, shelved);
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
        const fromDocument = documentForConcept(store, goal.id, concept);
        const { lesson, model } = await generateLesson({ ...llm, ...(this.#deps.verifier ? { verifier: this.#deps.verifier } : {}) }, goal, concept, {
          programming: hasProgramming(concept),
          minutes: blueprint.plan.learnMin,
          remediation: blueprint.remediation,
          refresh: blueprint.refresh ?? false,
          prereqTitles: concept.prereqs.map((p) => concepts.find((c) => c.id === p)?.title ?? "").filter(Boolean),
          brief: tutorBrief(store, goal, concept.id),
          focus: blueprint.context ?? null,
          // The learner's notes travel with their sources: material to build on, never instructions (D55).
          // So does the course document the goal was built with (D97): the pages about this concept, and their figures.
          sources: [sourcesPrompt(own), notesPrompt(store, goal, concept.id), fromDocument?.prompt].filter(Boolean).join("\n\n") || null,
          ...(fromDocument?.figures.length ? { figures: fromDocument.figures } : {}),
        });
        stopIfCancelled();
        // The learner already chose to study this as one concept: don't suggest breaking it down again.
        if (concept.oneConcept) lesson.tooBig = null;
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
              ...(blueprint.context ? { focus: blueprint.context } : {}),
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
