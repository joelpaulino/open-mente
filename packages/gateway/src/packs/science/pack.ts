import { z } from "zod";
import { gradeOpenAnswer } from "../../session/grading.ts";
import { jsonCall } from "../../session/llm.ts";
import type { GradeResult, Pack, PackContext } from "../types.ts";
import { isTrivialQuantityCheck, ScienceItemSchema, type ScienceItem } from "./items.ts";

const SYSTEM = `You write practice problems for OpenMente, a personal science tutor (physics, chemistry, biology, earth science). Every problem is checked before the learner sees it.

Return ONLY a JSON object in a \`\`\`json code block: { "items": [ ... ] }. Each item is one of:

1. Quantity with units (calculations):
{ "type": "quantity", "prompt": "A ball is dropped from 20 m. How long until it lands? Use g = 9.8 m/s².", "answer": "2.02 s", "check": "sqrt(2*20*meter/(9.8*meter/second**2))", "tolerance": 0.01, "solution": "...", "hints": ["..."], "difficulty": 2 }

2. Multiple choice (concepts):
{ "type": "choice", "prompt": "...", "options": ["...", "...", "...", "..."], "correct": 2, "solution": "Why the right option is right and the others are wrong.", "hints": [], "difficulty": 1 }

3. Balance a chemical equation:
{ "type": "equation", "prompt": "Balance the combustion of propane.", "reactants": ["C3H8", "O2"], "products": ["CO2", "H2O"], "solution": "...", "hints": ["..."], "difficulty": 2 }

4. Short written answer (explanations):
{ "type": "short", "prompt": "Explain why ...", "rubric": ["what a good answer must say", "..."], "solution": "A model answer.", "hints": [], "difficulty": 2 }

Rules:
- "check" COMPUTES the answer with SymPy and units from the problem's data: meter, second, kilogram, gram, newton, joule, kilojoule, watt, pascal, liter, mole, kelvin, ampere, volt, coulomb, hertz, electronvolt, calorie, molar (mol/L), and molar_mass("H2SO4") for chemistry. Never just write the answer down.
- "answer" is what a learner would type: a number and a unit, like 2.02 s, 98.1 g/mol, 4.5 kJ, 0.25 M.
- Multiple choice: one clearly correct option, plausible distractors based on real misconceptions, "correct" is the 0-based index.
- Equations: give formulas only (no coefficients); the app computes the balanced form. Use plain formulas like Ca(OH)2.
- Short answers: 2–4 rubric points that a grader can check.
- Pick the type that fits the concept: calculations → quantity or equation; ideas → choice or short. Vary them. Practice exactly the concept described, at the requested difficulty (1 routine, 2 standard, 3 challenging).
- Write prompts, options, hints and solutions in the learner's language, with LaTeX in $...$ where helpful.`;

const KeyCheckSchema = z.object({ answers: z.array(z.coerce.number().int()) });

async function grade(item: ScienceItem, response: string, ctx: PackContext): Promise<GradeResult> {
  switch (item.type) {
    case "quantity": {
      const r = await ctx.verifier!.call<{ correct: boolean; score: number; feedback: string }>("om_grade_quantity", [response, item.answer, item.tolerance ?? 0.01]);
      return { ...r, grader: "deterministic" };
    }
    case "equation": {
      const r = await ctx.verifier!.call<{ correct: boolean; score: number; feedback: string }>("om_grade_balance", [item.reactants, item.products, response]);
      return { ...r, grader: "deterministic" };
    }
    case "choice": {
      const picked = Number.parseInt(response, 10);
      const ok = picked === item.correct;
      return {
        correct: ok,
        score: ok ? 1 : 0,
        feedback: ok ? "Correct." : `Not quite. The answer is: ${item.options[item.correct]}`,
        grader: "deterministic",
      };
    }
    case "short": {
      const g = await gradeOpenAnswer(ctx, ctx.goal, { question: item.prompt, rubric: item.rubric }, response, []);
      return { correct: g.score >= 0.8, score: g.score, feedback: g.feedback, grader: "llm" };
    }
  }
}

