import type { Config, Role } from "../config.ts";
import { chainFor } from "../models/runtime.ts";
import { parseModelRef } from "../models/refs.ts";
import type { Db } from "../state/db.ts";
import { costOf, resolvePrice, type OpenRouterPrices, type Price } from "./prices.ts";
import type { Purpose } from "./scope.ts";

/** Tokens for one model call. Output includes thinking: current Claude models always think. */
export interface TokenProfile {
  input: number;
  output: number;
  cacheRead: number;
}

/** Which role's model does each job (DESIGN §6). */
export const ROLE_FOR: Record<Purpose, Role | null> = {
  plan: "planner",
  lesson: "tutor",
  tutor: "tutor",
  practice: "drill",
  grade: "grader",
  diagnose: "grader",
  answer_check: "grader",
  integrity: "grader",
  standing: "planner",
  transcript: "grader",
  sources: "tutor",
  goals: "tutor",
  handwriting: "tutor",
  checks: "tutor",
  test: null,
};

/**
 * Starting profiles, measured in e2e runs (Claude Haiku 5.5, 2026-12-01) and rounded up for
 * models that think longer. Replaced by the learner's own averages once there are enough calls.
 */
export const DEFAULT_PROFILES: Record<Exclude<Purpose, "test">, TokenProfile> = {
  plan: { input: 2500, output: 9000, cacheRead: 0 },
  lesson: { input: 1500, output: 5000, cacheRead: 0 },
  practice: { input: 1500, output: 5000, cacheRead: 0 },
  grade: { input: 900, output: 600, cacheRead: 0 },
  diagnose: { input: 700, output: 400, cacheRead: 0 },
  answer_check: { input: 900, output: 500, cacheRead: 0 },
  integrity: { input: 1200, output: 300, cacheRead: 0 },
  tutor: { input: 1500, output: 700, cacheRead: 0 },
  /** Sorting concepts into fields, a subfield's rung syllabi, matching concepts to them (K1). Estimated, not yet measured. */
  standing: { input: 1500, output: 2500, cacheRead: 0 },
  /** Noting what a session showed about the learner (K4). Estimated, not yet measured. */
  transcript: { input: 1500, output: 400, cacheRead: 0 },
  /** Suggesting well-known sources for a goal's concepts (N1). Estimated, not yet measured. */
  sources: { input: 1200, output: 900, cacheRead: 0 },
  /** Recommending goals for a space's document (RN3b), without the document's map (added per call). Estimated, not yet measured. */
  goals: { input: 600, output: 1200, cacheRead: 0 },
  /** Reading a photo of handwritten work (PH2): the picture is most of the input. Estimated, not yet measured. */
  handwriting: { input: 2200, output: 600, cacheRead: 0 },
  /** Writing more check questions while checking (CK2). Estimated, not yet measured. */
  checks: { input: 1200, output: 1100, cacheRead: 0 },
};

/** Model calls per study session: [low, high]. Replaced by history once two sessions are done. */
export const DEFAULT_SESSION_CALLS: Partial<Record<Purpose, [number, number]>> = {
  lesson: [1, 1.5],
  practice: [1, 2],
  grade: [2, 3],
  diagnose: [0, 1],
  answer_check: [0, 1],
  tutor: [0, 2],
  transcript: [1, 1],
};

/** Calls per roadmap build: one, plus repair rounds. */
const PLAN_CALLS: [number, number] = [1, 2];

/** How far real use strays from the estimate, before and after calibration. */
const SPREAD = { default: [0.6, 1.8], calibrated: [0.8, 1.3] } as const;
const MIN_SAMPLES = 3;

export interface Estimate {
  tokens: [number, number];
  /** null when some model in the estimate has no known price. */
  costUsd: [number, number] | null;
  /** Models (provider/model) the estimate couldn't price. */
  unpriced: string[];
  /** Based on the learner's own history rather than defaults. */
  calibrated: boolean;
  /** Which model each role in the estimate uses. */
  models: Partial<Record<Role, string>>;
}

export interface EstimateContext {
  db: Db;
  config: Config;
  openrouter?: OpenRouterPrices | undefined;
  /** When to start counting history (calibration uses the last 90 days). */
  since?: string;
}

export interface Part {
  purpose: Exclude<Purpose, "test">;
  calls: [number, number];
  /** Input tokens each call carries on top of the job's usual prompt (material it is given to read). */
  extraInput?: number;
  /**
   * The same, for material that the learner's own history will come to include (a course document's
   * pages in every lesson, D97): added only until the estimate goes by that history, so it isn't counted twice.
   */
  extraUntilCalibrated?: number;
}

/** Average tokens per finished call for a job: this model's history, else any model's, else the default. */
function profileFor(ctx: EstimateContext, purpose: Exclude<Purpose, "test">, ref: string | undefined): { profile: TokenProfile; calibrated: boolean } {
  const since = ctx.since ?? new Date(Date.now() - 90 * 86_400_000).toISOString();
  const parsed = ref ? parseModelRef(ref) : null;
  const avg = (byModel: boolean) =>
    ctx.db.get<{ n: number; input: number; output: number; cacheRead: number }>(
      `SELECT COUNT(*) AS n, AVG(input + cache_write) AS input, AVG(output) AS output, AVG(cache_read) AS cacheRead
       FROM model_calls WHERE purpose = ? AND status = 'ok' AND ts >= ? ${byModel ? "AND provider = ? AND model = ?" : ""}`,
      ...(byModel && parsed ? [purpose, since, parsed.provider, parsed.model] : [purpose, since]),
    );
  for (const row of [parsed ? avg(true) : undefined, avg(false)]) {
    if (row && row.n >= MIN_SAMPLES) return { profile: { input: row.input, output: row.output, cacheRead: row.cacheRead }, calibrated: true };
  }
  return { profile: DEFAULT_PROFILES[purpose], calibrated: false };
}

