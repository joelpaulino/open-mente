import { z } from "zod";
import { gradeOpenAnswer } from "../../session/grading.ts";
import { choiceFields, gradeChoice, keyCheckOnlyChoices, shuffleChoice, verifyChoice } from "../choice.ts";
import type { GradeResult, Pack, PackContext } from "../types.ts";
import { atMost, text as lenientText } from "../../lenient.ts";
import { audienceLines } from "../../learner/band.ts";

const common = {
  prompt: z.string().trim().min(5).max(4000),
  solution: lenientText(8000, 5),
  hints: atMost(4, lenientText(600, 2)).default([]),
  difficulty: z.coerce.number().int().min(1).max(3).catch(2),
  rubric: atMost(6, lenientText(300, 3)).refine((a) => a.length >= 2, "at least two rubric lines"),
};

/** Write a piece to a brief, within a word range. */
const EssaySchema = z
  .object({
    type: z.literal("essay"),
    ...common,
    minWords: z.coerce.number().int().min(20).max(2000),
    maxWords: z.coerce.number().int().min(30).max(3000),
  })
  .refine((e) => e.maxWords > e.minWords, { message: "maxWords must be more than minWords" });

/** Improve a given passage as instructed (clarity, structure, tone, concision, ...). */
const ReviseSchema = z.object({
  type: z.literal("revise"),
  ...common,
  passage: z.string().trim().min(40).max(4000),
});

/** Choose the version that does what the concept asks (D102): graded by its key, which an independent model must agree with. */
const { rubric: _rubric, ...choiceCommon } = common;
const ChoiceSchema = z.object({ type: z.literal("choice"), ...choiceCommon, ...choiceFields });

export const WritingItemSchema = z.union([EssaySchema, ReviseSchema, ChoiceSchema]);
export type WritingItem = z.infer<typeof WritingItemSchema>;

const SYSTEM = `You write writing exercises for OpenMente, a personal writing tutor.

Return ONLY a JSON object in a \`\`\`json code block: { "items": [ ... ] }. Each item is one of:

1. Write to a brief:
{ "type": "essay", "prompt": "Write a paragraph arguing ... for an audience of ...", "minWords": 120, "maxWords": 200, "rubric": ["a clear claim in the first sentence", "two pieces of support", "..."], "solution": "A model answer that meets the brief.", "hints": ["..."], "difficulty": 2 }

2. Revise a passage:
{ "type": "revise", "prompt": "Rewrite this paragraph so ... (e.g. cut it by a third without losing a point)", "passage": "The flawed paragraph to revise, written by you, with the specific problems the instruction targets.", "rubric": ["what the revision must achieve", "..."], "solution": "A strong revision.", "hints": ["..."], "difficulty": 2 }

3. Multiple choice (judging writing; at most one exercise in four):
{ "type": "choice", "prompt": "Which sentence is the strongest thesis for an essay on ...?", "options": ["...", "...", "...", "..."], "correct": 2, "mistakes": ["This states a fact, not a claim.", "...", null, "..."], "solution": "Why the right option is right and the others are weaker.", "hints": [], "difficulty": 1 }

Rules:
- Multiple choice has four options, one clearly best by the concept's own standard (not by taste); "correct" is its 0-based index. "mistakes" has one entry per option: for a wrong option, the mistake or misconception that leads to it, in a short sentence said to the learner ("This forgets that ..."); null for the correct option. Never "all of the above" or "none of the above": the options are shown in a random order.
- Each exercise practices exactly the concept described (e.g. thesis statements, paragraph structure, concision, tone for an audience), at the requested difficulty (1 routine, 2 standard, 3 challenging).
- Briefs are specific: purpose, audience and form. Keep pieces short enough to write in 10–20 minutes (usually under 300 words).
- Rubrics have 3–5 points a grader can check in the text; they describe what the writing does, not vague qualities.
- Revision passages are original, about 80–200 words, with the problems the instruction names.
- Write in the learner's language.`;

