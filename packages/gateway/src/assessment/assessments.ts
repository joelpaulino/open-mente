import { sourceTextsFor } from "../library/library.ts";
import { randomUUID } from "node:crypto";
import type { ArtLibrary } from "../art/library.ts";
import type { Config } from "../config.ts";
import { CancelledError, type ModelTarget, type Streamer } from "../models/runtime.ts";
import { generateItems } from "../packs/generate.ts";
import { packFor } from "../packs/registry.ts";
import { itemWeight } from "../state/mastery.ts";
import { StateError, type ConceptView, type Goal, type Store } from "../state/store.ts";
import type { Verifier } from "../verify/verifier.ts";
import { withUsage } from "../usage/scope.ts";

/**
 * Assessments (M6, DESIGN §8.2 step 4 and §10): the starting-point check (placement) and checkpoint
 * exams per milestone. Questions come from the same packs as practice (proven before they're shown),
 * but exam rules apply while an assessment is open: one answer each, no hints, no solutions, no
 * feedback until it's finished. Results are computed by code.
 */
export type AssessmentKind = "diagnostic" | "checkpoint";
export type AssessmentStatus = "preparing" | "open" | "done" | "abandoned";

/**
 * Assessments ask for a pledge ("on my own, no notes or help") when the goal is strict or its
 * course forbids outside help (DESIGN §10–11).
 */
export const needsPledge = (goal: Goal) => goal.mode === "strict" || goal.integrity === "no_outside_help";

/** Pass mark for a checkpoint, and for placing out of a concept. */
export const PASS = 0.8;
/** At most this many concepts in one assessment. */
const MAX_CONCEPTS = 6;

export interface ConceptResult {
  conceptId: string;
  title: string;
  score: number;
  answered: number;
  total: number;
}

export interface AssessmentResult {
  concepts: ConceptResult[];
  /** Diagnostic: concepts placed out of (tested ones and their prerequisites). */
  placed: string[];
  /** Checkpoint: passed the milestone. */
  passed: boolean;
}

export interface AssessmentRow {
  id: string;
  goalId: string;
  kind: AssessmentKind;
  milestoneId: string | null;
  status: AssessmentStatus;
  conceptIds: string[];
  result: AssessmentResult | null;
  score: number | null;
  createdAt: string;
  finishedAt: string | null;
}

export type AssessmentProgress = { stage: "writing"; concept: string; done: number; total: number };

export interface AssessmentDeps {
  store: Store;
  streamer: Streamer;
  verifier?: Verifier | undefined;
  art?: ArtLibrary | undefined;
  resolve?: (ref: string, config: Config) => Promise<ModelTarget>;
  now?: () => Date;
}

type Row = { id: string; goal_id: string; kind: AssessmentKind; milestone_id: string | null; status: AssessmentStatus; concept_ids: string; result: string | null; score: number | null; created_at: string; finished_at: string | null };
const toRow = (r: Row): AssessmentRow => ({
  id: r.id, goalId: r.goal_id, kind: r.kind, milestoneId: r.milestone_id, status: r.status, conceptIds: JSON.parse(r.concept_ids) as string[],
  result: r.result ? (JSON.parse(r.result) as AssessmentResult) : null, score: r.score, createdAt: r.created_at, finishedAt: r.finished_at,
});

/** Spread `k` picks evenly over a list (first and last included). */
export function spread<T>(list: T[], k: number): T[] {
  if (list.length <= k) return list;
  return [...new Set(Array.from({ length: k }, (_, i) => Math.round((i * (list.length - 1)) / (k - 1))))].map((i) => list[i]!);
}

export class Assessments {
  readonly #d: AssessmentDeps;
  constructor(deps: AssessmentDeps) {
    this.#d = deps;
  }

  /** On startup: an assessment left "preparing" by a crash or quit is abandoned, so its questions don't stay hidden. */
  static recoverInterrupted(store: Store): number {
    return store.db.run("UPDATE assessments SET status = 'abandoned' WHERE status = 'preparing'").changes;
  }

  #now(): string {
    return (this.#d.now?.() ?? new Date()).toISOString();
  }

  get(id: string): AssessmentRow {
    const r = this.#d.store.db.get<Row>("SELECT * FROM assessments WHERE id = ?", id);
    if (!r) throw new StateError("not_found", "Assessment not found.");
    return toRow(r);
  }

  list(goalId: string): AssessmentRow[] {
    return this.#d.store.db.all<Row>("SELECT * FROM assessments WHERE goal_id = ? ORDER BY created_at DESC", goalId).map(toRow);
  }

