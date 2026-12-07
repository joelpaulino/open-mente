import { describe, expect, it } from "vitest";
import { insertAt } from "./WorkedAnswer.tsx";

describe("putting a formula or a symbol into a worked answer", () => {
  it("goes where the caret was, or replaces what was selected", () => {
    expect(insertAt("so x = ", "$\\frac{1}{2}$", 7, 7)).toEqual({ text: "so x = $\\frac{1}{2}$", caret: 20 });
    expect(insertAt("a to b", "→", 2, 4)).toEqual({ text: "a → b", caret: 3 });
    // A caret past the end (the text changed since) is the end.
    expect(insertAt("ab", "×", 9, 9)).toEqual({ text: "ab×", caret: 3 });
  });
});
