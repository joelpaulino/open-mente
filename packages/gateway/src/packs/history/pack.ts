import { openBook } from "../material.ts";
import { createHash } from "node:crypto";
import { z } from "zod";
import { gradeOpenAnswer } from "../../session/grading.ts";
import { jsonCall } from "../../session/llm.ts";
import { choiceFields, gradeChoice, keyCheckChoices, shuffleChoice, verifyChoice } from "../choice.ts";
import type { GradeResult, Pack, PackContext } from "../types.ts";
import { atMost, text as lenientText } from "../../lenient.ts";
import { audienceLines } from "../../learner/band.ts";

const common = {
  prompt: z.string().trim().min(5).max(4000),
  solution: lenientText(6000, 5),
  hints: atMost(4, lenientText(600, 2)).default([]),
  difficulty: z.coerce.number().int().min(1).max(3).catch(2),
};

const ChoiceSchema = z.object({
  type: z.literal("choice"),
  ...common,
  ...choiceFields,
});

/** Put events in order. Years (negative = BCE) are the key; the learner never sees them before answering. */
const ChronologySchema = z.object({
  type: z.literal("chronology"),
  ...common,
  events: z
    .array(z.object({ text: z.string().trim().min(3).max(300), year: z.coerce.number().int().min(-10_000).max(2100) }))
    .min(3)
    .max(6),
});

const ShortSchema = z.object({
  type: z.literal("short"),
  ...common,
  rubric: atMost(5, lenientText(300, 3)).refine((a) => a.length >= 2, "at least two rubric lines"),
});

export const HistoryItemSchema = z.discriminatedUnion("type", [ChoiceSchema, ChronologySchema, ShortSchema]);
export type HistoryItem = z.infer<typeof HistoryItemSchema>;
type Chronology = Extract<HistoryItem, { type: "chronology" }>;

const SYSTEM = `You write practice questions for OpenMente, a personal history tutor. Every question is checked before the learner sees it.

Return ONLY a JSON object in a \`\`\`json code block: { "items": [ ... ] }. Each item is one of:

1. Multiple choice (facts, causes, significance):
{ "type": "choice", "prompt": "...", "options": ["...", "...", "...", "..."], "correct": 1, "mistakes": ["...", null, "...", "..."], "solution": "Why the right option is right and the others are wrong.", "hints": [], "difficulty": 1 }

2. Chronology (put events in order):
{ "type": "chronology", "prompt": "Put these events in order, earliest first.", "events": [{ "text": "Storming of the Bastille", "year": 1789 }, { "text": "Napoleon crowned emperor", "year": 1804 }, { "text": "Congress of Vienna opens", "year": 1814 }], "solution": "Why this order: the chain of cause and effect.", "hints": ["..."], "difficulty": 2 }

3. Short written answer (causes, comparisons, significance, reading a source):
{ "type": "short", "prompt": "Explain why ...", "rubric": ["what a good answer must say", "..."], "solution": "A model answer.", "hints": [], "difficulty": 2 }

Rules:
- Only well-established facts and dates that historians agree on. If a date is disputed or approximate, don't use that event in a chronology.
- Chronology: 3–6 events, each in a different year (negative years for BCE), close enough in time that ordering them takes understanding, not trivia.
- Multiple choice: one clearly correct option; distractors based on real misconceptions; "correct" is the 0-based index. "mistakes" has one entry per option: for a wrong option, the mistake or misconception that leads to it, in a short sentence said to the learner ("This forgets that ..."); null for the correct option. Never "all of the above" or "none of the above": the options are shown in a random order.
- Short answers: 2–4 rubric points a grader can check; reward reasoning (cause, consequence, evidence), not memorized phrases. When quoting a source, quote only well-known public-domain text and name it.
- Practice exactly the concept described, at the requested difficulty (1 routine, 2 standard, 3 challenging). Vary the types.
- Write everything in the learner's language.`;

