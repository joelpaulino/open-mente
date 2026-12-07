import { describe, expect, it } from "vitest";
import { problemText } from "./ProblemTools.tsx";

describe("a problem as text (copy, ask the tutor)", () => {
  it("keeps the formulas as written", () => {
    expect(problemText({ prompt: "Find $\\lim_{x \\to 0} \\frac{\\sin x}{x}$.\n" })).toBe("Find $\\lim_{x \\to 0} \\frac{\\sin x}{x}$.");
  });
  it("letters the options, lists the events, writes the equation, quotes the passage and fences the code", () => {
    expect(problemText({ prompt: "Which is $2^3$?", options: ["$6$", "$8$"] })).toBe("Which is $2^3$?\n\nA. $6$\nB. $8$");
    expect(problemText({ prompt: "Put in order.", events: ["The Bastille falls", "Waterloo"] })).toBe("Put in order.\n\n- The Bastille falls\n- Waterloo");
    expect(problemText({ prompt: "Balance it.", reactants: ["H2", "O2"], products: ["H2O"] })).toBe("Balance it.\n\nH2 + O2 → H2O");
    expect(problemText({ prompt: "Revise.", passage: "One line.\nTwo." })).toBe("Revise.\n\n> One line.\n> Two.");
    expect(problemText({ prompt: "Finish it.", starter: "def f(x):\n    pass\n" })).toBe("Finish it.\n\n```\ndef f(x):\n    pass\n```");
  });
});
