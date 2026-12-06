import { z } from "zod";
import { gradeOpenAnswer, gradeOriginalWork } from "../../session/grading.ts";
import type { Pack } from "../types.ts";
import { atMost, text as lenientText } from "../../lenient.ts";
import { audienceLines } from "../../learner/band.ts";

/**
 * A practice task for a sub-skill (P3): something the learner does (give a talk, sketch from life,
 * play a passage, run a meeting) and then submits, either the work itself as text or an account of
 * how it went. Graded against a performance rubric; the score trend over time is the progress.
 */
const TaskSchema = z.object({
  type: z.literal("task"),
  prompt: z.string().trim().min(5).max(4000),
  /** "work": paste the work itself (an outline, a draft, code). "report": describe what you did and how it went. */
  submit: z.enum(["work", "report"]).catch("report"),
  rubric: atMost(5, lenientText(300, 3)).refine((a) => a.length >= 2, "at least two rubric lines"),
  solution: lenientText(6000, 5),
  hints: atMost(4, lenientText(600, 2)).default([]),
  difficulty: z.coerce.number().int().min(1).max(3).catch(2),
  /** Original work for the Researcher rung (K3b): a longer submission, read as a referee would. */
  original: z.boolean().optional(),
});

export const SkillItemSchema = TaskSchema;
export type SkillItem = z.infer<typeof SkillItemSchema>;

const SYSTEM = `You design deliberate-practice tasks for OpenMente, a personal tutor, for one sub-skill of a skill the learner is building (speaking, drawing, an instrument, a sport technique, a workplace skill, ...).

Return ONLY a JSON object in a \`\`\`json code block: { "items": [ ... ] }. Each item:
{ "type": "task", "prompt": "What to do, concretely, in 10–20 minutes: the setup, the constraint, what to pay attention to.", "submit": "report", "rubric": ["an observable criterion", "..."], "solution": "What a strong attempt looks like, and the common ways it goes wrong.", "hints": ["..."], "difficulty": 2 }

Rules:
- One focused task per item that trains exactly the sub-skill described, at the requested difficulty (1 routine, 2 standard, 3 challenging). Vary the tasks.
- "submit": "work" when the result can be pasted as text (an outline, a script, a written plan, code); otherwise "report": the learner describes what they did, what they noticed, and how it went against each rubric point.
- Rubrics have 2–4 criteria describing the performance, not effort ("pauses before key points", not "tries hard"), taken from the mastery criteria.
- Write in the learner's language.`;

/** Skill practice (P3): tasks graded against a performance rubric; appealable. */
export const skillPack: Pack<SkillItem> = {
  id: "skill",
  types: ["task"],
  schema: SkillItemSchema,
  system: SYSTEM,
  needsVerifier: false,
  minutesPerItem: 15,
  userPrompt: ({ goal, concept, count, difficulty, avoid }) =>
    [
      `Learner's goal: ${goal.statement} (target: ${goal.targetLevel}${goal.targetNote ? ` — ${goal.targetNote}` : ""})`,
      `Learner's language: ${goal.language}`,
      ...audienceLines(goal),
      `Sub-skill: ${concept.title}`,
      `Mastery means: ${concept.masteryCriteria}`,
      concept.openMisconceptions.length ? `Weaknesses seen so far: ${concept.openMisconceptions.join("; ")}` : null,
      `Write ${count} tasks at difficulty ${difficulty}.`,
      avoid.length ? `Don't repeat these existing tasks:\n${avoid.map((p) => `- ${p.slice(0, 160)}`).join("\n")}` : null,
      "Reply with the JSON only.",
    ]
      .filter(Boolean)
      .join("\n"),

  async verify(item) {
    return { item };
  },

  async grade(item, response, ctx) {
    if (item.original) {
      const g = await gradeOriginalWork(ctx, ctx.goal, { problem: item.prompt, rubric: item.rubric, reference: item.solution }, response);
      return { correct: g.score >= 0.8, score: g.score, feedback: g.feedback, grader: "llm", model: g.model };
    }
    const question =
      item.submit === "work"
        ? `Practice task: ${item.prompt}\n(The learner submitted their work below.)`
        : `Practice task: ${item.prompt}\n(The learner did the task and reports below what they did and how it went. Grade the performance they describe against the rubric; a vague report that doesn't address the criteria earns little.)`;
    const g = await gradeOpenAnswer(ctx, ctx.goal, { question, rubric: item.rubric }, response, []);
    return { correct: g.score >= 0.8, score: g.score, feedback: g.feedback, grader: "llm", model: g.model };
  },

  appealable: () => true,
  publicView: (item) => ({ type: item.type, prompt: item.prompt, hints: item.hints, difficulty: item.difficulty, rubric: item.rubric, submit: item.submit, ...(item.original ? { original: true } : {}) }),
  revealView: () => ({}),
  expectedText: (item) => item.solution,
};
