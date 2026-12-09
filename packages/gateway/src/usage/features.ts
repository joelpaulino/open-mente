import type { Db } from "../state/db.ts";
import { estimateCalls, type Estimate, type EstimateContext } from "./estimate.ts";
import { usageTotals, type UsageTotals } from "./ledger.ts";
import type { Feature, Purpose } from "./scope.ts";

/**
 * What the standing and connected-learning features have cost, and what their next action would
 * (U2). Every model call they make is tagged with its feature (usage/scope.ts), so these are sums
 * over the ledger; the estimates use the same per-job token profiles as sessions and plans.
 */

export const STANDING_FEATURES = ["fields", "standing_exam", "original_work", "connections", "transcript"] as const satisfies readonly Feature[];
export const LIBRARY_FEATURES = ["library", "vetting", "source_check"] as const satisfies readonly Feature[];

export interface FeatureUsage {
  total: UsageTotals;
  /** Only features that have made calls. */
  byFeature: Partial<Record<Feature, UsageTotals>>;
}

export function featureUsage(db: Db, features: readonly Feature[], goalId?: string): FeatureUsage {
  const byFeature: Partial<Record<Feature, UsageTotals>> = {};
  for (const f of features) {
    const t = usageTotals(db, { features: [f], ...(goalId ? { goalId } : {}) });
    if (t.calls > 0) byFeature[f] = t;
  }
  return { total: usageTotals(db, { features, ...(goalId ? { goalId } : {}) }), byFeature };
}

/** A standing exam: one or two calls to write each question; each answer graded, then a second opinion. */
export const estimateExam = (ctx: EstimateContext, questions: number): Promise<Estimate> =>
  estimateCalls(ctx, [
    { purpose: "practice", calls: [questions, questions * 2] },
    { purpose: "grade", calls: [0, questions * 2] },
  ]);

/** Original work: the problem, then two readings of the submission. */
export const estimateOriginalWork = (ctx: EstimateContext): Promise<Estimate> =>
  estimateCalls(ctx, [
    { purpose: "practice", calls: [1, 2] },
    { purpose: "grade", calls: [2, 2] },
  ]);

/** A connection question: up to three tries to find a pair with a real connection, the grade, maybe a second opinion. */
export const estimateConnection = (ctx: EstimateContext): Promise<Estimate> =>
  estimateCalls(ctx, [
    { purpose: "practice", calls: [1, 3] },
    { purpose: "grade", calls: [1, 2] },
  ]);

/** Sorting concepts into fields: one call per goal to sort, one per new subfield for its syllabus, one or more to match. */
export const estimateSorting = (ctx: EstimateContext, jobs: number): Promise<Estimate> => estimateCalls(ctx, [{ purpose: "standing", calls: [jobs, jobs * 2 + 1] }]);

export const estimateSuggestSources = (ctx: EstimateContext): Promise<Estimate> => estimateCalls(ctx, [{ purpose: "sources", calls: [1, 2] }]);

/** Assessing a source: the grade, maybe a second opinion. */
export const estimateVetting = (ctx: EstimateContext): Promise<Estimate> => estimateCalls(ctx, [{ purpose: "grade", calls: [1, 2] }]);

/** "5 more problems": up to three rounds of writing (some problems fail the checker and are written again). */
export const estimatePractice = (ctx: EstimateContext): Promise<Estimate> => estimateCalls(ctx, [{ purpose: "practice", calls: [1, 3] }]);
/** A worksheet (D103): its problems are written a few at a time, each time as a practice set is (one to three calls), and multiple choice has its key checked after each call at most. `writes`: how many times a writer is asked. */
export const estimateWorksheet = (ctx: EstimateContext, writes: number): Promise<Estimate> =>
  estimateCalls(ctx, [
    { purpose: "practice", calls: [writes, writes * 3] },
    { purpose: "answer_check", calls: [0, writes * 3] },
  ]);

/**
 * A starting-point check or checkpoint: one or two rounds of writing questions per concept tested, and
 * up to two answers per concept graded by the grader model (packs with open answers; math is graded by code).
 */
export const estimateAssessment = (ctx: EstimateContext, concepts: number): Promise<Estimate> =>
  estimateCalls(ctx, [
    { purpose: "practice", calls: [concepts, concepts * 2] },
    { purpose: "grade", calls: [0, concepts * 2] },
  ]);

/** An estimate for a page, or null if it takes longer than 1.5 s or fails: an estimate never blocks a page. */
export function quickEstimate<T>(work: () => Promise<T>): Promise<T | null> {
  const slow = new Promise<null>((r) => setTimeout(() => r(null), 1500).unref());
  return Promise.race([work(), slow]).catch(() => null);
}

/**
 * What each kind of learner action would cost with the models that do it (every button that calls
 * a model shows one). Counts are per click; profiles are the learner's own once calibrated.
 */
export async function estimateActions(ctx: EstimateContext, secondOpinion?: EstimateContext["config"]): Promise<Record<string, Estimate>> {
  const one = (purpose: Exclude<Purpose, "test">, calls: [number, number] = [1, 1]) => ({ purpose, calls });
  const entries: [string, Parameters<typeof estimateCalls>[1]][] = [
    // A tutor reply; graded-work questions are also checked, and rewritten (and checked) once if flagged (D26).
    ["tutor", [one("tutor", [1, 2]), one("integrity", [0, 2])]],
    // An answer graded by a model (open answers, writing, tasks, explain-it checks), or its second opinion.
    ["grade", [one("grade")]],
    // Reading a photo of handwritten work sent from the phone.
    ["handwriting", [one("handwriting")]],
    // Grading a photo of handwritten work as it is (PH9): a grade, with the picture (most of a reading's input).
    ["gradePhoto", [{ purpose: "grade" as const, calls: [1, 1] as [number, number], extraInput: 1600 }]],
    // More check questions while checking: one call, once more if its reply can't be used.
    ["moreChecks", [one("checks", [1, 2])]],
    // A problem reported in the lesson: the tutor reads the whole lesson and judges it; once more if its correction couldn't be placed.
    ["report", [{ purpose: "tutor" as const, calls: [1, 2] as [number, number], extraInput: 3000 }]],

    // Teach-back: the student's questions; then the grade; a simplify pass; explaining again from memory.
    // (with no questions to ask, the explanation is graded at once)
    ["teach", [one("tutor"), one("grade", [0, 1])]],
    ["teachAnswer", [one("grade")]],
    ["simplify", [one("grade")]],
    ["reexplain", [one("grade")]],
    // Finishing a session: mistakes diagnosed (the focus and the review concept) and what it showed noted.
    ["finish", [one("diagnose", [0, 2]), one("transcript", [0, 1])]],
    // Lowering the target: one suggestion, maybe one retry.
    ["lower", [one("plan", [1, 2])]],
    // After approving a roadmap or additions: sorting new concepts into fields (in the background).
    ["sorting", [one("standing", [1, 3])]],
  ];
  const out = Object.fromEntries(await Promise.all(entries.map(async ([k, parts]) => [k, await estimateCalls(ctx, parts)] as const)));
  // A second opinion runs on the next grader model, not the one that graded first (D23).
  out.appeal = await estimateCalls(secondOpinion ? { ...ctx, config: secondOpinion } : ctx, [one("grade")]);
  return out;
}