  /**
   * Which concepts to test. Diagnostic: up to 6 not-yet-mastered concepts spread over the roadmap
   * (in learning order), so passing a later one places you past everything before it. Checkpoint:
   * the milestone's concepts. Only concepts with a practice pack can be tested.
   */
  pick(goal: Goal, kind: AssessmentKind, milestoneId: string | null): ConceptView[] {
    // Optional concepts (beyond a lowered target) aren't tested.
    // Nor are concepts with their own roadmap (H2): they're assessed there.
    const concepts = this.#d.store.concepts(goal.id).filter((c) => packFor(c) && !c.optional && !c.subgoal && !c.big && !c.sameAs);
    if (kind === "diagnostic") return spread(concepts.filter((c) => c.status !== "mastered"), MAX_CONCEPTS);
    const m = this.#d.store.milestones(goal.id).find((x) => x.id === milestoneId);
    if (!m) throw new StateError("not_found", "Milestone not found.");
    return spread(concepts.filter((c) => m.conceptIds.includes(c.id)), MAX_CONCEPTS);
  }

  /** Strict mode: a checkpoint is taken once its concepts are mastered. Relaxed: any time. */
  checkpointReady(goal: Goal, milestoneId: string): boolean {
    const m = this.#d.store.milestones(goal.id).find((x) => x.id === milestoneId);
    if (!m) return false;
    // Only what can be tested counts: a "general" concept can't hold a checkpoint shut.
    const concepts = this.#d.store.concepts(goal.id).filter((c) => m.conceptIds.includes(c.id) && packFor(c) && !c.optional);
    // Topics with their own roadmap aren't asked about here; with nothing else to ask, there's no checkpoint.
    if (concepts.every((c) => c.subgoal || c.big || c.sameAs)) return false;
    return goal.mode === "relaxed" || concepts.every((c) => c.status === "mastered");
  }

