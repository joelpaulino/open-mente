import { describe, expect, it } from "vitest";
import { mathEnd, plainDollars } from "./inline-math.ts";

const GRAPES = "At a farmers market, grapes cost $2.40 per pound. You buy 3.5 pounds and pay with a \\$20 bill.";
/** [text, the formulas in it] */
const CASES: [string, string[]][] = [
  // Prices.
  [GRAPES, []],
  ["It costs $5 and $10 for two.", []],
  ["Pens cost $2 each ($6 for three).", []],
  ["Pay $3, $4 or $5.", []],
  ["From $1,000 to $2,000.", []],
  ["Candy at $.50 and $.75.", []],
  ["A ticket costs $20. Solve $x + 1 = 2$.", ["x + 1 = 2"]],
  ["It costs $20. Find **$x$**.", ["x"]],
  ["Apples cost $5 per kg, so $x$ kg cost $5x$ dollars.", ["x", "5x"]],
  ["It costs $5 (was $8), so save $s$.", ["s"]],
  ["A price of \\$3 and a formula $3x$.", ["3x"]],
  ["Only one $ sign here.", []],
  // Formulas, as they always were.
  ["Then $2x + 3 = 7$, so $x = 2$.", ["2x + 3 = 7", "x = 2"]],
  ["A speed of $5 \\text{ m/s}$ and $ x + 1 $.", ["5 \\text{ m/s}", " x + 1 "]],
  ["The total is $\\$5 + \\$3$.", ["\\$5 + \\$3"]],
  ["The area is $length \\times width$. If $l = 3$ and $w = 2$, then $A = 6$.", ["length \\times width", "l = 3", "w = 2", "A = 6"]],
  ["$force = mass \\times acceleration$ and $60 miles per hour$ and $5 groups of 3$", ["force = mass \\times acceleration", "60 miles per hour", "5 groups of 3"]],
  ["Roll $n$6-sided dice, $x$10 times.", ["n", "x"]],
  ["$2 \\in (1, 3]$ and $3 < x < 5$ and $2 \\times 3 = 6$ and $10^{-3}$ mol", ["2 \\in (1, 3]", "3 < x < 5", "2 \\times 3 = 6", "10^{-3}"]],
  ["$2H_2 + O_2 \\to 2H_2O$ and $100 km/h$", ["2H_2 + O_2 \\to 2H_2O", "100 km/h"]],
  ["$3 + 4 = \\_\\_$ and $x$ and $7 - 3 =$ ___ and $5\\,$ m", ["3 + 4 = \\_\\_", "x", "7 - 3 =", "5\\,"]],
  ["$2x^*$ is the optimum; $2 <$ and $> 3$; $1, 2, 3, \\ldots,$", ["2x^*", "2 <", "> 3", "1, 2, 3, \\ldots,"]],
  ["It costs $5 or \"$x$\", $5/$y$, ($5,$z$).", ["x", "y", "z"]],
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
  it("shows an escaped dollar as a dollar sign", () => {
    expect(plainDollars("a \\$20 bill")).toBe("a $20 bill");
    expect(plainDollars("a \\\\$20 bill")).toBe("a $20 bill");
  });
});
