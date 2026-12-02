import { describe, expect, it } from "vitest";
import { z } from "zod";
import { atMost, clip, optionalText, text, validItems } from "./lenient.ts";

describe("lenient parsing of model output", () => {
  it("cuts long text at a word and keeps short text as it is", () => {
    expect(clip("short", 20)).toBe("short");
    const cut = clip("one two three four five six seven eight nine ten", 30);
    expect(cut.length).toBeLessThanOrEqual(30);
    expect(cut).toMatch(/\S…$/);
    // Little whitespace: cut hard rather than lose most of it.
    expect(clip(`a ${"x".repeat(100)}`, 50).length).toBeGreaterThan(40);
  });

  it("doesn't leave a formula or a code block open", () => {
    const formula = clip(`The limit is $\\lim_{x \\to a} f(x) = L$ and then $\\frac{a}{b} more text that runs on`, 60);
    expect((formula.match(/\$/g) ?? []).length % 2).toBe(0);
    const code = clip("Run this:\n```python\nprint('a very long line of code that keeps going and going')\n```", 40);
    expect((code.match(/```/g) ?? []).length % 2).toBe(0);
  });

  it("trims lists, drops items that don't parse, and treats empty optional text as none", () => {
    expect(atMost(2, text(10)).parse(["a", "b", "c"])).toEqual(["a", "b"]);
    expect(validItems(5, z.object({ n: z.number() })).parse([{ n: 1 }, { n: "x" }, { n: 3 }])).toEqual([{ n: 1 }, { n: 3 }]);
    expect(optionalText(10).parse("")).toBeNull();
    expect(optionalText(10).parse(undefined)).toBeNull();
    expect(text(10, 3).safeParse("ab").success).toBe(false); // too short is still wrong
  });
});
