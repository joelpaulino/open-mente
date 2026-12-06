import { z } from "zod";
import { atMost, text as lenientText } from "../../lenient.ts";
import { choiceFields } from "../choice.ts";

/**
 * Math practice items as the model writes them. Every numeric/expression item carries an
 * independent SymPy computation (`check`) of its answer; code items carry a reference solution
 * and tests. The verifier proves each one before a learner ever sees it.
 */
const common = {
  prompt: z.string().trim().min(5).max(4000),
  solution: lenientText(6000, 5),
  hints: atMost(4, lenientText(600, 2)).default([]),
  difficulty: z.coerce.number().int().min(1).max(3).catch(2),
};

export const NumericItemSchema = z.object({
  type: z.literal("numeric"),
  ...common,
  answer: z.coerce.string().trim().min(1).max(200),
  check: z.string().trim().min(1).max(4000),
  /** Relative tolerance for decimals; exact by default. */
  tolerance: z.coerce.number().positive().max(0.1).nullish(),
});

export const ExpressionItemSchema = z.object({
  type: z.literal("expression"),
  ...common,
  answer: z.string().trim().min(1).max(500),
  variables: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,15}$/)).max(6).default([]),
  check: z.string().trim().min(1).max(4000),
});

export const CodeItemSchema = z.object({
  type: z.literal("code"),
  ...common,
  starter: z.string().max(4000),
  reference: z.string().trim().min(5).max(8000),
  tests: z.string().trim().min(5).max(8000),
});

/**
 * Multiple choice (D102). When the options are numbers or formulas, `values` holds each one as
 * plain math and `check` computes the right one: the key is then proved, and every other option
 * proved different from it. Options that are statements have neither, and are checked like any
 * pack's multiple choice (an independent model must choose the keyed answer).
 */
export const MathChoiceItemSchema = z.object({
  type: z.literal("choice"),
  ...common,
  ...choiceFields,
  values: z.array(z.coerce.string().trim().min(1).max(500)).max(6).nullish(),
  check: z.string().trim().min(1).max(4000).nullish(),
  variables: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,15}$/)).max(6).default([]),
});

export const MathItemSchema = z.discriminatedUnion("type", [NumericItemSchema, ExpressionItemSchema, CodeItemSchema, MathChoiceItemSchema]);
export type MathItem = z.infer<typeof MathItemSchema>;
export type MathItemType = MathItem["type"];

export const GeneratedSchema = z.object({ items: z.array(z.unknown()).min(1).max(20) });

/** What the learner's browser receives: never the answer, check, reference or tests. */
export interface PublicMathItem {
  type: MathItemType;
  prompt: string;
  hints: string[];
  difficulty: number;
  variables?: string[];
  starter?: string;
  options?: string[];
}

export function publicView(item: MathItem): PublicMathItem {
  const base = { type: item.type, prompt: item.prompt, hints: item.hints, difficulty: item.difficulty };
  if (item.type === "expression") return { ...base, variables: item.variables };
  if (item.type === "code") return { ...base, starter: item.starter };
  if (item.type === "choice") return { ...base, options: item.options };
  return base;
}

/** A check that merely restates the answer proves nothing. */
export function isTrivialCheck(item: { type: string; check?: string | null | undefined; answer?: string }): boolean {
  if (item.type === "code" || !item.check || item.answer === undefined) return false;
  const norm = (s: string) => s.replace(/\s+/g, "").replace(/\*\*/g, "^").toLowerCase();
  const check = norm(item.check);
  return check === norm(item.answer) || /^[-+]?[\d.]+(e[-+]?\d+)?$/.test(check) || /^[-+]?\d+\/\d+$/.test(check);
}