  /** Write the questions (one model call per concept) and open the assessment. */
  async create(
    goal: Goal,
    kind: AssessmentKind,
    milestoneId: string | null,
    config: Config,
    onProgress: (p: AssessmentProgress) => void = () => {},
    signal?: AbortSignal,
    pledged = false,
  ): Promise<AssessmentRow> {
    const { store } = this.#d;
    if (needsPledge(goal) && !pledged) throw new StateError("conflict", "Confirm you'll answer on your own before starting.");
    if (kind === "checkpoint" && (!milestoneId || !this.checkpointReady(goal, milestoneId))) {
      throw new StateError("conflict", "In strict mode, a checkpoint opens once every concept in its milestone is mastered.");
    }
    const concepts = this.pick(goal, kind, milestoneId);
    if (concepts.length === 0) throw new StateError("conflict", kind === "diagnostic" ? "There's nothing left to place out of." : "This milestone has nothing that can be tested yet.");

    const id = randomUUID();
    store.db.run(
      "INSERT INTO assessments (id, goal_id, kind, milestone_id, status, concept_ids, created_at, pledged_at) VALUES (?, ?, ?, ?, 'preparing', ?, ?, ?)",
      id, goal.id, kind, milestoneId, JSON.stringify(concepts.map((c) => c.id)), this.#now(), pledged ? this.#now() : null,
    );

    try {
      let made = 0;
      for (const [i, concept] of concepts.entries()) {
        if (signal?.aborted) throw new CancelledError();
        onProgress({ stage: "writing", concept: concept.title, done: i, total: concepts.length });
        const pack = packFor(concept)!;
        if (pack.needsVerifier && !this.#d.verifier) continue;
        // Long items (writing, skill tasks) once; quick ones twice.
        const count = (pack.minutesPerItem ?? 5) >= 10 ? 1 : 2;
        const r = await withUsage({ goalId: goal.id }, () =>
          generateItems(
            pack,
            { streamer: this.#d.streamer, config, verifier: this.#d.verifier, art: this.#d.art, goal, ancestors: store.classSays(goal.id), sourceTexts: sourceTextsFor(store, concept.id), ...(signal ? { signal } : {}), ...(this.#d.resolve ? { resolve: this.#d.resolve } : {}) },
            { concept, count, difficulty: 2, avoid: store.items(concept.id).map((x) => String((x.body as { prompt?: string }).prompt ?? "")), maxRounds: 2 },
          ),
        );
        for (const item of r.items) {
          const itemId = store.addItem(concept.id, pack.id, item.type, item, item.difficulty, r.model);
          store.db.run("UPDATE items SET assessment_id = ? WHERE id = ?", id, itemId);
          made++;
        }
      }
      const covered = new Set(this.itemIds(id).map((x) => store.item(x).conceptId)).size;
      if (made === 0 || covered * 2 < concepts.length) throw new Error("Couldn't write enough questions for this assessment. Try again in a moment.");
      // One open assessment of a kind (per milestone) at a time. The previous one is replaced only
      // now that this one is ready, and only if this one wasn't itself replaced meanwhile.
      store.db.tx(() => {
        const opened = store.db.run("UPDATE assessments SET status = 'open' WHERE id = ? AND status = 'preparing'", id).changes;
        if (opened === 0) throw new CancelledError("A newer assessment replaced this one.");
        store.db.run(
          "UPDATE assessments SET status = 'abandoned' WHERE goal_id = ? AND kind = ? AND COALESCE(milestone_id, '') = ? AND status IN ('preparing','open') AND id != ?",
          goal.id, kind, milestoneId ?? "", id,
        );
      });
      return this.get(id);
    } catch (err) {
      store.db.run("UPDATE assessments SET status = 'abandoned' WHERE id = ?", id);
      throw err;
    }
  }

  abandon(id: string): AssessmentRow {
    const a = this.get(id);
    if (a.status === "open" || a.status === "preparing") this.#d.store.db.run("UPDATE assessments SET status = 'abandoned' WHERE id = ?", id);
    return this.get(id);
  }

  /** Item ids in this assessment, in order. */
  itemIds(id: string): string[] {
    return this.#d.store.db.all<{ id: string }>("SELECT id FROM items WHERE assessment_id = ? AND retired_at IS NULL ORDER BY created_at, rowid", id).map((r) => r.id);
  }

  /**
   * Score it: each question's first answer (unanswered counts as 0). Diagnostic: every concept
   * answered in full and scored ≥ 80% is placed out of, with its prerequisites. Checkpoint: ≥ 80%
   * overall passes the milestone.
   */
  finish(id: string): AssessmentRow {
    const { store } = this.#d;
    const a = this.get(id);
    if (a.status !== "open") throw new StateError("conflict", "This assessment isn't open.");
    return store.db.tx(() => {
      const goal = store.getGoal(a.goalId);
      const concepts = store.concepts(goal.id);
      const byId = new Map(concepts.map((c) => [c.id, c]));
      const items = this.itemIds(id).map((x) => store.item(x));
      const results: ConceptResult[] = [];
      for (const conceptId of a.conceptIds) {
        const mine = items.filter((it) => it.conceptId === conceptId);
        if (mine.length === 0) continue;
        const scores = mine.map((it) => it.attempts.find((t) => t.kind === "answer")?.score ?? 0);
        results.push({
          conceptId,
          title: byId.get(conceptId)?.title ?? "",
          score: scores.reduce((s, x) => s + x, 0) / scores.length,
          answered: mine.filter((it) => it.attempts.some((t) => t.kind === "answer")).length,
          total: mine.length,
        });
      }
      // Exam answers become evidence now (they were held back while the assessment was open).
      for (const it of items) {
        const first = it.attempts.find((t) => t.kind === "answer");
        if (!first || it.attempts[0] !== first) continue;
        store.recordEvidence(it.conceptId, { kind: "assessment", score: first.score, grader: first.model ? "llm" : "deterministic", artifactRef: `item:${it.id}`, weight: itemWeight(it.type) });
      }
      const all = items.map((it) => it.attempts.find((t) => t.kind === "answer")?.score ?? 0);
      const score = all.length ? all.reduce((s, x) => s + x, 0) / all.length : 0;
      const placed = new Set<string>();
      let passed = false;
      const now = this.#now();

      if (a.kind === "diagnostic") {
        const addWithPrereqs = (cid: string) => {
          if (placed.has(cid)) return;
          placed.add(cid);
          for (const p of byId.get(cid)?.prereqs ?? []) addWithPrereqs(p);
        };
        for (const r of results) if (r.answered === r.total && r.score >= PASS) addWithPrereqs(r.conceptId);
        for (const cid of placed) store.db.run("UPDATE concepts SET placed_at = COALESCE(placed_at, ?) WHERE id = ?", now, cid);
        // A milestone whose every concept is placed or mastered counts as passed (skipping ahead, §10).
        const after = new Map(store.concepts(goal.id).map((c) => [c.id, c]));
        for (const m of store.milestones(goal.id)) {
          // Optional concepts don't hold a milestone back, but one needs something required to pass.
          const required = m.conceptIds.filter((c) => !after.get(c)?.optional);
          if (!m.passedAt && required.length && required.every((c) => after.get(c)?.status === "mastered")) {
            store.db.run("UPDATE milestones SET passed_at = ? WHERE id = ?", now, m.id);
          }
        }
        store.addJournal(goal.id, "assessment", `Starting-point check: ${Math.round(score * 100)}%; placed out of ${placed.size} concept${placed.size === 1 ? "" : "s"}.`);
      } else {
        passed = score >= PASS;
        if (passed) store.db.run("UPDATE milestones SET passed_at = COALESCE(passed_at, ?) WHERE id = ?", now, a.milestoneId);
        const m = store.milestones(goal.id).find((x) => x.id === a.milestoneId);
        store.addJournal(goal.id, "assessment", `Checkpoint "${m?.title ?? ""}": ${Math.round(score * 100)}% — ${passed ? "passed" : "not passed yet"}.`);
      }

      const result: AssessmentResult = { concepts: results, placed: [...placed], passed };
      store.db.run("UPDATE assessments SET status = 'done', result = ?, score = ?, finished_at = ? WHERE id = ?", JSON.stringify(result), score, now, id);
      return this.get(id);
    });
  }
}