/** The order events are shown in: shuffled, but the same every time for the same item. */
export function shownOrder(item: Chronology): number[] {
  const seed = createHash("sha256").update(item.prompt + item.events.map((e) => e.text).join("|")).digest();
  const order = item.events.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = seed[i % seed.length]! % (i + 1);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  // Never show them already in the right order. Swap one pair rather than reversing, so "reverse
  // what you see" isn't a winning strategy.
  const sorted = [...order].sort((a, b) => item.events[a]!.year - item.events[b]!.year);
  if (order.every((v, i) => v === sorted[i])) [order[0], order[1]] = [order[1]!, order[0]!];
  return order;
}

/**
 * Grade an ordering. The response lists positions in the shown list, earliest first ("2,0,1").
 * Score = share of event pairs in the right relative order; correct only if every pair is.
 */
export function gradeChronology(item: Chronology, response: string): GradeResult {
  const shown = shownOrder(item);
  const picks = response.split(",").map((s) => Number.parseInt(s.trim(), 10));
  const n = item.events.length;
  if (picks.length !== n || new Set(picks).size !== n || picks.some((p) => !(p >= 0 && p < n))) {
    return { correct: false, score: 0, feedback: "Put every event in the list in order.", grader: "deterministic" };
  }
  const years = picks.map((p) => item.events[shown[p]!]!.year);
  let right = 0;
  let pairs = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) (pairs++, years[i]! < years[j]! && right++);
  const score = right / pairs;
  const answer = [...item.events].sort((a, b) => a.year - b.year).map((e) => `${e.text} (${formatYear(e.year)})`).join(" → ");
  return score === 1
    ? { correct: true, score, feedback: `Correct: ${answer}.`, grader: "deterministic" }
    : { correct: false, score, feedback: `${Math.round(score * 100)}% of pairs in the right order. The order is: ${answer}.`, grader: "deterministic" };
}

export const formatYear = (y: number) => (y < 0 ? `${-y} BCE` : String(y));

const OrderSchema = z.object({ orders: z.array(z.array(z.coerce.number().int())) });

/**
 * Date check for chronologies: the grader model orders each set of events without seeing the years.
 * If it disagrees with the model-written years, a date may be wrong, so the item is dropped.
 */
async function keyCheckChronologies(items: HistoryItem[], ctx: PackContext): Promise<(string | null)[]> {
  const reasons: (string | null)[] = items.map(() => null);
  const chron = items.map((it, i) => ({ it, i })).filter((x): x is { it: Chronology; i: number } => x.it.type === "chronology");
  if (chron.length === 0) return reasons;
  const user = [
    openBook(ctx) + 'For each set, list the events from earliest to latest. Reply ONLY with JSON in a ```json code block: { "orders": [[index, ...], ...] } using the 0-based indexes shown, one list per set, in order.',
    // Shuffled as the learner sees them: models usually write events in order, and a checker
    // shown them that way would just repeat the list.
    ...chron.map(({ it }, n) => `${n + 1}.\n${shownOrder(it).map((orig, k) => `   ${k}) ${it.events[orig]!.text}`).join("\n")}`),
  ].join("\n\n");
  const { value } = await jsonCall(ctx, "grader", "answer_check", "You are a careful historian. Order events by when they happened.", user, OrderSchema, { maxTokens: 2000 });
  chron.forEach(({ it, i }, n) => {
    const shown = shownOrder(it);
    const expected = shown.map((_, k) => k).sort((a, b) => it.events[shown[a]!]!.year - it.events[shown[b]!]!.year);
    const got = value.orders[n] ?? [];
    if (got.length !== expected.length || got.some((v, k) => v !== expected[k])) {
      reasons[i] = "an independent check ordered the events differently, so a date may be wrong";
    }
  });
  return reasons;
}

