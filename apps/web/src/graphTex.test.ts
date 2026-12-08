import { describe, expect, it } from "vitest";
import { readGraph, withEquation } from "./graph.ts";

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
    // A function straight before a root takes the root: sin √x is a curve in x, not a surface over "sqrt".
    for (const eq of ["$y=\\sin\\sqrt{x}$", "$y=\\ln\\sqrt{x}$", "$y=\\sin \\sqrt{x+1}$"]) {
      const g = readGraph(eq).graph;
      expect(g.kind).toBe("curve");
      if (g.kind === "curve") expect(g.x).toBe("x");
    }
    const sinRoot = readGraph("$y=\\sin\\sqrt{x}$").graph;
    if (sinRoot.kind === "curve") expect(sinRoot.f(4)).toBeCloseTo(Math.sin(2), 6);
  });
  it("replaces the equation and keeps the values, however they were separated", () => {
    expect(withEquation("a = 2\ny = a*x", "$y=x^2$")).toBe("a = 2\n$y=x^2$");
    expect(withEquation("a = 2\ny = a*x\n", "$y=x^2$")).toBe("a = 2\n$y=x^2$");
    expect(withEquation("a = 2; y = a*x", "$y=a\\sqrt{x}$")).toBe("a = 2\n$y=a\\sqrt{x}$");
    expect(withEquation("", "$y=x$")).toBe("$y=x$");
    expect(readGraph(withEquation("a = 2; y = a*x", "$y=a\\sqrt{x}$")).graph.kind).toBe("curve");
  });
  it("sets a variable as a variable, whatever letter it is, and keeps a subscript", () => {
    expect(readGraph("m = 2\ny = m x").tex).toBe("y = m x");
    expect(readGraph("g(t) = t^2").tex).toBe("y = {t}^{2}");
    expect(readGraph("v_0 = 3\ny = v_0 * x").tex).toContain("v_0");
  });
});