export const wordCount = (text: string) => (text.trim().match(/\S+/g) ?? []).length;
const normalize = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();

async function grade(item: WritingItem, response: string, ctx: PackContext): Promise<GradeResult> {
  if (item.type === "choice") return gradeChoice(item, response);
  const question = item.type === "revise" ? `${item.prompt}\n\nPassage to revise:\n"""\n${item.passage}\n"""` : item.prompt;
  const g = await gradeOpenAnswer(ctx, ctx.goal, { question, rubric: item.rubric }, response, []);
  let score = g.score;
  let feedback = g.feedback;
  if (item.type === "essay") {
    // Length is counted by code, not judged by the model.
    const words = wordCount(response);
    if (words < item.minWords || words > item.maxWords) {
      score = Math.round(score * 0.8 * 100) / 100;
      feedback = `Length: ${words} words (the brief asks for ${item.minWords}–${item.maxWords}). ${feedback}`;
    }
  }
  return { correct: score >= 0.8, score, feedback, grader: "llm", model: g.model };
}

/** Writing (P2): briefs and revisions graded by the grader model against a rubric; length checked by code. */
export const writingPack: Pack<WritingItem> = {
  id: "writing",
  types: ["essay", "revise", "choice"],
  schema: WritingItemSchema,
  system: SYSTEM,
  needsVerifier: false,
  // A short piece takes 10–20 minutes to write.
  minutesPerItem: 15,
  userPrompt: ({ goal, concept, count, difficulty, types, avoid }) =>
    [
      `Learner's goal: ${goal.statement} (target: ${goal.targetLevel}${goal.targetNote ? ` — ${goal.targetNote}` : ""})`,
      `Learner's language: ${goal.language}`,
      ...audienceLines(goal),
      `Concept: ${concept.title}`,
      `Mastery means: ${concept.masteryCriteria}`,
      concept.openMisconceptions.length ? `Known weaknesses to target: ${concept.openMisconceptions.join("; ")}` : null,
      `Write ${count} exercises at difficulty ${difficulty}. Allowed types: ${types.join(", ")}.`,
      avoid.length ? `Don't repeat these existing exercises:\n${avoid.map((p) => `- ${p.slice(0, 160)}`).join("\n")}` : null,
      "Reply with the JSON only.",
    ]
      .filter(Boolean)
      .join("\n"),

  async verify(item) {
    if (item.type === "choice") {
      const reason = verifyChoice(item);
      return reason ? { reason } : { item: shuffleChoice(item) };
    }
    if (item.type === "essay" && item.maxWords - item.minWords < 20) return { reason: "the word range is too narrow" };
    if (item.type === "revise" && wordCount(item.passage) < 30) return { reason: "the passage is too short to revise" };
    return { item };
  },

  /** Multiple choice: an independent grader-model pass must pick the keyed answer (packs/choice.ts). */
  verifyBatch: (items, ctx) => keyCheckOnlyChoices(items, ctx),

  // An unchanged passage isn't an answer: refused before grading, so it never counts as a 0.
  precheck: (item, response) => (item.type === "revise" && normalize(response) === normalize(item.passage) ? "You haven't changed the passage yet." : null),
  grade,
  appealable: (item) => item.type === "essay" || item.type === "revise",

  publicView(item) {
    if (item.type === "choice") return { type: item.type, prompt: item.prompt, hints: item.hints, difficulty: item.difficulty, options: item.options };
    const base = { type: item.type, prompt: item.prompt, hints: item.hints, difficulty: item.difficulty, rubric: item.rubric };
    if (item.type === "essay") return { ...base, minWords: item.minWords, maxWords: item.maxWords };
    return { ...base, passage: item.passage };
  },

  revealView: (item) => (item.type === "choice" ? { correctIndex: item.correct } : {}),
  expectedText: (item) => (item.type === "choice" ? (item.options[item.correct] ?? "") : item.type === "revise" ? `A revision of: """${item.passage}""" such as: ${item.solution}` : item.solution),
};
