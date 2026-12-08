import { sourceTextsFor } from "../library/library.ts";
import { randomUUID } from "node:crypto";
import type { ArtLibrary } from "../art/library.ts";
import { spread } from "../assessment/assessments.ts";
import type { Config } from "../config.ts";
import { CancelledError, type ModelTarget, type Streamer } from "../models/runtime.ts";
import { generateItems } from "../packs/generate.ts";
import { packFor, practicePack } from "../packs/registry.ts";
import { itemWeight } from "../state/mastery.ts";
import { StateError, type ConceptView, type Goal, type Store } from "../state/store.ts";
import { withUsage } from "../usage/scope.ts";
import type { Verifier } from "../verify/verifier.ts";
import { secondOpinionConfig } from "../api/practice.ts";
import { z } from "zod";
import { SkillItemSchema, skillPack } from "../packs/skill/pack.ts";
import { jsonCall } from "../session/llm.ts";
import { ladder } from "./ladders.ts";
import { standingView, type SubfieldView } from "./view.ts";
import { audienceLines } from "../learner/band.ts";

/**
 * Standing exams (K3, DESIGN §13a): a rung is *confirmed* only by passing one. Mixed (concepts from
 * every goal in the subfield), timed, closed-book (a pledge is always required), drawn from the
 * rung's syllabus with a few questions from the rungs below. Exam rules apply while it's open; once
 * it closes, every model-graded answer gets an automatic second opinion before the score is
 * computed — by code, pass at 80%. The Researcher rung is confirmed only by original work (K3b).
 */

export const EXAM_PASS = 0.8;
const FROM_RUNG = 6;
const FROM_BELOW = 2;
const MIN_CONCEPTS = 3;

/** Original work has a week, not minutes. */
const ORIGINAL_WORK_MINUTES = 7 * 24 * 60;

const ORIGINAL_SYSTEM = `You set the problem that confirms a learner's Researcher standing in a subfield for OpenMente, a personal tutor. It is confirmed only by original work.

Write ONE open problem at the level of a first research project in the subfield: it must need an original argument, construction, analysis or design that can't be looked up — not a textbook exercise, not a famous open problem, and not something a survey answers. It should be doable in a few days by someone at PhD level in this subfield, in writing (up to a few pages), and build on what the learner has studied.

Return ONLY a JSON object in a \`\`\`json code block:
{ "item": { "type": "task", "prompt": "The problem, stated precisely, with what to hand in.", "submit": "work", "rubric": ["3–5 criteria a grader can check: correctness, originality (not a known result restated), rigour or evidence, clarity"], "solution": "What a strong submission would contain, and the ways weak ones fall short.", "hints": [], "difficulty": 3 } }`;

export type ExamKind = "exam" | "original_work";
export type ExamStatus = "preparing" | "open" | "grading" | "done" | "abandoned";

export interface ExamConceptResult {
  conceptId: string;
  title: string;
  score: number;
  answered: boolean;
}

export interface ExamResult {
  concepts: ExamConceptResult[];
  passed: boolean;
  /** Answers given after the deadline (counted as unanswered). */
  late: number;
  /** Model-graded answers that got the automatic second opinion. */
  secondOpinions: number;
}

export interface ExamRow {
  id: string;
  subfieldId: string;
  /** "original_work": one open problem with a mandatory second opinion (the Researcher rung). */
  kind: ExamKind;
  rung: number;
  rungName: string;
  subfieldName: string;
  status: ExamStatus;
  conceptIds: string[];
  minutes: number;
  openedAt: string | null;
  deadline: string | null;
  result: ExamResult | null;
  score: number | null;
  createdAt: string;
  finishedAt: string | null;
}

export type ExamProgress = { stage: "writing"; concept: string; done: number; total: number };

/** Which rung can be examined in a subfield now, or why none. */
export type ExamReady = { rung: number; name: string; originalWork: boolean } | { rung: null; reason: string };