export const sciencePack: Pack<ScienceItem> = {
  id: "science",
  types: ["quantity", "choice", "equation", "short"],
  schema: ScienceItemSchema,
  system: SYSTEM,
  needsVerifier: true,
  userPrompt: ({ goal, concept, count, difficulty, types, avoid }) =>
    [
      `Learner's goal: ${goal.statement} (target: ${goal.targetLevel}${goal.targetNote ? ` — ${goal.targetNote}` : ""})`,
      `Learner's language: ${goal.language}`,
      `Concept: ${concept.title}`,
      `Mastery means: ${concept.masteryCriteria}`,
      concept.openMisconceptions.length ? `Known misconceptions to target: ${concept.openMisconceptions.join("; ")}` : null,
      `Write ${count} problems at difficulty ${difficulty}. Allowed types: ${types.join(", ")}.`,
      avoid.length ? `Don't repeat these existing problems:\n${avoid.map((p) => `- ${p.slice(0, 160)}`).join("\n")}` : null,
      "Reply with the JSON only.",
    ]
      .filter(Boolean)
      .join("\n"),

  async verify(item, ctx) {
    switch (item.type) {
      case "quantity": {
        if (!ctx.verifier) return { reason: "the science checker isn't available" };
        if (isTrivialQuantityCheck(item.check)) return { reason: "the check just restates the answer instead of computing it" };
        const r = await ctx.verifier.call<{ ok: boolean; reason: string | null }>("om_check_quantity", [item.check, item.answer, item.tolerance ?? 0.01]);
        return r.ok ? { item } : { reason: r.reason ?? "answer and check disagree" };
      }
      case "equation": {
        if (!ctx.verifier) return { reason: "the science checker isn't available" };
        const r = await ctx.verifier.call<{ ok: boolean; reason: string | null; coefficients: number[] | null }>("om_balance", [item.reactants, item.products]);
        if (!r.ok || !r.coefficients) return { reason: r.reason ?? "can't be balanced" };
        if (r.coefficients.every((c) => c === 1)) return { reason: "already balanced as written" };
        return { item: { ...item, coefficients: r.coefficients } };
      }
      case "choice": {
        const opts = item.options.map((o) => o.toLowerCase().trim());
        if (new Set(opts).size !== opts.length) return { reason: "duplicate options" };
        if (item.correct >= item.options.length) return { reason: "the answer key points past the options" };
        return { item };
      }
      case "short":
        return { item };
    }
  },

  /**
   * Answer-key check: the grader model answers each multiple-choice question without seeing the
   * key. If it disagrees with the key, the question is ambiguous or wrong, so it's dropped.
   */
  async verifyBatch(items, ctx) {
    const choices = items.map((it, i) => ({ it, i })).filter((x) => x.it.type === "choice");
    const reasons: (string | null)[] = items.map(() => null);
    if (choices.length === 0) return reasons;
    const user = [
      "Answer each multiple-choice question. Reply ONLY with JSON in a ```json code block: { \"answers\": [index, ...] } using 0-based option indexes, in order.",
      ...choices.map(({ it }, n) => {
        const c = it as Extract<ScienceItem, { type: "choice" }>;
        return `${n + 1}. ${c.prompt}\n${c.options.map((o, k) => `   ${k}) ${o}`).join("\n")}`;
      }),
    ].join("\n\n");
    const { value } = await jsonCall(ctx, "grader", "answer_check", "You are a careful subject expert taking a quiz. Choose the single best answer for each question.", user, KeyCheckSchema, {
      maxTokens: 2000,
    });
    choices.forEach(({ it, i }, n) => {
      const c = it as Extract<ScienceItem, { type: "choice" }>;
      if (value.answers[n] !== c.correct) reasons[i] = "an independent check chose a different answer, so the question may be ambiguous or its key wrong";
    });
    return reasons;
  },

  grade,

  publicView(item) {
    const base = { type: item.type, prompt: item.prompt, hints: item.hints, difficulty: item.difficulty };
    if (item.type === "choice") return { ...base, options: item.options };
    if (item.type === "equation") return { ...base, reactants: item.reactants, products: item.products };
    return base;
  },

  revealView(item) {
    if (item.type === "quantity") return { answer: item.answer };
    if (item.type === "choice") return { correctIndex: item.correct };
    if (item.type === "equation") return { coefficients: item.coefficients ?? null };
    return { rubric: item.rubric };
  },

  expectedText(item) {
    if (item.type === "quantity") return item.answer;
    if (item.type === "choice") return item.options[item.correct] ?? "";
    if (item.type === "equation") return (item.coefficients ?? []).join(", ");
    return item.solution;
  },
};
