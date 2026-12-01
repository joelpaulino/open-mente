import { z } from "zod";

const common = {
  prompt: z.string().trim().min(5).max(4000),
  solution: z.string().trim().min(5).max(6000),
  hints: z.array(z.string().trim().min(2).max(600)).max(4).default([]),
  difficulty: z.coerce.number().int().min(1).max(3).catch(2),
};
const formula = z.string().trim().min(1).max(40);

/** A measured quantity with units, e.g. "2.02 s"; `check` computes it with SymPy units. */
export const QuantityItemSchema = z.object({
  type: z.literal("quantity"),
  ...common,
  answer: z.coerce.string().trim().min(1).max(120),
  check: z.string().trim().min(1).max(3000),
  /** Relative tolerance; 1% by default (rounded constants, significant figures). */
  tolerance: z.coerce.number().positive().max(0.1).nullish(),
  /** Significant figures the answer must have, when the problem's data sets the precision. */
  sigFigs: z.coerce.number().int().min(1).max(8).nullish(),
});

export const ChoiceItemSchema = z.object({
  type: z.literal("choice"),
  ...common,
  options: z.array(z.string().trim().min(1).max(500)).min(3).max(6),
  correct: z.coerce.number().int().min(0),
});

/** Balance a chemical equation. The answer is computed by code, never taken from the model. */
export const EquationItemSchema = z.object({
  type: z.literal("equation"),
  ...common,
  reactants: z.array(formula).min(1).max(5),
  products: z.array(formula).min(1).max(5),
  /** Filled in by verification. */
  coefficients: z.array(z.number().int().positive()).nullish(),
});

/** A short written answer graded by the grader model against a rubric. */
export const ShortItemSchema = z.object({
  type: z.literal("short"),
  ...common,
  rubric: z.array(z.string().trim().min(3).max(300)).min(2).max(5),
});

export const ScienceItemSchema = z.discriminatedUnion("type", [QuantityItemSchema, ChoiceItemSchema, EquationItemSchema, ShortItemSchema]);
export type ScienceItem = z.infer<typeof ScienceItemSchema>;
export type ScienceItemType = ScienceItem["type"];

/**
 * A check that just writes down the answer ("2.02*second", "18.02*gram/mole") proves nothing.
 * Trivial = no function call and at most one number once unit names and exponents are removed.
 */
export function isTrivialQuantityCheck(check: string): boolean {
  if (/[a-z_]\w*\s*\(/i.test(check)) return false; // sqrt(...), molar_mass(...), ...
  const withoutExponents = check.replace(/\*\*\s*-?\d+(\.\d+)?/g, "").replace(/\^\s*-?\d+/g, "");
  const numbers = withoutExponents.replace(/\b[a-z_]\w*\b/gi, " ").match(/\d*\.?\d+(e[-+]?\d+)?/gi) ?? [];
  return numbers.length <= 1;
}
