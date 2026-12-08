import type { Config } from "../../config.ts";
import type { ModelTarget, Streamer } from "../../models/runtime.ts";
import type { ConceptView, Goal } from "../../state/store.ts";
import type { Verifier } from "../../verify/verifier.ts";
import { generateItems, type PracticeProgress } from "../generate.ts";
import { gradeChoice, keyCheckOnlyChoices, shuffleChoice, verifyChoice, type ChoiceItem } from "../choice.ts";
import type { GradeResult, Pack } from "../types.ts";
import { isTrivialCheck, MathItemSchema, publicView, type MathItem, type MathItemType } from "./items.ts";
import { MATH_SYSTEM, mathUserPrompt } from "./prompt.ts";

export type { PracticeProgress, Rejection } from "../generate.ts";

const EXACT = 1e-9;

type MathChoiceItem = Extract<MathItem, { type: "choice" }>;
/** What the proof needs: a practice item, or a lesson's multiple-choice check question (MC2). */
export type ProvableChoice = ChoiceItem & { values?: string[] | null | undefined; check?: string | null | undefined; variables: string[] };

/**
 * Prove a multiple-choice item (D102). With `values` and `check`: the keyed option equals what
 * the check computes and no other option does. Returns the item with its options shuffled.
 */
export async function verifyMathChoice<I extends ProvableChoice>(verifier: Verifier, item: I): Promise<{ item: I } | { reason: string }> {
  const reason = verifyChoice(item);
  if (reason) return { reason };
  const { values, check } = item;
  if (values?.length && check) {
    if (values.length !== item.options.length) return { reason: "the values don't line up with the options" };
    const kind = item.variables.length ? "expression" : "numeric";
    if (isTrivialCheck({ type: kind, check, answer: values[item.correct]! })) return { reason: "the check just restates the answer instead of computing it" };
    const equals = (value: string) => verifier.call<{ ok: boolean; reason: string | null }>("om_check", [kind, check, value, item.variables, EXACT, EXACT]);
    const key = await equals(values[item.correct]!);
    if (!key.ok) return { reason: key.reason ?? "the keyed option and the check disagree" };
    for (let i = 0; i < values.length; i++) {
      if (i === item.correct) continue;
      const r = await equals(values[i]!);
      if (r.ok) return { reason: `option ${i + 1} is also correct` };
      // A wrong option must be wrong, not unreadable: only "stated answer … != computed …" proves that.
      if (!r.reason?.includes(" != computed ")) return { reason: `option ${i + 1}: ${r.reason ?? "couldn't be compared"}` };
    }
    return { item: shuffleChoice(item, ["values"]) };
  }
  // Half a proof is a mistake by the writer, not a question about statements.
  if (values?.length || check) return { reason: "the options' values and the check must both be given, or neither" };
  return { item: shuffleChoice({ ...item, values: null, check: null }) };
}

/** Prove a generated item correct with SymPy / by running its reference solution. */
export async function verifyItem(verifier: Verifier, item: Exclude<MathItem, MathChoiceItem>): Promise<string | null> {
  if (item.type === "code") {
    const ref = await verifier.call<{ passed: number; total: number; error?: string; failures?: { error: string }[] }>("om_run_code", [item.reference, item.tests]);
    if (ref.error) return `reference solution doesn't run: ${ref.error}`;
    if (ref.passed !== ref.total) return `reference solution fails ${ref.total - ref.passed} of ${ref.total} tests (${ref.failures?.[0]?.error ?? ""})`;
    if (ref.total < 2) return "needs at least 2 tests";
    const starter = await verifier.call<{ passed: number; total: number }>("om_run_code", [item.starter || "pass", item.tests]);
    if (starter.passed === starter.total) return "the starter code already passes every test";
    return null;
  }
  if (isTrivialCheck(item)) return "the check just restates the answer instead of computing it";
  const rel = item.type === "numeric" && item.tolerance ? item.tolerance : EXACT;
  const r = await verifier.call<{ ok: boolean; reason: string | null }>("om_check", [
    item.type,
    item.check,
    item.answer,
    item.type === "expression" ? item.variables : [],
    rel,
    EXACT,
  ]);
  return r.ok ? null : (r.reason ?? "answer and check disagree");
}

/**
 * Does this math class explicitly have programming in it? Said in the class's own words: the goal's statement or note,
 * and what `Store.classSays` gathers (the goals it is part of, the syllabus and course document, the roadmap's
 * concepts, any of them taught as programming), or the concept's title or mastery criteria ("numerical methods in Python", "implement it in
 * code", "for programmers"). Only then may a problem ask for a function to be written. The words are strict on
 * purpose: "IB program", "linear programming", "coding theory" and "Morse code" are mathematics, and a class with
 * programming in it usually has its coding concepts in the programming pack anyway.
 */
const PROGRAMMING =
  /\b(?:python|coding(?!\s+theory)|programmers?|(?<!\b(?:linear|dynamic|integer|quadratic|convex|nonlinear|non-linear|mathematical|stochastic|geometric|semidefinite)\s+)programming|computer\s+programs?|(?:write|writes|writing|implement\w*)\b[^.;\n]{0,40}?\b(?:code|programs?|functions? in)|in code|computer science|scientific computing)\b/i;

