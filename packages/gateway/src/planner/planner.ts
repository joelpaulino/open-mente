import type { Config } from "../config.ts";
import { chainFor, resolveTarget, streamWithFallback, type ModelTarget, type Streamer } from "../models/runtime.ts";
import type { Goal, Profile } from "../state/store.ts";
import { DraftSchema, draftStudyHours, extractJson, resolveSameAs, validateDraft, type Draft, type OtherConcept } from "./draft.ts";
import { PLANNER_SYSTEM, plannerUserPrompt, repairPrompt, type ParentTopic, type Source } from "./prompt.ts";
import { timeFit, type TimeFit } from "./timefit.ts";
import { z } from "zod";
import { withUsage } from "../usage/scope.ts";

export type PlanProgress =
  | { stage: "thinking" }
  | { stage: "writing"; chars: number }
  | { stage: "checking" }
  | { stage: "repairing"; attempt: number; problems: string[] };

export interface PlanResult {
  draft: Draft;
  timeFit: TimeFit;
  model: string;
  attempts: number;
}

export class PlannerError extends Error {
  readonly problems: string[];
  constructor(message: string, problems: string[] = []) {
    super(message);
    this.problems = problems;
  }
}

/** Planning needs room: a full roadmap is several thousand tokens, plus thinking. */
const PLANNER_MAX_TOKENS = 32_000;
export const MAX_REPAIRS = 2;

function parse(text: string, check?: (draft: Draft) => string[]): { draft?: Draft; problems: string[] } {
  let raw: unknown;
  try {
    raw = extractJson(text);
  } catch (err) {
    return { problems: [(err as Error).message] };
  }
  const parsed = DraftSchema.safeParse(raw);
  if (!parsed.success) {
    return { problems: parsed.error.issues.slice(0, 15).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
  }
  return { draft: parsed.data, problems: [...validateDraft(parsed.data), ...(check?.(parsed.data) ?? [])] };
}

/**
 * Generate a roadmap draft with the planner model chain (role "planner" → primary → fallbacks).
 * The model proposes; code validates structure and asks for repairs; code computes time fit.
 */
export interface PlanOptions {
  streamer: Streamer;
  config: Config;
  goal: Goal;
  profile: Profile | null;
  sources: Source[];
  feedback?: string | null;
  /** What the learner has already proven, from their standing (K5). */
  known?: string | null;
  /** A sub-goal (H2): the larger goal and the roadmap item this one expands. */
  parent?: ParentTopic | null;
  /** A research space (RS1): the rules for planning a path through the material given as `sources`. */
  material?: string | null;
  /** What the learner's other goals already contain (D93): a concept the roadmap needs that is one of these is marked as the same, not planned again. */
  others?: readonly OtherConcept[] | null;
  /** Topics of the roadmap being replaced that a goal of the learner's covers (D96). */
  covered?: readonly { title: string; goal: string }[] | null;
  /** More that a draft must satisfy (a space: every concept names real sections); problems go back to the model like any other. */
  check?: (draft: Draft) => string[];
  onProgress?: (p: PlanProgress) => void;
  signal?: AbortSignal;
  resolve?: (ref: string, config: Config) => Promise<ModelTarget>;
  today?: Date;
}

export function generatePlan(opts: PlanOptions): Promise<PlanResult> {
  return withUsage({ purpose: "plan", role: "planner", goalId: opts.goal.id }, () => planWithRepairs(opts));
}

async function planWithRepairs(opts: PlanOptions): Promise<PlanResult> {
  const chain = chainFor(opts.config, "planner");
  const progress = opts.onProgress ?? (() => {});
  let prompt = plannerUserPrompt(opts);
  let lastProblems: string[] = [];

  for (let attempt = 0; attempt <= MAX_REPAIRS; attempt++) {
    let chars = 0;
    const result = await streamWithFallback(
      opts.streamer,
      chain,
      opts.config,
      { systemPrompt: PLANNER_SYSTEM, messages: [{ role: "user", content: prompt, timestamp: Date.now() }] },
      (d) => {
        chars += d.length;
        progress({ stage: "writing", chars });
      },
      opts.resolve ?? resolveTarget,
      {
        maxTokens: PLANNER_MAX_TOKENS,
        onThinking: () => progress({ stage: "thinking" }),
        ...(opts.signal ? { signal: opts.signal } : {}),
      },
    );

    progress({ stage: "checking" });
    const parsed = parse(result.text, opts.check);
    const problems = parsed.problems;
    // Which of the learner's other concepts the model pointed at is settled by code, not taken on its word.
    // (Which goal covers a topic is the learner's doing, D96: nothing the planner writes there is kept.)
    const draft = parsed.draft ? resolveSameAs({ ...parsed.draft, concepts: parsed.draft.concepts.map((c) => ({ ...c, coveredBy: null })) }, opts.others ?? []) : undefined;
    if (draft && problems.length === 0) {
      const profileWeeklyHours = (opts.profile?.slots ?? []).reduce((s, x) => s + x.minutes, 0) / 60;
      return {
        draft,
        timeFit: timeFit({
          studyHours: draftStudyHours(draft.concepts),
          weeklyHours: opts.goal.weeklyHours,
          deadline: opts.goal.deadline,
          profileWeeklyHours,
          ...(opts.today ? { today: opts.today } : {}),
        }),
        model: result.ref,
        attempts: attempt + 1,
      };
    }
    if (result.stopReason === "length") {
      problems.unshift("Your reply was cut off before it finished. Use fewer, larger concepts and shorter text.");
    }
    lastProblems = problems;
    if (attempt < MAX_REPAIRS) {
      progress({ stage: "repairing", attempt: attempt + 1, problems });
      prompt = `${plannerUserPrompt(opts)}\n\n${repairPrompt(result.text, problems)}`;
    }
  }
  throw new PlannerError(
    `The model couldn't produce a valid roadmap after ${MAX_REPAIRS + 1} tries. A stronger planner model usually fixes this.`,
    lastProblems,
  );
}

/** Shape stored in the plans table. */
export const StoredPlanSchema = z.object({
  draft: DraftSchema,
  timeFit: z.custom<TimeFit>(),
  model: z.string(),
  attempts: z.number(),
  feedback: z.string().nullish(),
});
export type StoredPlan = z.infer<typeof StoredPlanSchema>;
