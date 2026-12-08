import { describe, expect, it } from "vitest";
import { readGraph } from "./graph.ts";

describe("the equation of a graph, to show typeset", () => {
  it("writes out what was typed plainly", () => {
    const p = readGraph("y = x^2 - 3x + 1");
    expect(p.tex).toBe("y = {x}^{2}-3 x+1");
    expect(readGraph("sin(x) / x").tex).toContain("\\frac");
  });
  it("keeps what was written as a formula, without its dollar signs, and puts it in the sentence as a formula", () => {
    const p = readGraph("$\\dfrac{x + 1}{x - 1}$");
    expect(p.tex).toBe("\\dfrac{x + 1}{x - 1}");
    expect(p.says).toBe("y = $\\dfrac{x + 1}{x - 1}$ as a function of x.");
    expect(readGraph("y = $\\frac{1}{x}$").tex).toBe("y = \\frac{1}{x}");
  });
  it("draws what the formula editor writes", () => {
    expect(readGraph("$y=\\frac{x+1}{x-1}$").graph.kind).toBe("curve");
    expect(readGraph("a = 2\n$y=a\\sqrt{x}+x^{2}$").graph.kind).toBe("curve");
    expect(readGraph("$x^{2}+y^{2}=9$").graph.kind).toBe("implicit2");
  });
});
