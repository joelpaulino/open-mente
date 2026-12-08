import { DRAW_VECTORS_RULE } from "../../session/suggested.ts";
import type { ConceptView, Goal } from "../../state/store.ts";
import type { MathItemType } from "./items.ts";
import { audienceLines } from "../../learner/band.ts";
import { DRAWINGS_HELP } from "../../draw/drawings.ts";

export const MATH_SYSTEM = `You write practice problems for OpenMente, a personal math tutor. Every problem is checked by a computer before the learner sees it, so each must carry its own proof of correctness.

Return ONLY a JSON object in a \`\`\`json code block: { "items": [ ... ] }. Each item is one of:

1. Numeric answer:
{ "type": "numeric", "prompt": "...", "answer": "9", "check": "integrate(x**2, (x, 0, 3))", "tolerance": null, "solution": "...", "hints": ["..."], "difficulty": 2 }

2. Expression answer (a formula in the given variables):
{ "type": "expression", "prompt": "...", "answer": "2*x*cos(x**2)", "variables": ["x"], "check": "diff(sin(x**2), x)", "solution": "...", "hints": ["..."], "difficulty": 2 }

3. Multiple choice (use it when telling the right result from the results of common mistakes is the point; at most one problem in four):
{ "type": "choice", "prompt": "...", "options": ["$3/4$", "$4/3$", "$1/4$", "$3/8$"], "values": ["3/4", "4/3", "1/4", "3/8"], "correct": 0, "mistakes": [null, "This turns the fraction upside down.", "...", "..."], "check": "Rational(6, 8)", "variables": [], "solution": "...", "hints": [], "difficulty": 1 }

Rules:
- Multiple choice has four options, one correct; "correct" is its 0-based index. Each wrong option is what a specific, common mistake produces. "mistakes" has one entry per option: for a wrong option, the mistake or misconception that leads to it, in a short sentence said to the learner ("This forgets that ..."); null for the correct option. Never "all of the above" or "none of the above": the options are shown in a random order. When the options are numbers or formulas, "values" gives each one as plain math (like "answer"), in the same order, and "check" computes the correct one; list the symbols used in "variables". When the options are statements, set "values" and "check" to null.
- "check" is a SymPy expression that COMPUTES the answer independently from the problem's data (integrate, diff, solve, limit, Matrix(...).det(), .eigenvals(), binomial, Rational, summation, ...). Never just restate the answer as a number. Use Rational(1, 3) for exact fractions.
- "answer" is what a learner would type: plain math like 3/4, 2*sqrt(2), x^2 + 1, or [[1,2],[3,4]] for a matrix. A set of values (e.g. all eigenvalues) may be written as a list: [2, 3].
- Numeric answers should be exact when the math is exact. Use "tolerance" (relative, e.g. 0.001) only for answers that are genuinely decimal.
- Never ask the learner to write a program or a function, in any language, unless "code" is among the allowed types: this is mathematics, answered with a number, an expression or a choice. A computational idea (an algorithm, a recurrence) is practised by carrying it out on given numbers.
- "prompt" and "solution" are Markdown with LaTeX in $...$ (inline) or $$...$$ (display). The solution is a short worked solution a tutor would write.
- ${DRAW_VECTORS_RULE} In a problem it goes in "prompt" (the vectors the problem gives) or in "solution" (the result drawn), never the answer in the prompt's picture.
- Drawings, in a "prompt" or a "solution" only (never in an option, an answer or a hint). ${DRAWINGS_HELP} The drawing can be what the question is about ("How many counters are in the frame?").
- Problems must practice exactly the concept described, at the requested difficulty (1 = routine, 2 = standard, 3 = challenging). Vary them; don't repeat a problem with new numbers.
- Write prompts, hints and solutions in the learner's language.`;

/** The one more kind of problem a math class with programming in it gets: said only then. */
const CODE_TYPE = `This class has programming in it, so a problem may also be a Python function to write, where writing it is the point (at most one problem in three):
{ "type": "code", "prompt": "...", "starter": "def det2(m):\\n    # m is a 2x2 list of lists\\n    pass", "reference": "def det2(m):\\n    return m[0][0]*m[1][1] - m[0][1]*m[1][0]", "tests": "assert det2([[1,2],[3,4]]) == -2\\nassert det2([[2,0],[0,3]]) == 6", "solution": "...", "hints": ["..."], "difficulty": 2 }
"tests" are assert statements, one per line, that the reference passes and the starter fails. Use only the Python standard library (no numpy).`;

export function mathUserPrompt(opts: {
  goal: Goal;
  concept: ConceptView;
  count: number;
  difficulty: number;
  types: MathItemType[];
  avoid: string[];
}): string {
  const { goal, concept } = opts;
  return [
    `Learner's goal: ${goal.statement} (target: ${goal.targetLevel}${goal.targetNote ? ` — ${goal.targetNote}` : ""})`,
    `Learner's language: ${goal.language}`,
    ...audienceLines(goal),
    `Concept: ${concept.title}`,
    `Mastery means: ${concept.masteryCriteria}`,
    concept.openMisconceptions.length ? `Known misconceptions to target: ${concept.openMisconceptions.join("; ")}` : null,
    `Write ${opts.count} problems at difficulty ${opts.difficulty}. Allowed types: ${opts.types.join(", ")}.`,
    opts.types.includes("code") ? CODE_TYPE : null,
    opts.avoid.length ? `Don't repeat these existing problems:\n${opts.avoid.map((p) => `- ${p.slice(0, 160)}`).join("\n")}` : null,
    "Reply with the JSON only.",
  ]
    .filter(Boolean)
    .join("\n");
}
