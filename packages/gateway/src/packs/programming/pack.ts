import { z } from "zod";
import { atMost, text as lenientText } from "../../lenient.ts";
import type { ConceptView, Goal } from "../../state/store.ts";
import { choiceFields, gradeChoice, keyCheckOnlyChoices, shuffleChoice, verifyChoice } from "../choice.ts";
import { CodeItemSchema, publicView } from "../math/items.ts";
import { gradeMathItem, verifyItem } from "../math/pack.ts";
import type { Pack } from "../types.ts";
import type { Verifier } from "../../verify/verifier.ts";
import { audienceLines } from "../../learner/band.ts";

/**
 * Multiple choice (D102). With `code`, the question is what the program prints: the key is its
 * real output and no other option is. Without, it is a question about an idea, checked like any
 * pack's multiple choice (an independent model must choose the keyed answer).
 */
const ProgrammingChoiceSchema = z.object({
  type: z.literal("choice"),
  prompt: z.string().trim().min(5).max(4000),
  solution: lenientText(6000, 5),
  hints: atMost(4, lenientText(600, 2)).default([]),
  difficulty: z.coerce.number().int().min(1).max(3).catch(2),
  ...choiceFields,
  code: z.string().trim().min(5).max(4000).nullish(),
});

export const ProgrammingItemSchema = z.discriminatedUnion("type", [CodeItemSchema, ProgrammingChoiceSchema]);
export type ProgrammingItem = z.infer<typeof ProgrammingItemSchema>;
type ProgrammingChoice = Extract<ProgrammingItem, { type: "choice" }>;

/** Output as compared: line ends and trailing space don't make an option right or wrong. */
const output = (s: string) => s.replace(/\r/g, "").split("\n").map((l) => l.trimEnd()).join("\n").trim();

export const PROGRAMMING_SYSTEM = `You write programming exercises for OpenMente, a personal tutor. Each exercise is run by a computer before the learner sees it: your reference solution must pass every test, and the starter code must fail at least one.

Return ONLY a JSON object in a \`\`\`json code block: { "items": [ ... ] }. Each item is one of:

1. Write a function:
{ "type": "code", "prompt": "...", "starter": "def first_word(s):\\n    pass", "reference": "def first_word(s):\\n    return s.split()[0] if s.split() else ''", "tests": "assert first_word('hello world') == 'hello'\\nassert first_word('') == ''", "solution": "...", "hints": ["..."], "difficulty": 2 }

2. Multiple choice (reading code, or an idea; at most one exercise in four):
{ "type": "choice", "prompt": "What does this program print?", "code": "xs = [1, 2, 3]\\nys = xs\\nys.append(4)\\nprint(len(xs))", "options": ["4", "3", "An error", "None"], "correct": 0, "mistakes": [null, "This treats ys as a copy of xs.", "...", "..."], "solution": "...", "hints": [], "difficulty": 1 }

Rules:
- Multiple choice has four options, one correct; "correct" is its 0-based index. "mistakes" has one entry per option: for a wrong option, the mistake or misconception that leads to it, in a short sentence said to the learner ("This forgets that ..."); null for the correct option. Never "all of the above" or "none of the above": the options are shown in a random order. When the question is what a program prints, put the whole program in "code" (not in the prompt: the app shows it) and make each option exactly what would be printed; the app runs the code and keeps the question only if the keyed option is the real output. The program must run without an error and print something, at the top level (no \`if __name__ == "__main__"\` guard). For a question about an idea, set "code" to null.
- Python 3 only, standard library only (no numpy, no network, no files, no input()). The learner writes a function (or a small class) that the tests call.
- "tests" are assert statements, one per line: at least 3, covering the normal case and an edge case (empty input, zero, one element, ...).
- "starter" has the exact signature the tests call and a body that doesn't solve it (usually pass).
- The exercise practices exactly the concept described, at the requested difficulty (1 = routine, 2 = standard, 3 = challenging). Vary the tasks; don't repeat one with new names.
- "prompt" says what the function takes and returns, with one example. "prompt" and "solution" are Markdown; put code in backticks or fenced blocks. The solution explains the idea and shows the reference.
- Write prompts, hints and solutions in the learner's language; keep code identifiers in English.`;

