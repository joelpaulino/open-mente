import type { Db } from "../state/db.ts";
import { estimateCalls, type Estimate, type EstimateContext } from "./estimate.ts";
import { usageTotals, type UsageTotals } from "./ledger.ts";
import type { Feature } from "./scope.ts";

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
