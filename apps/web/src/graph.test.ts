import { describe, expect, it } from "vitest";
import { fromTex, readGraph, sampleCurve, sampleGrid } from "./graph.ts";

describe("reading what is typed as a graph", () => {
  it("draws y = f(x), x = f(y), f(x) = … and a bare expression as curves", () => {
    const g = readGraph("y = x^2 - 3x + 1").graph;
    expect(g.kind).toBe("curve");
    if (g.kind === "curve") expect(g.f(2)).toBe(-1);
    const swapped = readGraph("x = y^2").graph;
    expect(swapped).toMatchObject({ kind: "curve", swap: true, x: "y", y: "x" });
    expect(readGraph("f(x) = 2x").graph.kind).toBe("curve");
    expect(readGraph("sin(t)").graph).toMatchObject({ kind: "curve", x: "t" });
    // Written as by hand: 2x, x y and x(x + 1) are products.
    const product = readGraph("y = x(x + 1)").graph;
    if (product.kind === "curve") expect(product.f(3)).toBe(12);
    const surface = readGraph("z = 2x y").graph;
    if (surface.kind === "surface") expect(surface.f(2, 3)).toBe(12);
  });

  it("draws r = f(θ) as a polar curve", () => {
    const g = readGraph("r = 1 + cos(theta)").graph;
    expect(g.kind).toBe("polar");
    if (g.kind === "polar") expect(g.f(0)).toBe(2);
  });

  it("draws an equation in x and y where it holds, and one in x, y and z as a surface", () => {
    const circle = readGraph("x^2 + y^2 = 9").graph;
    expect(circle.kind).toBe("implicit2");
    if (circle.kind === "implicit2") expect(circle.f(3, 0)).toBe(0);
    expect(readGraph("z = sin(x) * cos(y)").graph).toMatchObject({ kind: "surface", x: "x", y: "y", z: "z" });
    expect(readGraph("x*y").graph.kind).toBe("surface");
    const sphere = readGraph("x^2 + y^2 + z^2 = 4").graph;
    expect(sphere.kind).toBe("implicit3");
    if (sphere.kind === "implicit3") expect(sphere.f(0, 0, 2)).toBe(0);
  });

  it("takes values for other letters on lines before, so a family can be tried", () => {
    const p = readGraph("a = 2\ny = a * x");
    expect(p.scope).toEqual({ a: 2 });
    if (p.graph.kind === "curve") expect(p.graph.f(3)).toBe(6);
    expect(readGraph("a = 2; b = a + 1; y = b * x").scope).toEqual({ a: 2, b: 3 });
  });

  it("says plainly what can't be drawn", () => {
    expect(() => readGraph("")).toThrow(/Type an equation/);
    expect(() => readGraph("y = a * x + b * t")).toThrow(/up to two/);
    expect(() => readGraph("x + y + z")).toThrow(/write it as an equation/);
    expect(() => readGraph("x = 1 = 2")).toThrow(/single =/);
    expect(() => readGraph("hello there\ny = x")).toThrow(/isn't a value/);
  });

  it("reads typeset formulas from a lesson", () => {
    expect(fromTex("$y = \\frac{1}{x}$")).toBe("y = ((1)/(x))");
    expect(fromTex("$$f(x) = \\sqrt{x^{2} + 1}$$")).toBe("f(x) = sqrt(x^(2) + 1)");
    expect(fromTex("\\sin\\theta \\cdot \\ln x")).toBe("sin(theta) * log(x)");
    expect(fromTex("r = 2\\cos(\\theta)")).toBe("r = 2 cos (theta)");
    expect(readGraph("$r = 1 + \\sin\\theta$").graph.kind).toBe("polar");
    expect(readGraph("$y = \\frac{1}{x}$").graph.kind).toBe("curve");
    const polar = readGraph("$r = 2\\cos(\\theta)$").graph;
    if (polar.kind === "polar") expect(polar.f(0)).toBe(2);
    const bell = readGraph("$y = e^{-x^{2}}$").graph;
    if (bell.kind === "curve") expect(bell.f(0)).toBe(1);
  });
});

describe("sampling", () => {
  it("breaks a curve where it jumps across an asymptote and keeps the view on most of it", () => {
    const s = sampleCurve((x) => 1 / x, { min: -1, max: 1 }, 200);
    const nulls = s.v.filter((v) => v === null).length;
    expect(nulls).toBeGreaterThan(0);
    expect(s.high).toBeLessThan(200);
    expect(s.low).toBeGreaterThan(-200);
  });

  it("leaves out what isn't a real number", () => {
    const s = sampleCurve((x) => Math.sqrt(x), { min: -1, max: 1 }, 10);
    expect(s.v.slice(0, 5).every((v) => v === null)).toBe(true);
    const g = sampleGrid((x, y) => Math.log(x + y), { min: -1, max: 1 }, { min: -1, max: 1 }, 2);
    expect(g.z[0]![0]).toBeNull();
    expect(g.z[2]![2]).toBeCloseTo(Math.log(2));
  });
});