export interface ExamDeps {
  store: Store;
  streamer: Streamer;
  verifier?: Verifier | undefined;
  art?: ArtLibrary | undefined;
  resolve?: (ref: string, config: Config) => Promise<ModelTarget>;
  now?: () => Date;
}

type Row = {
  id: string;
  subfield_id: string;
  kind: ExamKind;
  rung: number;
  status: ExamStatus;
  concept_ids: string;
  minutes: number;
  opened_at: string | null;
  deadline: string | null;
  result: string | null;
  score: number | null;
  created_at: string;
  finished_at: string | null;
};

/** Is this the rung that only original work can confirm (Researcher)? */
export const originalWorkOnly = (ladderId: string, rung: number) => ladderId === "academic" && rung === ladder("academic").rungs.length - 1;

export class StandingExams {
  readonly #d: ExamDeps;
  constructor(deps: ExamDeps) {
    this.#d = deps;
  }

  /** On startup: preparing → abandoned (questions never finished); grading → open, to finish again. */
  static recoverInterrupted(store: Store): void {
    store.db.run("UPDATE standing_exams SET status = 'abandoned' WHERE status = 'preparing'");
    store.db.run("UPDATE standing_exams SET status = 'open' WHERE status = 'grading'");
  }

  #now(): Date {
    return this.#d.now?.() ?? new Date();
  }

  #toRow(r: Row): ExamRow {
    const s = this.#d.store.db.get<{ name: string; ladder: string }>("SELECT name, ladder FROM subfields WHERE id = ?", r.subfield_id);
    return {
      id: r.id,
      subfieldId: r.subfield_id,
      kind: r.kind,
      rung: r.rung,
      rungName: ladder(s?.ladder ?? "academic").rungs[r.rung]?.name ?? `Rung ${r.rung + 1}`,
      subfieldName: s?.name ?? "",
      status: r.status,
      conceptIds: JSON.parse(r.concept_ids) as string[],
      minutes: r.minutes,
      openedAt: r.opened_at,
      deadline: r.deadline,
      result: r.result ? (JSON.parse(r.result) as ExamResult) : null,
      score: r.score,
      createdAt: r.created_at,
      finishedAt: r.finished_at,
    };
  }

  get(id: string): ExamRow {
    const r = this.#d.store.db.get<Row>("SELECT * FROM standing_exams WHERE id = ?", id);
    if (!r) throw new StateError("not_found", "Standing exam not found.");
    return this.#toRow(r);
  }

  /** Latest exams first; abandoned ones left out. */
  list(): ExamRow[] {
    return this.#d.store.db.all<Row>("SELECT * FROM standing_exams WHERE status != 'abandoned' AND learner_id = (SELECT id FROM learners WHERE current = 1) ORDER BY created_at DESC").map((r) => this.#toRow(r));
  }

  itemIds(id: string): string[] {
    return this.#d.store.db.all<{ id: string }>("SELECT id FROM items WHERE assessment_id = ? AND retired_at IS NULL ORDER BY created_at, rowid", id).map((r) => r.id);
  }

  /**
   * Calibration (§13a success measure): of the standings examined, how many passed. A low rate
   * means provisional standing is too generous.
   */
  calibration(): { examined: number; passed: number } {
    const rows = this.#d.store.db.all<{ result: string }>("SELECT result FROM standing_exams WHERE status = 'done' AND result IS NOT NULL AND learner_id = (SELECT id FROM learners WHERE current = 1)");
    return { examined: rows.length, passed: rows.filter((r) => (JSON.parse(r.result) as ExamResult).passed).length };
  }

  /** The rung a standing exam would confirm: the one held, if it isn't examined yet and isn't rusty. */
  ready(s: SubfieldView): ExamReady {
    const st = s.standing;
    if (!st || !s.rungs) return { rung: null, reason: "The syllabus isn't written yet." };
    if (st.held < 0) return { rung: null, reason: "Reach a rung first: a standing exam confirms one you hold." };
    if (st.examined !== null && st.examined >= st.held) return { rung: null, reason: "Your rung is examined. Reach the next one to take its exam." };
    if (st.rusty) return { rung: null, reason: "This rung is rusty: review first, then take its exam." };
    if (this.#d.store.db.get("SELECT 1 FROM standing_exams WHERE subfield_id = ? AND status = 'grading' AND learner_id = (SELECT id FROM learners WHERE current = 1)", s.id)) return { rung: null, reason: "An exam in this subfield is being scored." };
    if (originalWorkOnly(s.ladder.id, st.held)) return { rung: st.held, name: s.rungs[st.held]!.name, originalWork: true };
    if (this.#pick(s, st.held).length < MIN_CONCEPTS) return { rung: null, reason: "Not enough testable concepts on this rung yet." };
    return { rung: st.held, name: s.rungs[st.held]!.name, originalWork: false };
  }

  /** How many questions the exam for a ready subfield would have (for its cost estimate). */
  questions(s: SubfieldView): number {
    const r = this.ready(s);
    return r.rung === null ? 0 : r.originalWork ? 1 : this.#pick(s, r.rung).length;
  }

  /** Mastered, testable concepts covering the rung's entries (most), and the rungs below (a few). */
  #pick(s: SubfieldView, rung: number): { concept: ConceptView; goal: Goal }[] {
    const { store } = this.#d;
    const views = new Map<string, { concept: ConceptView; goal: Goal }>();
    const lookup = (id: string) => {
      if (views.has(id)) return views.get(id);
      const { goal, concept } = store.conceptWithGoal(id);
      views.set(id, { goal, concept });
      return views.get(id);
    };
    const covering = (r: number) => [
      // A topic with its own roadmap is examined through that roadmap's concepts, not itself.
      ...new Set(s.rungs![r]!.entries.flatMap((e) => e.concepts.filter((c) => c.mastered && !c.expanded).map((c) => c.id))),
    ];
    // Only what can be tested here: a pack, and the checker when the pack needs it.
    const testable = (ids: string[]) =>
      ids.map(lookup).filter((x): x is { concept: ConceptView; goal: Goal } => {
        const pack = x ? packFor(x.concept) : undefined;
        return !!pack && (!pack.needsVerifier || !!this.#d.verifier);
      });
    const atRung = testable(covering(rung));
    const below = testable([...new Set(Array.from({ length: rung }, (_, r) => covering(r)).flat())].filter((id) => !atRung.some((x) => x.concept.id === id)));
    return [...spread(atRung, FROM_RUNG), ...spread(below, FROM_BELOW)];
  }

  /** Write the questions (one per concept, challenging) and open the exam. */
  async create(subfieldId: string, config: Config, pledged: boolean, onProgress: (p: ExamProgress) => void = () => {}, signal?: AbortSignal): Promise<ExamRow> {
    const { store } = this.#d;
    if (!pledged) throw new StateError("conflict", "Standing exams are closed-book: confirm you'll answer on your own first.");
    const s = standingView(store, this.#now()).flatMap((f) => f.subfields).find((x) => x.id === subfieldId);
    if (!s) throw new StateError("not_found", "Subfield not found.");
    const ready = this.ready(s);
    if (ready.rung === null) throw new StateError("conflict", ready.reason);
    const original = ready.originalWork;
    // Original work hangs on one concept of the rung (items belong to concepts): its first mastered one.
    const anchorId = original ? s.rungs![ready.rung]!.entries.flatMap((e) => e.concepts).find((c) => c.mastered && !c.expanded)?.id : undefined;
    if (original && !anchorId) throw new StateError("conflict", "No mastered concept on this rung to attach the work to.");
    const picks = original ? [store.conceptWithGoal(anchorId!)] : this.#pick(s, ready.rung);
    const minutes = original ? ORIGINAL_WORK_MINUTES : Math.max(10, Math.round(picks.reduce((m, p) => m + (packFor(p.concept)!.minutesPerItem ?? 5), 0) * 1.5));

    const id = randomUUID();
    const now = this.#now().toISOString();
    store.db.run(
      // The learner being shown sits it (D99): their standing is what it examines.
      "INSERT INTO standing_exams (id, learner_id, subfield_id, kind, rung, status, concept_ids, minutes, pledged_at, created_at) VALUES (?, ?, ?, ?, ?, 'preparing', ?, ?, ?, ?)",
      id,
      store.currentLearnerId(),
      subfieldId,
      original ? "original_work" : "exam",
      ready.rung,
      JSON.stringify(picks.map((p) => p.concept.id)),
      minutes,
      now,
      now,
    );
    try {
      if (original) {
        const { concept, goal } = picks[0]!;
        onProgress({ stage: "writing", concept: `an open problem in ${s.name}`, done: 0, total: 1 });
        const studied = s.rungs!.flatMap((r) => r.entries.filter((e) => e.mastered).map((e) => e.text));
        const user = [
          `Field: ${s.field}`,
          `Subfield: ${s.name}`,
          `Learner's language: ${goal.language}`,
          ...audienceLines(goal),
          `What the learner has mastered in it:\n${studied.slice(-40).map((t) => `- ${t}`).join("\n")}`,
          "Reply with the JSON only.",
        ].join("\n\n");
        const { value, model } = await withUsage({ goalId: goal.id, feature: "original_work" }, () =>
          jsonCall(
            { streamer: this.#d.streamer, config, ...(signal ? { signal } : {}), ...(this.#d.resolve ? { resolve: this.#d.resolve } : {}) },
            "planner",
            "practice",
            ORIGINAL_SYSTEM,
            user,
            z.object({ item: SkillItemSchema }),
            { maxTokens: 8000 },
          ),
        );
        const itemId = store.addItem(concept.id, skillPack.id, "task", { ...value.item, submit: "work", difficulty: 3, hints: [], original: true }, 3, model);
        store.db.run("UPDATE items SET assessment_id = ? WHERE id = ?", id, itemId);
      }
      for (const [i, { concept, goal }] of original ? [] : picks.entries()) {
        if (signal?.aborted) throw new CancelledError();
        onProgress({ stage: "writing", concept: concept.title, done: i, total: picks.length });
        const pack = packFor(concept)!;
        if (pack.needsVerifier && !this.#d.verifier) continue;
        const r = await withUsage({ goalId: goal.id, feature: "standing_exam" }, () =>
          generateItems(
            pack,
            { streamer: this.#d.streamer, config, verifier: this.#d.verifier, art: this.#d.art, goal, ancestors: store.classSays(goal.id), sourceTexts: sourceTextsFor(store, concept.id), ...(signal ? { signal } : {}), ...(this.#d.resolve ? { resolve: this.#d.resolve } : {}) },
            // One challenging question a concept: never multiple choice, which a guess can get right (D102).
            { concept, count: 1, difficulty: 3, types: pack.types.filter((t) => t !== "choice"), avoid: store.items(concept.id).map((x) => String((x.body as { prompt?: string }).prompt ?? "")), maxRounds: 2 },
          ),
        );
        for (const item of r.items) {
          const itemId = store.addItem(concept.id, pack.id, item.type, item, item.difficulty, r.model);
          store.db.run("UPDATE items SET assessment_id = ? WHERE id = ?", id, itemId);
        }
      }
      const made = this.itemIds(id).length;
      if (made < (original ? 1 : MIN_CONCEPTS) || made * 2 < picks.length) throw new Error("Couldn't write enough questions for this exam. Try again in a moment.");
      // The clock starts when the questions are ready. One open exam per subfield.
      store.db.tx(() => {
        const opened = this.#now();
        const changed = store.db.run(
          "UPDATE standing_exams SET status = 'open', opened_at = ?, deadline = ? WHERE id = ? AND status = 'preparing'",
          opened.toISOString(),
          new Date(opened.getTime() + minutes * 60_000).toISOString(),
          id,
        ).changes;
        if (changed === 0) throw new CancelledError("A newer exam replaced this one.");
        const replaced = store.db.all<{ id: string }>("SELECT id FROM standing_exams WHERE subfield_id = ? AND status IN ('preparing','open') AND id != ? AND learner_id = (SELECT learner_id FROM standing_exams WHERE id = ?)", subfieldId, id, id);
        store.db.run("UPDATE standing_exams SET status = 'abandoned' WHERE subfield_id = ? AND status IN ('preparing','open') AND id != ? AND learner_id = (SELECT learner_id FROM standing_exams WHERE id = ?)", subfieldId, id, id);
        for (const r of replaced) this.#retireOriginalWork(r.id);
      });
      return this.get(id);
    } catch (err) {
      store.db.run("UPDATE standing_exams SET status = 'abandoned' WHERE id = ?", id);
      throw err;
    }
  }

  abandon(id: string): ExamRow {
    const e = this.get(id);
    if (e.status === "open" || e.status === "preparing") {
      this.#d.store.db.run("UPDATE standing_exams SET status = 'abandoned' WHERE id = ?", id);
      this.#retireOriginalWork(id);
    }
    return this.get(id);
  }

  /** An abandoned open problem doesn't become an ordinary practice item on the concept it hung on. */
  #retireOriginalWork(id: string): void {
    this.#d.store.db.run(
      "UPDATE items SET retired_at = ? WHERE assessment_id = ? AND retired_at IS NULL AND EXISTS (SELECT 1 FROM standing_exams e WHERE e.id = ? AND e.kind = 'original_work')",
      this.#now().toISOString(),
      id,
      id,
    );
  }

  /**
   * Close it, get a second opinion on each model-graded answer (never while it's open), then score
   * by code: each question's first answer given before the deadline; unanswered or late counts 0.
   */
  async finish(id: string, config: Config): Promise<ExamRow> {
    const { store } = this.#d;
    const exam = this.get(id);
    // Only one finish at a time: open → grading is the lock.
    // The close time is kept across a crash retry: answers after it never count.
    if (store.db.run("UPDATE standing_exams SET status = 'grading', closed_at = COALESCE(closed_at, ?) WHERE id = ? AND status = 'open'", this.#now().toISOString(), id).changes === 0) {
      throw new StateError("conflict", exam.status === "grading" ? "This exam is being scored." : "This exam isn't open.");
    }
    try {
      const closedAt = store.db.get<{ closed_at: string }>("SELECT closed_at FROM standing_exams WHERE id = ?", id)!.closed_at;
      const deadline = Math.min(exam.deadline ? new Date(exam.deadline).getTime() : Infinity, new Date(closedAt).getTime());
      const onTime = (ts: string) => new Date(ts).getTime() <= deadline;
      let secondOpinions = 0;
      for (const itemId of this.itemIds(id)) {
        const row = store.item(itemId);
        const first = row.attempts[0];
        if (!first || first.kind !== "answer" || !first.model || first.response === null || first.appeal || !onTime(first.ts)) continue;
        const pack = practicePack(row.pack);
        if (!pack) continue;
        const second = secondOpinionConfig(config, first.model);
        if (!second.model) {
          if (exam.kind === "original_work") throw new StateError("conflict", "The second opinion couldn't be given (no model is connected), so the work isn't scored yet.");
          continue;
        }
        const { goal } = store.conceptWithGoal(row.conceptId);
        try {
          const g = await withUsage({ goalId: goal.id, feature: exam.kind === "original_work" ? "original_work" : "standing_exam" }, () =>
            pack.grade(pack.schema.parse(row.body), first.response!, {
              streamer: this.#d.streamer,
              config: second.config,
              verifier: this.#d.verifier,
              goal,
              ...(this.#d.resolve ? { resolve: this.#d.resolve } : {}),
            }),
          );
          // Original work must convince both graders: the lower score stands.
          const score = exam.kind === "original_work" ? Math.min(first.score, g.score) : g.score;
          store.appealAttempt(itemId, first.id, {
            reason: exam.kind === "original_work" ? "Mandatory second opinion (original work): the lower of the two grades stands" : "Automatic second opinion (standing exam)",
            score,
            correct: score >= EXAM_PASS,
            feedback: g.feedback,
            model: g.model ?? second.model,
          });
          secondOpinions++;
        } catch (err) {
          // Original work is never confirmed on one grader's word: scoring waits until the second opinion works.
          if (exam.kind === "original_work") throw new StateError("conflict", `The second opinion couldn't be given, so the work isn't scored yet. Try finishing again. (${(err as Error).message})`);
          // The first grade stands; say so in the log rather than failing the exam.
          console.error(`standing exam: second opinion failed: ${(err as Error).message}`);
        }
      }
      return this.#score(id, onTime, secondOpinions);
    } catch (err) {
      store.db.run("UPDATE standing_exams SET status = 'open' WHERE id = ? AND status = 'grading'", id);
      throw err;
    }
  }

  #score(id: string, onTime: (ts: string) => boolean, secondOpinions: number): ExamRow {
    const { store } = this.#d;
    return store.db.tx(() => {
      const exam = this.get(id);
      const items = this.itemIds(id).map((x) => store.item(x));
      let late = 0;
      const scoreOf = (it: (typeof items)[number]) => {
        const first = it.attempts[0];
        if (!first || first.kind !== "answer") return null;
        if (!onTime(first.ts)) {
          late++;
          return null;
        }
        return first.score;
      };
      const scores = items.map((it) => ({ it, score: scoreOf(it) }));
      const results: ExamConceptResult[] = scores.map(({ it, score }) => ({
        conceptId: it.conceptId,
        title: store.conceptWithGoal(it.conceptId).concept.title,
        score: score ?? 0,
        answered: score !== null,
      }));
      const score = scores.length ? scores.reduce((s, x) => s + (x.score ?? 0), 0) / scores.length : 0;
      const passed = score >= EXAM_PASS;
      const now = this.#now().toISOString();
      // On-time answers become evidence now (they were held back while the exam was open).
      // Original work proves the rung, not the one concept it hangs on: no evidence either way.
      for (const { it, score: sc } of exam.kind === "original_work" ? [] : scores) {
        if (sc !== null) store.recordEvidence(it.conceptId, { kind: "standing_exam", score: sc, grader: it.attempts[0]!.model ? "llm" : "deterministic", artifactRef: `item:${it.id}`, weight: itemWeight(it.type) });
      }
      if (passed) {
        store.db.run(
          `INSERT INTO standing (learner_id, subfield_id, held_rung, reached_at, examined_rung, examined_at) VALUES ((SELECT learner_id FROM standing_exams WHERE id = ?), ?, ?, ?, ?, ?)
           ON CONFLICT (learner_id, subfield_id) DO UPDATE SET
             examined_at = CASE WHEN excluded.examined_rung > COALESCE(examined_rung, -1) THEN excluded.examined_at ELSE examined_at END,
             examined_rung = MAX(COALESCE(examined_rung, -1), excluded.examined_rung)`,
          id,
          exam.subfieldId,
          exam.rung,
          now,
          exam.rung,
          now,
        );
      }
      const goals = new Set(items.map((it) => store.conceptWithGoal(it.conceptId).goal.id));
      for (const g of goals) {
        store.addJournal(g, "assessment", `${exam.kind === "original_work" ? "Original work" : "Standing exam"}, ${exam.subfieldName} — ${exam.rungName}: ${Math.round(score * 100)}% — ${passed ? "passed; the rung is examined" : "not passed yet"}.`);
      }
      const result: ExamResult = { concepts: results, passed, late, secondOpinions };
      store.db.run("UPDATE standing_exams SET status = 'done', result = ?, score = ?, finished_at = ? WHERE id = ?", JSON.stringify(result), score, now, id);
      return this.get(id);
    });
  }
}
