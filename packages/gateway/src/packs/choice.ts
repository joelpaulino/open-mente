import { z } from "zod";
import { jsonCall } from "../session/llm.ts";
import { openBook } from "./material.ts";
import type { GradeResult, PackContext } from "./types.ts";

/** A multiple-choice item, shared by packs. `correct` is the 0-based key. */
export interface ChoiceItem {
  type: "choice";
  prompt: string;
  options: string[];
  correct: number;
  /** For each option, the mistake that leads to it (null for the right one, or when not given). */
  mistakes?: (string | null)[] | null | undefined;
}

/** The fields every pack's multiple-choice item has (D102). */
export const choiceFields = {
  options: z.array(z.string().trim().min(1).max(500)).min(3).max(6),
  correct: z.coerce.number().int().min(0),
  // Feedback only: a list that can't be read is dropped, not a reason to lose the question.
  mistakes: z.array(z.string().trim().max(300).nullable()).max(6).nullish().catch(null),
};

/** Options are shuffled by code, so "all of the above" can't be an option. */
const POSITIONAL = /^\W*(all|none|both|neither|any|some)\s+of\s+(the\s+)?(above|these|them|those|options|answers|choices)\b/i;
/** "Both A and B", "A and C only": letters the learner never sees. */
const BY_LETTER = /^\W*([Bb]oth\s+|[Oo]nly\s+)?\(?[A-F]\)?(\s*(,|and|or|&)\s*\(?[A-F]\)?)+(\s+only)?\W*$/;

export function verifyChoice(item: ChoiceItem): string | null {
  const opts = item.options.map((o) => o.toLowerCase().trim());
  if (new Set(opts).size !== opts.length) return "duplicate options";
  if (item.correct >= item.options.length) return "the answer key points past the options";
  if (item.options.some((o) => POSITIONAL.test(o) || BY_LETTER.test(o))) return 'an option like "all of the above" depends on the order of the options';
  return null;
}

/**
 * The item with its options in a random order (D102): models put the right answer in the same
 * place too often. `parallel` names other lists that go option by option (math's `values`).
 * Mistakes that don't line up with the options are dropped.
 */
export function shuffleChoice<I extends ChoiceItem>(item: I, parallel: readonly (keyof I)[] = [], random: () => number = Math.random): I {
  const order = item.options.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const pick = <T>(list: readonly T[]) => order.map((i) => list[i]!);
  const out = { ...item, options: pick(item.options), correct: order.indexOf(item.correct) };
  out.mistakes = item.mistakes?.length === item.options.length ? pick(item.mistakes).map((m, i) => (i === out.correct ? null : m || null)) : null;
  for (const key of parallel) {
    const list = item[key];
    if (Array.isArray(list)) (out as Record<keyof I, unknown>)[key] = pick(list);
  }
  return out;
}

export function gradeChoice(item: ChoiceItem, response: string): GradeResult {
  const picked = Number.parseInt(response, 10);
  const ok = picked === item.correct;
  const mistake = ok ? null : item.mistakes?.[picked];
  return {
    correct: ok,
    score: ok ? 1 : 0,
    feedback: ok ? "Correct." : `Not quite. ${mistake ? `${mistake.replace(/[.\s]+$/, "")}. ` : ""}The answer is: ${item.options[item.correct]}`,
    grader: "deterministic",
  };
}

const KeyCheckSchema = z.object({ answers: z.array(z.coerce.number().int()) });

/**
 * Answer-key check: the grader model answers each multiple-choice question without seeing the
 * key. If it disagrees with the key, the question is ambiguous or wrong, so it's dropped.
 * Returns one reason (or null) per item; items that aren't multiple choice get null.
 */
export async function keyCheckChoices<I extends { type: string }>(items: I[], ctx: PackContext, skip?: (item: I) => boolean): Promise<(string | null)[]> {
  const choices = items.map((it, i) => ({ it, i })).filter((x): x is { it: I & ChoiceItem; i: number } => x.it.type === "choice" && !skip?.(x.it));
  const reasons: (string | null)[] = items.map(() => null);
  if (choices.length === 0) return reasons;
  const user = [
    // In a research space the questions are about the learner's material: the check reads it too.
    openBook(ctx) + 'Answer each multiple-choice question. Reply ONLY with JSON in a ```json code block: { "answers": [index, ...] } using 0-based option indexes, in order.',
    ...choices.map(({ it }, n) => `${n + 1}. ${it.prompt}\n${it.options.map((o, k) => `   ${k}) ${o}`).join("\n")}`),
  ].join("\n\n");
  const { value } = await jsonCall(ctx, "grader", "answer_check", "You are a careful subject expert taking a quiz. Choose the single best answer for each question.", user, KeyCheckSchema, {
    maxTokens: 2000,
  });
  choices.forEach(({ it, i }, n) => {
    if (value.answers[n] !== it.correct) reasons[i] = "an independent check chose a different answer, so the question may be ambiguous or its key wrong";
  });
  return reasons;
}

/**
 * The answer-key check for a pack whose other items are proved by code (math, programming,
 * writing briefs): when the check itself can't run, only the multiple-choice questions it covers
 * are dropped, not the problems beside them. `skip`: questions already proved another way.
 */
export async function keyCheckOnlyChoices<I extends { type: string }>(items: I[], ctx: PackContext, skip?: (item: I) => boolean): Promise<(string | null)[]> {
  try {
    return await keyCheckChoices(items, ctx, skip);
  } catch (err) {
    return items.map((it) => (it.type === "choice" && !skip?.(it) ? `couldn't run the answer-key check: ${(err as Error).message}` : null));
  }
}

/** A learner's answer in words, for whoever reads it next (the diagnosis of wrong answers): a multiple-choice pick is its option, not its number. */
export function answerText(item: { type: string; options?: unknown }, response: string): string {
  if (item.type !== "choice" || !Array.isArray(item.options)) return response;
  const picked = item.options[Number.parseInt(response, 10)];
  return typeof picked === "string" ? picked : response;
}
