import type { ArtLibrary } from "../art/library.ts";
import type { z } from "zod";
import type { Config } from "../config.ts";
import type { ModelTarget, Streamer } from "../models/runtime.ts";
import type { ConceptView, Goal } from "../state/store.ts";
import type { Verifier } from "../verify/verifier.ts";

export interface PackContext {
  /** Museum artworks and the learner's images (visual-art pack). */
  art?: ArtLibrary | undefined;
  /** What `gather` found for this generation run (e.g. the candidate artworks). */
  material?: unknown;
  streamer: Streamer;
  config: Config;
  verifier?: Verifier | undefined;
  goal: Goal;
  /** What the class says of itself (`Store.classSays`: the goal and its parents, their syllabus, course document and roadmap). */
  ancestors?: readonly { statement: string; targetNote: string | null }[];
  resolve?: (ref: string, config: Config) => Promise<ModelTarget>;
  signal?: AbortSignal;
  /** Passages the learner pasted from their own sources for this concept (N1b): facts are checked against them. */
  sourceTexts?: readonly { title: string; excerpt: string }[];
}

export interface GradeResult {
  correct: boolean;
  score: number;
  feedback: string;
  /** Who decided: code (SymPy, tests, answer key) or a model with a rubric. */
  grader: "deterministic" | "llm";
  failures?: { test: string; error: string }[];
  /** The model that graded (model-graded answers only). */
  model?: string;
  /**
   * The answer couldn't be read (written in a way the checker doesn't understand), which isn't the same as wrong
   * (CK8): nothing is recorded, and the learner is asked to write it again.
   */
  unreadable?: boolean;
}

export interface BaseItem {
  type: string;
  prompt: string;
  solution: string;
  hints: string[];
  difficulty: number;
}

/**
 * A subject pack (DESIGN §9): how to write practice items for a concept, prove them before a
 * learner sees them, grade answers, and what the browser may see before and after an attempt.
 */
export interface Pack<I extends BaseItem = BaseItem> {
  id: string;
  types: readonly string[];
  /** The kinds of problem this goal and concept get, when not all of them (math: no programming unless the class has it). */
  typesFor?(goal: Goal, concept: ConceptView, classSays: readonly { statement: string; targetNote: string | null }[]): readonly string[];
  schema: z.ZodType<I>;
  system: string;
  userPrompt(opts: { goal: Goal; concept: ConceptView; count: number; difficulty: number; types: readonly string[]; avoid: string[]; material?: string }): string;
  /**
   * Find what the items must be about before writing them (visual art: real public-domain works).
   * `prompt` goes to the writer; `material` reaches verify() as ctx.material. Null: nothing found.
   */
  gather?(ctx: PackContext, concept: ConceptView): Promise<{ prompt: string; material: unknown } | null>;
  /** Prove one item. Returns the (possibly enriched) item, or why it was rejected. */
  verify(item: I, ctx: PackContext): Promise<{ item: I } | { reason: string }>;
  /** Optional batch check across items (e.g. an independent model answering multiple choice). */
  verifyBatch?(items: I[], ctx: PackContext): Promise<(string | null)[]>;
  grade(item: I, response: string, ctx: PackContext): Promise<GradeResult>;
  /** Fields safe to show before an attempt. */
  publicView(item: I): Record<string, unknown>;
  /** Extra fields revealed after an attempt (answer key, balanced coefficients, ...). */
  revealView(item: I): Record<string, unknown>;
  /** The correct answer as text, for diagnosing wrong answers. */
  expectedText(item: I): string;
  /** Needs the SymPy verifier to generate or grade. */
  needsVerifier: boolean;
  /**
   * Refuse a response that isn't an answer yet (e.g. a revision with no changes): the message is
   * shown and nothing is recorded or graded. Null: grade it.
   */
  precheck?(item: I, response: string): string | null;
  /** Typical minutes a learner spends on one item; sizes a session's practice. Default 5. */
  minutesPerItem?: number;
  /** Its questions state facts a source can contradict (history): check them against the learner's pasted sources (N1b). */
  checkedAgainstSources?: boolean;
  /** Every fact the item's key asserts, for the source check: more than `expectedText` when the key holds facts the answer doesn't show (a chronology's years). */
  factsText?(item: I): string;
  /** Graded by a model, so the learner may ask for a second opinion (P2). Absent: never. */
  appealable?(item: I): boolean;
}