/** Calls per session from finished sessions, when there are at least two. */
function sessionCalls(ctx: EstimateContext): { calls: Partial<Record<Purpose, [number, number]>>; calibrated: boolean } {
  // The last 20 finished sessions that made model calls, with their calls per job.
  const rows = ctx.db.all<{ sessionId: string; purpose: Purpose; n: number }>(
    `SELECT c.session_id AS sessionId, c.purpose AS purpose, COUNT(*) AS n
     FROM model_calls c JOIN sessions s ON s.id = c.session_id
     WHERE s.id IN (SELECT id FROM sessions WHERE status = 'done' ORDER BY ended_at DESC LIMIT 20) AND c.purpose IS NOT NULL
     GROUP BY c.session_id, c.purpose`,
  );
  const sessions = new Set(rows.map((r) => r.sessionId));
  if (sessions.size < 2) return { calls: DEFAULT_SESSION_CALLS, calibrated: false };
  const calls: Partial<Record<Purpose, [number, number]>> = {};
  for (const purpose of new Set(rows.map((r) => r.purpose))) {
    // A session that didn't do a job counts as zero calls for it.
    const counts = [...sessions].map((id) => rows.find((r) => r.sessionId === id && r.purpose === purpose)?.n ?? 0);
    calls[purpose] = [Math.min(...counts), Math.max(...counts)];
  }
  return { calls, calibrated: true };
}

async function estimateParts(ctx: EstimateContext, parts: Part[], multiplier: [number, number] = [1, 1], extraCalibrated = true): Promise<Estimate> {
  const prices = new Map<string, Price | null>();
  const models: Partial<Record<Role, string>> = {};
  let tokens: [number, number] = [0, 0];
  let cost: [number, number] = [0, 0];
  const unpriced = new Set<string>();
  let calibrated = extraCalibrated;

  for (const part of parts) {
    const role = ROLE_FOR[part.purpose];
    const ref = role ? chainFor(ctx.config, role)[0] : undefined;
    if (role && ref) models[role] = ref;
    const usual = profileFor(ctx, part.purpose, ref);
    const profile = { ...usual.profile, input: usual.profile.input + (part.extraInput ?? 0) + (usual.calibrated ? 0 : (part.extraUntilCalibrated ?? 0)) };
    const c = usual.calibrated;
    calibrated &&= c;
    const spread = c ? SPREAD.calibrated : SPREAD.default;
    const per = profile.input + profile.output + profile.cacheRead;
    const lo = part.calls[0] * multiplier[0] * spread[0];
    const hi = part.calls[1] * multiplier[1] * spread[1];
    tokens = [tokens[0] + per * lo, tokens[1] + per * hi];

    if (!ref) continue;
    if (!prices.has(ref)) {
      const parsed = parseModelRef(ref);
      prices.set(ref, parsed ? await resolvePrice(parsed.provider, parsed.model, ctx.config, ctx.openrouter).catch(() => null) : null);
    }
    const price = prices.get(ref);
    if (!price) {
      unpriced.add(ref);
      continue;
    }
    const one = costOf(price, { ...profile, cacheWrite: 0 });
    cost = [cost[0] + one * lo, cost[1] + one * hi];
  }
  return {
    tokens: [Math.round(tokens[0]), Math.round(tokens[1])],
    costUsd: unpriced.size ? null : cost,
    unpriced: [...unpriced],
    calibrated,
    models,
  };
}

/** A one-off action made of known jobs (a standing exam, a connection question, suggesting sources). */
export function estimateCalls(ctx: EstimateContext, parts: Part[]): Promise<Estimate> {
  return estimateParts(ctx, parts);
}

/** Building (or rebuilding) a roadmap once. `materialChars`: text the planner is given to plan from (a research space's material). */
export function estimatePlan(ctx: EstimateContext, materialChars = 0): Promise<Estimate> {
  // About four characters a token; a path through material often needs one repair (the sections each concept names).
  return estimateParts(ctx, [{ purpose: "plan", calls: materialChars ? [1, 3] : PLAN_CALLS, ...(materialChars ? { extraInput: Math.ceil(materialChars / 4) } : {}) }]);
}

/**
 * Preparing and running study sessions. One session spans its fewest to most calls per job; over
 * many sessions those even out, so a run of sessions uses the expected (middle) count per job.
 */
export function estimateSession(ctx: EstimateContext, sessions: [number, number] = [1, 1], /** Tokens of the goal's course document that each lesson is given to read (D97). */ documentTokens = 0): Promise<Estimate> {
  const { calls, calibrated } = sessionCalls(ctx);
  const many = sessions[1] > 1;
  const parts = Object.entries(calls).map(([purpose, c]) => {
    const mid = (c![0] + c![1]) / 2;
    return { purpose: purpose as Part["purpose"], calls: (many ? [mid, mid] : c!) as [number, number], ...(purpose === "lesson" && documentTokens ? { extraUntilCalibrated: documentTokens } : {}) };
  });
  return estimateParts(ctx, parts, sessions, calibrated);
}

/**
 * Sessions to finish a plan: its remaining hours over the length of a study time. A range,
 * since sessions run short or long and some concepts take extra passes.
 */
export function sessionsFor(remainingHours: number, sessionMinutes: number): [number, number] {
  const n = (remainingHours * 60) / Math.max(15, sessionMinutes);
  return [Math.max(0, Math.floor(n * 0.9)), Math.ceil(n * 1.25)];
}
