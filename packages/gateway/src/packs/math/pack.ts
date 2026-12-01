import type { Config } from "../../config.ts";
import { chainFor, resolveTarget, streamWithFallback, type ModelTarget, type Streamer } from "../../models/runtime.ts";
import { extractJson } from "../../planner/draft.ts";
import type { ConceptView, Goal } from "../../state/store.ts";
import type { Verifier } from "../../verify/verifier.ts";
import { GeneratedSchema, isTrivialCheck, MathItemSchema, type MathItem, type MathItemType } from "./items.ts";
import { MATH_SYSTEM, mathUserPrompt } from "./prompt.ts";

export type PracticeProgress =
  | { stage: "generating"; round: number }
  | { stage: "verifying"; checked: number; total: number }
  | { stage: "rejected"; reason: string };

export interface Rejection {
  reason: string;
  item: unknown;
}

const EXACT = 1e-9;

/** Prove a generated item correct with SymPy / by running its reference solution. */
export async function verifyItem(verifier: Verifier, item: MathItem): Promise<string | null> {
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
 * Generate practice for a math concept: the drill model chain writes items, the verifier proves
 * each one, and only verified items are returned. Retries to fill the requested count.
 */
export async function generateMathItems(opts: {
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
}): Promise<{ items: MathItem[]; rejected: Rejection[]; model: string | null }> {
  const progress = opts.onProgress ?? (() => {});
  const types = opts.types ?? ["numeric", "expression", "code"];
  const verified: MathItem[] = [];
  const rejected: Rejection[] = [];
  const avoid = [...(opts.avoid ?? [])];
  // Models repeat themselves across rounds; a repeated problem is rejected, not shown twice.
  const norm = (p: string) => p.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const seen = new Set(avoid.map(norm));
  let model: string | null = null;

  for (let round = 1; round <= (opts.maxRounds ?? 3) && verified.length < opts.count; round++) {
    if (opts.signal?.aborted) break;
    progress({ stage: "generating", round });
    const need = opts.count - verified.length;
    const result = await streamWithFallback(
      opts.streamer,
      chainFor(opts.config, "drill"),
      opts.config,
      {
        systemPrompt: MATH_SYSTEM,
        messages: [
          {
            role: "user",
            // Ask for a few extra: some will fail verification.
            content: mathUserPrompt({ goal: opts.goal, concept: opts.concept, count: need + Math.ceil(need / 2), difficulty: opts.difficulty, types, avoid }),
            timestamp: Date.now(),
          },
        ],
      },
      () => {},
      opts.resolve ?? resolveTarget,
      { maxTokens: 16_000, ...(opts.signal ? { signal: opts.signal } : {}) },
    );
    model = result.ref;

    let raw: unknown[];
    try {
      raw = GeneratedSchema.parse(extractJson(result.text)).items;
    } catch (err) {
      rejected.push({ reason: `unreadable reply: ${(err as Error).message}`, item: null });
      progress({ stage: "rejected", reason: "The model's reply wasn't valid JSON." });
      continue;
    }

    for (let i = 0; i < raw.length && verified.length < opts.count; i++) {
      progress({ stage: "verifying", checked: i + 1, total: raw.length });
      const parsed = MathItemSchema.safeParse(raw[i]);
      if (!parsed.success) {
        rejected.push({ reason: `malformed: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`, item: raw[i] });
        continue;
      }
      if (seen.has(norm(parsed.data.prompt))) {
        rejected.push({ reason: "repeats an existing problem", item: parsed.data });
        continue;
      }
      if (!types.includes(parsed.data.type)) {
        rejected.push({ reason: `type ${parsed.data.type} not requested`, item: raw[i] });
        continue;
      }
      let reason: string | null;
      try {
        reason = await verifyItem(opts.verifier, parsed.data);
      } catch (err) {
        reason = `verification failed: ${(err as Error).message}`;
      }
      if (reason) {
        rejected.push({ reason, item: parsed.data });
        progress({ stage: "rejected", reason });
        continue;
      }
      verified.push(parsed.data);
      avoid.push(parsed.data.prompt);
      seen.add(norm(parsed.data.prompt));
    }
  }
  return { items: verified, rejected, model };
}

export interface GradeResult {
  correct: boolean;
  score: number;
  feedback: string;
  /** Code items: which tests failed. */
  failures?: { test: string; error: string }[];
}

/** Deterministic grading against the verified answer. */
export async function gradeMathItem(verifier: Verifier, item: MathItem, response: string): Promise<GradeResult> {
  if (item.type === "code") {
    const r = await verifier.call<{ passed: number; total: number; error?: string; failures?: { test: string; error: string }[] }>(
      "om_run_code",
      [response, item.tests],
      15_000,
    );
    const score = r.total ? r.passed / r.total : 0;
    if (r.error) return { correct: false, score: 0, feedback: `Your code didn't run: ${r.error}` };
    return {
      correct: r.passed === r.total,
      score,
      feedback: r.passed === r.total ? `All ${r.total} tests pass.` : `${r.passed} of ${r.total} tests pass.`,
      failures: r.failures ?? [],
    };
  }
  const rel = item.type === "numeric" ? (item.tolerance ?? 1e-6) : 1e-9;
  const r = await verifier.call<{ correct: boolean; parsed: string | null; feedback: string | null }>("om_grade", [
    item.type,
    response,
    item.answer,
    item.type === "expression" ? item.variables : [],
    rel,
    1e-9,
  ]);
  if (r.feedback) return { correct: false, score: 0, feedback: r.feedback };
  return {
    correct: r.correct,
    score: r.correct ? 1 : 0,
    feedback: r.correct ? "Correct." : `Not quite. I read your answer as ${r.parsed}.`,
  };
}
