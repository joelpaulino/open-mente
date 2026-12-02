import { secondOpinionConfig } from "../api/practice.ts";
import type { Config } from "../config.ts";
import type { ModelTarget, Streamer } from "../models/runtime.ts";
import { gradeOpenAnswer } from "../session/grading.ts";
import { StateError, type Store } from "../state/store.ts";
import { withUsage } from "../usage/scope.ts";
import { getSource, type LibrarySource } from "./library.ts";

/**
 * Vetting sources (N4, DESIGN §13b): in a network, the learner chooses the nodes, so judging a
 * source is part of the skill. Before relying on a source they can assess it against a fixed
 * rubric; the answer is graded by the grader model (a second opinion on request) and recorded with
 * the source. It is evidence for no concept, so it never moves mastery or standing.
 * The question and rubric are fixed in code: the same standard for every source, and no model call
 * to ask.
 */

export const VETTING_RUBRIC = [
  "says who wrote or made it, and why they can (or can't) be trusted on this subject",
  "says how it supports its claims: proofs, data, citations, demonstrations, or bare assertion",
  "names at least one limitation, bias, gap or thing it gets wrong or leaves out",
  "says how they'll use it and what they'd check against another source",
] as const;

export function vettingQuestion(s: Pick<LibrarySource, "title" | "kind">): string {
  const what = s.kind === "person" ? "this person or group" : "this source";
  return `Before you rely on "${s.title}": who is behind ${what}, and why should you trust them on this subject? How does it back up what it says? What does it leave out, get wrong, or lean towards? And how will you use it — what would you check somewhere else?`;
}

export interface VettingDeps {
  store: Store;
  streamer: Streamer;
  config: () => Promise<Config>;
  resolve?: (ref: string, config: Config) => Promise<ModelTarget>;
  now?: () => Date;
}

const llm = (deps: VettingDeps, config: Config) => ({ streamer: deps.streamer, config, ...(deps.resolve ? { resolve: deps.resolve } : {}) });

/** Grade the learner's assessment of a confirmed source and keep it with the source (replacing an earlier one). */
export async function assessSource(deps: VettingDeps, sourceId: number, response: string): Promise<LibrarySource> {
  const { store } = deps;
  const source = getSource(store, sourceId);
  if (source.status !== "active") throw new StateError("conflict", "Keep the resource first; then you can assess it.");
  const goal = store.getGoal(source.goalId);
  const config = await deps.config();
  const g = await withUsage({ goalId: goal.id, feature: "vetting" }, () => gradeOpenAnswer(llm(deps, config), goal, { question: vettingQuestion(source), rubric: [...VETTING_RUBRIC] }, response, []));
  getSource(store, sourceId); // it may have been removed while the model was grading
  store.db.run(
    `INSERT INTO source_assessments (source_id, response, score, feedback, grader_model, answered_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (source_id) DO UPDATE SET response = excluded.response, score = excluded.score, feedback = excluded.feedback,
       grader_model = excluded.grader_model, answered_at = excluded.answered_at, original_score = NULL, appeal_model = NULL, appealed_at = NULL`,
    sourceId,
    response,
    g.score,
    g.feedback,
    g.model,
    (deps.now?.() ?? new Date()).toISOString(),
  );
  return getSource(store, sourceId);
}

/** "This grade looks wrong": a second model grades the same assessment afresh; its grade stands. Once. */
export async function appealAssessment(deps: VettingDeps, sourceId: number): Promise<LibrarySource> {
  const { store } = deps;
  const source = getSource(store, sourceId);
  const row = store.db.get<{ response: string; grader_model: string | null; appealed_at: string | null }>("SELECT response, grader_model, appealed_at FROM source_assessments WHERE source_id = ?", sourceId);
  if (!row) throw new StateError("conflict", "Assess the resource first.");
  if (row.appealed_at) throw new StateError("conflict", "This assessment already has a second opinion.");
  const second = secondOpinionConfig(await deps.config(), row.grader_model);
  if (!second.model) throw new StateError("conflict", "Connect a model first.");
  const goal = store.getGoal(source.goalId);
  const g = await withUsage({ goalId: goal.id, feature: "vetting" }, () => gradeOpenAnswer(llm(deps, second.config), goal, { question: vettingQuestion(source), rubric: [...VETTING_RUBRIC] }, row.response, []));
  const changed = store.db.run(
    "UPDATE source_assessments SET original_score = score, score = ?, feedback = ?, appeal_model = ?, appealed_at = ? WHERE source_id = ? AND appealed_at IS NULL AND response = ?",
    g.score,
    g.feedback,
    g.model,
    (deps.now?.() ?? new Date()).toISOString(),
    sourceId,
    row.response,
  ).changes;
  if (!changed) throw new StateError("conflict", "This assessment changed while the second opinion was being written. Try again.");
  return getSource(store, sourceId);
}
