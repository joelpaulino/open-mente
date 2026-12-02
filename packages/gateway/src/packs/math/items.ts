import { z } from "zod";
import { atMost, text as lenientText } from "../../lenient.ts";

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

export const MathItemSchema = z.discriminatedUnion("type", [NumericItemSchema, ExpressionItemSchema, CodeItemSchema]);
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
}

export function publicView(item: MathItem): PublicMathItem {
  const base = { type: item.type, prompt: item.prompt, hints: item.hints, difficulty: item.difficulty };
  if (item.type === "expression") return { ...base, variables: item.variables };
  if (item.type === "code") return { ...base, starter: item.starter };
  return base;
}

/** A check that merely restates the answer proves nothing. */
export function isTrivialCheck(item: MathItem): boolean {
  if (item.type === "code") return false;
  const norm = (s: string) => s.replace(/\s+/g, "").replace(/\*\*/g, "^").toLowerCase();
  const check = norm(item.check);
  return check === norm(item.answer) || /^[-+]?[\d.]+(e[-+]?\d+)?$/.test(check) || /^[-+]?\d+\/\d+$/.test(check);
}
