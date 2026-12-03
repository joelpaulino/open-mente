import { z } from "zod";
import { jsonCall } from "../session/llm.ts";
import { openBook } from "./material.ts";
import type { GradeResult, PackContext } from "./types.ts";

/** A multiple-choice item, shared by packs (science, history). `correct` is the 0-based key. */
export interface ChoiceItem {
  type: "choice";
  prompt: string;
  options: string[];
  correct: number;
}

export function verifyChoice(item: ChoiceItem): string | null {
  const opts = item.options.map((o) => o.toLowerCase().trim());
  if (new Set(opts).size !== opts.length) return "duplicate options";
  if (item.correct >= item.options.length) return "the answer key points past the options";
  return null;
}

export function gradeChoice(item: ChoiceItem, response: string): GradeResult {
  const picked = Number.parseInt(response, 10);
  const ok = picked === item.correct;
  return {
    correct: ok,
    score: ok ? 1 : 0,
    feedback: ok ? "Correct." : `Not quite. The answer is: ${item.options[item.correct]}`,
    grader: "deterministic",
  };
}

const KeyCheckSchema = z.object({ answers: z.array(z.coerce.number().int()) });

/**
 * Answer-key check: the grader model answers each multiple-choice question without seeing the
 * key. If it disagrees with the key, the question is ambiguous or wrong, so it's dropped.
 * Returns one reason (or null) per item; items that aren't multiple choice get null.
 */
export async function keyCheckChoices<I extends { type: string }>(items: I[], ctx: PackContext): Promise<(string | null)[]> {
  const choices = items.map((it, i) => ({ it, i })).filter((x): x is { it: I & ChoiceItem; i: number } => x.it.type === "choice");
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
