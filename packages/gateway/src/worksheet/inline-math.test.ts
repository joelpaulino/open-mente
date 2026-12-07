import { describe, expect, it } from "vitest";
import { mathEnd, plainDollars } from "./inline-math.ts";

const GRAPES = "At a farmers market, grapes cost $2.40 per pound. You buy 3.5 pounds and pay with a \\$20 bill.";
/** [text, the formulas in it] */
const CASES: [string, string[]][] = [
  [GRAPES, []],
  ["It costs $5 and $10 for two.", []],
  ["Pens cost $2 each ($6 for three).", []],
  ["A ticket costs $20. Solve $x + 1 = 2$.", ["x + 1 = 2"]],
  ["Apples cost $5 per kg, so $x$ kg cost $5x$ dollars.", ["x", "5x"]],
  ["A price of \\$3 and a formula $3x$.", ["3x"]],
  ["Then $2x + 3 = 7$, so $x = 2$.", ["2x + 3 = 7", "x = 2"]],
  ["A speed of $5 \\text{ m/s}$ and $ x + 1 $.", ["5 \\text{ m/s}", " x + 1 "]],
  ["The total is $\\$5 + \\$3$.", ["\\$5 + \\$3"]],
  ["Only one $ sign here and $5 alone.", []],
];
const formulas = (text: string) => {
  const found: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const end = mathEnd(text, i);
    if (end > 0) {
      found.push(text.slice(i + 1, end));
      i = end;
    }
  }
  return found;
};

describe("a dollar sign is a price or a formula (mathEnd)", () => {
  it.each(CASES)("%s", (text, expected) => expect(formulas(text)).toEqual(expected));
  it("shows an escaped dollar as a dollar sign", () => expect(plainDollars("a \\$20 bill")).toBe("a $20 bill"));
});
