import type { ConceptView, Goal } from "../../state/store.ts";
import { CodeItemSchema, publicView, type MathItem } from "../math/items.ts";
import { gradeMathItem, verifyItem } from "../math/pack.ts";
import type { Pack } from "../types.ts";

type CodeItem = Extract<MathItem, { type: "code" }>;

export const PROGRAMMING_SYSTEM = `You write programming exercises for OpenMente, a personal tutor. Each exercise is run by a computer before the learner sees it: your reference solution must pass every test, and the starter code must fail at least one.

Return ONLY a JSON object in a \`\`\`json code block: { "items": [ ... ] }. Each item:
{ "type": "code", "prompt": "...", "starter": "def first_word(s):\\n    pass", "reference": "def first_word(s):\\n    return s.split()[0] if s.split() else ''", "tests": "assert first_word('hello world') == 'hello'\\nassert first_word('') == ''", "solution": "...", "hints": ["..."], "difficulty": 2 }

Rules:
- Python 3 only, standard library only (no numpy, no network, no files, no input()). The learner writes a function (or a small class) that the tests call.
- "tests" are assert statements, one per line: at least 3, covering the normal case and an edge case (empty input, zero, one element, ...).
- "starter" has the exact signature the tests call and a body that doesn't solve it (usually pass).
- The exercise practices exactly the concept described, at the requested difficulty (1 = routine, 2 = standard, 3 = challenging). Vary the tasks; don't repeat one with new names.
- "prompt" says what the function takes and returns, with one example. "prompt" and "solution" are Markdown; put code in backticks or fenced blocks. The solution explains the idea and shows the reference.
- Write prompts, hints and solutions in the learner's language; keep code identifiers in English.`;

export function programmingUserPrompt(opts: { goal: Goal; concept: ConceptView; count: number; difficulty: number; avoid: string[] }): string {
  const { goal, concept } = opts;
  return [
    `Learner's goal: ${goal.statement} (target: ${goal.targetLevel}${goal.targetNote ? ` — ${goal.targetNote}` : ""})`,
    `Learner's language: ${goal.language}`,
    `Concept: ${concept.title}`,
    `Mastery means: ${concept.masteryCriteria}`,
    concept.openMisconceptions.length ? `Known misconceptions to target: ${concept.openMisconceptions.join("; ")}` : null,
    `Write ${opts.count} exercises at difficulty ${opts.difficulty}.`,
    opts.avoid.length ? `Don't repeat these existing exercises:\n${opts.avoid.map((p) => `- ${p.slice(0, 160)}`).join("\n")}` : null,
    "Reply with the JSON only.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Programming concepts (R1): Python exercises proven by running a reference solution against tests. */
export const programmingPack: Pack<CodeItem> = {
  id: "programming",
  types: ["code"],
  schema: CodeItemSchema,
  system: PROGRAMMING_SYSTEM,
  userPrompt: (o) => programmingUserPrompt(o),
  needsVerifier: true,
  async verify(item, ctx) {
    if (!ctx.verifier) return { reason: "the code checker isn't available" };
    const reason = await verifyItem(ctx.verifier, item);
    return reason ? { reason } : { item };
  },
  grade: (item, response, ctx) => gradeMathItem(ctx.verifier!, item, response),
  publicView: (item) => ({ ...publicView(item) }),
  revealView: () => ({}),
  expectedText: () => "(see tests)",
};