export function programmingUserPrompt(opts: { goal: Goal; concept: ConceptView; count: number; difficulty: number; types: readonly string[]; avoid: string[] }): string {
  const { goal, concept } = opts;
  return [
    `Learner's goal: ${goal.statement} (target: ${goal.targetLevel}${goal.targetNote ? ` — ${goal.targetNote}` : ""})`,
    `Learner's language: ${goal.language}`,
    ...audienceLines(goal),
    `Concept: ${concept.title}`,
    `Mastery means: ${concept.masteryCriteria}`,
    concept.openMisconceptions.length ? `Known misconceptions to target: ${concept.openMisconceptions.join("; ")}` : null,
    `Write ${opts.count} exercises at difficulty ${opts.difficulty}. Allowed types: ${opts.types.join(", ")}.`,
    opts.avoid.length ? `Don't repeat these existing exercises:\n${opts.avoid.map((p) => `- ${p.slice(0, 160)}`).join("\n")}` : null,
    "Reply with the JSON only.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Programming concepts (R1): Python exercises proven by running a reference solution against tests. */
export const programmingPack: Pack<ProgrammingItem> = {
  id: "programming",
  types: ["code", "choice"],
  schema: ProgrammingItemSchema,
  system: PROGRAMMING_SYSTEM,
  userPrompt: (o) => programmingUserPrompt(o),
  needsVerifier: true,
  async verify(item, ctx) {
    if (!ctx.verifier) return { reason: "the code checker isn't available" };
    if (item.type === "choice") return verifyProgrammingChoice(ctx.verifier, item);
    const reason = await verifyItem(ctx.verifier, item);
    return reason ? { reason } : { item };
  },
  /** Multiple choice about an idea: an independent grader-model pass must pick the keyed answer. One proved by running its program needs no second opinion. */
  verifyBatch: (items, ctx) => keyCheckOnlyChoices(items, ctx, (it) => it.type === "choice" && !!it.code),
  grade: async (item, response, ctx) => (item.type === "choice" ? gradeChoice(item, response) : gradeMathItem(ctx.verifier!, item, response)),
  publicView: (item) => (item.type === "choice" ? { type: item.type, prompt: item.prompt, hints: item.hints, difficulty: item.difficulty, options: item.options } : { ...publicView(item) }),
  revealView: (item) => (item.type === "choice" ? { correctIndex: item.correct } : {}),
  expectedText: (item) => (item.type === "choice" ? (item.options[item.correct] ?? "") : "(see tests)"),
};

/** Prove a multiple-choice item: with code, by running it. Returns it shuffled, the code shown under the prompt. */
async function verifyProgrammingChoice(verifier: Verifier, item: ProgrammingChoice): Promise<{ item: ProgrammingChoice } | { reason: string }> {
  const reason = verifyChoice(item);
  if (reason) return { reason };
  if (!item.code) return { item: shuffleChoice(item) };
  const shown = `${item.prompt}\n\n\`\`\`python\n${item.code}\n\`\`\``;
  // The stored prompt must still be one this pack can read back.
  if (shown.length > 4000) return { reason: "the program is too long to show" };
  if (item.code.includes("```")) return { reason: "the program can't be shown in a code block" };
  const run = await verifier.call<{ error?: string; stdout?: string }>("om_run_code", [item.code, "pass"]);
  if (run.error) return { reason: `the program doesn't run: ${run.error}` };
  const printed = output(run.stdout ?? "");
  if (!printed) return { reason: "the program prints nothing" };
  if (output(item.options[item.correct]!) !== printed) return { reason: `the keyed option isn't what the program prints (${printed.slice(0, 80)})` };
  if (item.options.some((o, i) => i !== item.correct && output(o) === printed)) return { reason: "two options are what the program prints" };
  // What is shown is what was run: the code goes under the prompt, whatever the prompt quoted.
  return { item: shuffleChoice({ ...item, prompt: shown }) };
}