type Said = Pick<Goal, "statement" | "targetNote">;
export function hasProgramming(goal: Said, concept: Pick<ConceptView, "title" | "masteryCriteria">, ancestors: readonly Said[] = []): boolean {
  return [goal, ...ancestors].some((g) => PROGRAMMING.test(`${g.statement}\n${g.targetNote ?? ""}`)) || PROGRAMMING.test(`${concept.title}\n${concept.masteryCriteria}`);
}

/** A stored problem this class's practice shows: no programming problem in mathematics, unless the class has it. */
export function shownInPractice(item: { pack: string; type: string }, goal: Said, concept: Pick<ConceptView, "title" | "masteryCriteria">, ancestors: readonly Said[]): boolean {
  return !(item.pack === "math" && item.type === "code") || hasProgramming(goal, concept, ancestors);
}

export const mathPack: Pack<MathItem> = {
  id: "math",
  types: ["numeric", "expression", "code", "choice"],
  // No programming in mathematics, unless the class explicitly has it (Joel, 2026-12-07).
  typesFor: (goal, concept, ancestors) => (hasProgramming(goal, concept, ancestors) ? ["numeric", "expression", "code", "choice"] : ["numeric", "expression", "choice"]),
  schema: MathItemSchema,
  system: MATH_SYSTEM,
  userPrompt: (o) => mathUserPrompt({ ...o, types: o.types as MathItemType[] }),
  needsVerifier: true,
  async verify(item, ctx) {
    if (!ctx.verifier) return { reason: "the math checker isn't available" };
    if (item.type === "choice") return verifyMathChoice(ctx.verifier, item);
    const reason = await verifyItem(ctx.verifier, item);
    return reason ? { reason } : { item };
  },
  /** Multiple choice: an independent grader-model pass must pick the keyed answer (packs/choice.ts). */
  verifyBatch: (items, ctx) => keyCheckOnlyChoices(items, ctx),
  grade: (item, response, ctx) => gradeMathItem(ctx.verifier!, item, response),
  publicView: (item) => ({ ...publicView(item) }),
  revealView: (item) => (item.type === "code" ? {} : item.type === "choice" ? { correctIndex: item.correct } : { answer: item.answer }),
  expectedText: (item) => (item.type === "code" ? "(see tests)" : item.type === "choice" ? (item.options[item.correct] ?? "") : item.answer),
};

/** Math practice (kept for callers from M4): the generic generator with the math pack. */
export function generateMathItems(opts: {
  streamer: Streamer;
  verifier: Verifier;
  config: Config;
  goal: Goal;
  concept: ConceptView;
  count: number;
  difficulty: number;
  types?: MathItemType[];
  avoid?: string[];
  onProgress?: (p: PracticeProgress) => void;
  signal?: AbortSignal;
  resolve?: (ref: string, config: Config) => Promise<ModelTarget>;
  maxRounds?: number;
}) {
  return generateItems(
    mathPack,
    {
      streamer: opts.streamer,
      config: opts.config,
      verifier: opts.verifier,
      goal: opts.goal,
      ...(opts.resolve ? { resolve: opts.resolve } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    },
    {
      concept: opts.concept,
      count: opts.count,
      difficulty: opts.difficulty,
      ...(opts.types ? { types: opts.types } : {}),
      ...(opts.avoid ? { avoid: opts.avoid } : {}),
      ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
      ...(opts.maxRounds ? { maxRounds: opts.maxRounds } : {}),
    },
  );
}

/** Deterministic grading against the verified answer. */
export async function gradeMathItem(verifier: Verifier, item: MathItem, response: string): Promise<GradeResult> {
  if (item.type === "choice") return gradeChoice(item, response);
  if (item.type === "code") {
    const r = await verifier.call<{ passed: number; total: number; error?: string; failures?: { test: string; error: string }[] }>(
      "om_run_code",
      [response, item.tests],
      15_000,
    );
    const score = r.total ? r.passed / r.total : 0;
    if (r.error) return { correct: false, score: 0, feedback: `Your code didn't run: ${r.error}`, grader: "deterministic" };
    return {
      correct: r.passed === r.total,
      score,
      feedback: r.passed === r.total ? `All ${r.total} tests pass.` : `${r.passed} of ${r.total} tests pass.`,
      failures: r.failures ?? [],
      grader: "deterministic",
    };
  }
  const rel = item.type === "numeric" ? (item.tolerance ?? 1e-6) : 1e-9;
  const r = await verifier.call<{ correct: boolean; parsed: string | null; feedback: string | null; unreadable?: boolean }>("om_grade", [
    item.type,
    response,
    item.answer,
    item.type === "expression" ? item.variables : [],
    rel,
    1e-9,
  ]);
  if (r.feedback) return { correct: false, score: 0, feedback: r.feedback, grader: "deterministic", ...(r.unreadable ? { unreadable: true } : {}) };
  return {
    correct: r.correct,
    score: r.correct ? 1 : 0,
    feedback: r.correct ? "Correct." : `Not quite. I read your answer as ${r.parsed}.`,
    grader: "deterministic",
  };
}