/** History (P2): multiple choice and chronology graded by code (both independently cross-checked), short answers by rubric. */
export const historyPack: Pack<HistoryItem> = {
  id: "history",
  types: ["choice", "chronology", "short"],
  schema: HistoryItemSchema,
  system: SYSTEM,
  needsVerifier: false,
  checkedAgainstSources: true,
  userPrompt: ({ goal, concept, count, difficulty, types, avoid }) =>
    [
      `Learner's goal: ${goal.statement} (target: ${goal.targetLevel}${goal.targetNote ? ` — ${goal.targetNote}` : ""})`,
      `Learner's language: ${goal.language}`,
      ...audienceLines(goal),
      `Concept: ${concept.title}`,
      `Mastery means: ${concept.masteryCriteria}`,
      concept.openMisconceptions.length ? `Known misconceptions to target: ${concept.openMisconceptions.join("; ")}` : null,
      `Write ${count} questions at difficulty ${difficulty}. Allowed types: ${types.join(", ")}.`,
      avoid.length ? `Don't repeat these existing questions:\n${avoid.map((p) => `- ${p.slice(0, 160)}`).join("\n")}` : null,
      "Reply with the JSON only.",
    ]
      .filter(Boolean)
      .join("\n"),

  async verify(item) {
    if (item.type === "choice") {
      const reason = verifyChoice(item);
      return reason ? { reason } : { item: shuffleChoice(item) };
    }
    if (item.type === "chronology") {
      const years = item.events.map((e) => e.year);
      if (new Set(years).size !== years.length) return { reason: "two events share a year, so the order is ambiguous" };
      const texts = item.events.map((e) => e.text.toLowerCase());
      if (new Set(texts).size !== texts.length) return { reason: "duplicate events" };
      // The years are the answer: they mustn't show in the events or hints.
      // Only 3+ digit years: "3 causes" mustn't reject an event from year 3.
      const shown = [item.prompt, ...item.events.map((e) => e.text), ...item.hints].join(" ");
      const leaks = item.events.some((e) => Math.abs(e.year) >= 100 && new RegExp(`(^|\\D)${Math.abs(e.year)}(\\D|$)`).test(shown));
      if (leaks) return { reason: "the question, an event or a hint gives away a year" };
      return { item };
    }
    return { item };
  },

  async verifyBatch(items, ctx) {
    // Settled separately: a failed chronology check mustn't drop short answers or multiple choice.
    const [choice, chron] = await Promise.allSettled([keyCheckChoices(items, ctx), keyCheckChronologies(items, ctx)]);
    return items.map((it, i) => {
      if (it.type === "choice") return choice.status === "fulfilled" ? choice.value[i]! : `couldn't run the answer-key check: ${(choice.reason as Error).message}`;
      if (it.type === "chronology") return chron.status === "fulfilled" ? chron.value[i]! : `couldn't run the date check: ${(chron.reason as Error).message}`;
      return null;
    });
  },

  async grade(item, response, ctx) {
    if (item.type === "choice") return gradeChoice(item, response);
    if (item.type === "chronology") return gradeChronology(item, response);
    const g = await gradeOpenAnswer(ctx, ctx.goal, { question: item.prompt, rubric: item.rubric }, response, []);
    return { correct: g.score >= 0.8, score: g.score, feedback: g.feedback, grader: "llm", model: g.model };
  },

  appealable: (item) => item.type === "short",

  publicView(item) {
    const base = { type: item.type, prompt: item.prompt, hints: item.hints, difficulty: item.difficulty };
    if (item.type === "choice") return { ...base, options: item.options };
    if (item.type === "chronology") return { ...base, events: shownOrder(item).map((i) => item.events[i]!.text) };
    return base;
  },

  revealView(item) {
    if (item.type === "choice") return { correctIndex: item.correct };
    if (item.type === "chronology") return { timeline: [...item.events].sort((a, b) => a.year - b.year).map((e) => ({ text: e.text, year: formatYear(e.year) })) };
    return { rubric: item.rubric };
  },

  // A chronology's years are part of its key (the learner sees them after answering): check them too.
  factsText(item) {
    if (item.type === "chronology") return [...item.events].sort((a, b) => a.year - b.year).map((e) => `${e.text} (${formatYear(e.year)})`).join(" → ");
    return item.type === "choice" ? `${item.options[item.correct] ?? ""}. ${item.solution}` : item.solution;
  },

  expectedText(item) {
    if (item.type === "choice") return item.options[item.correct] ?? "";
    if (item.type === "chronology") return [...item.events].sort((a, b) => a.year - b.year).map((e) => e.text).join(" → ");
    return item.solution;
  },
};
