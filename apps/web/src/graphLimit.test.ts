import { describe, expect, it } from "vitest";
import { approaches, limitOf, readGraph, settles } from "./graph.ts";

const limitIn = (text: string) => {
  const p = readGraph(text);
  if (p.graph.kind !== "curve" || !p.graph.limit) throw new Error(`not read as a limit: ${text}`);
  return { ...p, limit: p.graph.limit, f: p.graph.f };
};

describe("a limit, as it is written", () => {
  it("reads typeset limits", () => {
    expect(limitOf("$\\lim_{x \\to 2} \\frac{x^2-4}{x-2}$")).toEqual({ variable: "x", to: "2", side: null, body: "\\frac{x^2-4}{x-2}" });
    expect(limitOf("\\lim\\limits_{h\\to 0^{+}} \\frac{\\sin h}{h}")).toEqual({ variable: "h", to: "0", side: "+", body: "\\frac{\\sin h}{h}" });
    expect(limitOf("\\lim_{x \\rightarrow -\\infty} e^{x}")).toEqual({ variable: "x", to: "-\\infty", side: null, body: "e^{x}" });
    expect(limitOf("$\\lim_{x \\to \\frac{\\pi}{2}^-} \\tan x$")).toEqual({ variable: "x", to: "\\frac{\\pi}{2}", side: "-", body: "\\tan x" });
  });
  it("reads typed limits", () => {
    expect(limitOf("lim x->2 (x^2 - 4)/(x - 2)")).toEqual({ variable: "x", to: "2", side: null, body: "(x^2 - 4)/(x - 2)" });
    expect(limitOf("lim_(x→0+) sin(x)/x")).toEqual({ variable: "x", to: "0", side: "+", body: "sin(x)/x" });
    expect(limitOf("limit t to inf (2t + 1)/(t - 3)")).toEqual({ variable: "t", to: "inf", side: null, body: "(2t + 1)/(t - 3)" });
    expect(limitOf("lim x->-2 x^2")).toEqual({ variable: "x", to: "-2", side: null, body: "x^2" });
  });
  it("leaves anything else alone", () => {
    for (const not of ["y = x^2", "limit", "lim x", "x -> 2", "\\lim x^2"]) expect(limitOf(not)).toBeNull();
  });
});

describe("what values settle on", () => {
  it("a number, an infinity, or nothing", () => {
    expect(settles([4.1, 4.01, 4.001, 4.0001, 4.00001])).toBe(4);
    expect(settles([10, 100, 1000, 10_000, 100_000])).toBe(Infinity);
    expect(settles([-10, -100, -1000, -10_000, -100_000])).toBe(-Infinity);
    expect(settles([0.5, -0.9, 0.3, -0.7, 0.8])).toBeNull();
    expect(settles([NaN, NaN, 1])).toBeNull();
  });
  it("from each side of a point, and far out", () => {
    expect(approaches((x) => (x * x - 4) / (x - 2), 2)).toEqual({ left: 4, right: 4 });
    expect(approaches((x) => Math.sin(x) / x, 0)).toEqual({ left: 1, right: 1 });
    expect(approaches((x) => (1 - Math.cos(x)) / (x * x), 0)).toEqual({ left: 0.5, right: 0.5 });
    expect(approaches((x) => 1 / x, 0)).toEqual({ left: -Infinity, right: Infinity });
    expect(approaches((x) => Math.abs(x) / x, 0)).toEqual({ left: -1, right: 1 });
    expect(approaches((x) => Math.sin(1 / x), 0)).toEqual({ left: null, right: null });
    expect(approaches((x) => (2 * x + 1) / (x - 3), Infinity)).toEqual({ left: 2, right: 2 });
    expect(approaches((x) => Math.exp(x), -Infinity)).toEqual({ left: 0, right: 0 });
    expect(approaches((x) => x * Math.log(x), 0).right).toBe(0);
  });
});

describe("a limit as a graph", () => {
  it("draws what is inside it and says what it approaches", () => {
    const hole = limitIn("$\\lim_{x \\to 2} \\frac{x^2-4}{x-2}$");
    expect(hole.limit).toEqual({ at: 2, side: null, left: 4, right: 4 });
    expect(hole.f(3)).toBeCloseTo(5, 9);
    expect(hole.says).toBe("As x → 2, y approaches 4 (the function has no value at x = 2 itself).");
    expect(hole.tex).toBe("\\lim_{x \\to 2} \\frac{x^2-4}{x-2}");
    const typed = limitIn("lim x->2 (x^2 - 4)/(x - 2)");
    expect(typed.limit).toEqual(hole.limit);
    expect(typed.tex.startsWith("\\lim_{x \\to 2} \\frac{")).toBe(true);
    expect(limitIn("lim x->3 x^2").says).toBe("As x → 3, y approaches 9.");
  });
  it("says when the sides differ, when it grows without bound, and when nothing is approached", () => {
    expect(limitIn("lim x->0 abs(x)/x").says).toBe("As x → 0, y approaches −1 from the left and approaches 1 from the right: the two sides differ, so there is no limit.");
    expect(limitIn("lim x->0 1/x^2").says).toBe("As x → 0, y grows without bound (→ +∞).");
    expect(limitIn("lim x->0 sin(1/x)").says).toBe("As x → 0, the values don't settle on one number: there is no limit.");
    expect(limitIn("lim x->0+ 1/x").says).toBe("As x → 0 from the right, y grows without bound (→ +∞).");
    expect(limitIn("$\\lim_{x \\to 0^{-}} \\frac{|x|}{x}$").limit).toMatchObject({ side: "-", left: -1 });
  });
  it("takes limits at infinity, with values for other letters", () => {
    const far = limitIn("$\\lim_{x \\to \\infty} \\frac{2x+1}{x-3}$");
    expect(far.limit).toEqual({ at: Infinity, side: null, left: 2, right: 2 });
    expect(far.says).toBe("As x → +∞, y approaches 2.");
    expect(limitIn("a = 3\nlim x->inf (a*x + 1)/x").limit.left).toBe(3);
    expect(() => readGraph("lim x->2 a*x")).toThrow(/give it a value first/);
    expect(() => readGraph("lim x->b x^2")).toThrow(/isn't a number/);
  });
});
