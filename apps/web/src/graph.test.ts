import { describe, expect, it } from "vitest";
import { fromTex, range3, readGraph, sampleCurve, sampleGrid, sampleVolume } from "./graph.ts";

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
    expect(fromTex("\\sin\\theta \\cdot \\ln x")).toBe("sin theta * log x");
    expect(readGraph("$y = \\sin\\theta \\cdot \\ln x$").graph.kind).toBe("surface");
    expect(fromTex("r = 2\\cos(\\theta)")).toBe("r = 2 cos (theta)");
    expect(readGraph("$r = 1 + \\sin\\theta$").graph.kind).toBe("polar");
    expect(readGraph("$y = \\frac{1}{x}$").graph.kind).toBe("curve");
    const polar = readGraph("$r = 2\\cos(\\theta)$").graph;
    if (polar.kind === "polar") expect(polar.f(0)).toBe(2);
    const bell = readGraph("$y = e^{-x^{2}}$").graph;
    if (bell.kind === "curve") expect(bell.f(0)).toBe(1);
  });
});

describe("what a lesson writes, and what goes wrong (review of #141)", () => {
  const at = (input: string, ...v: number[]) => {
    const g = readGraph(input).graph;
    return (g.f as (...a: number[]) => number)(...v);
  };

  it("says why when a formula gives no number anywhere, instead of drawing nothing", () => {
    expect(() => readGraph("y = sinc(x)")).toThrow(/can't be worked out as a number.*sinc/);
    expect(at("y = ln(x)", Math.E)).toBeCloseTo(1);
  });

  it("reads fractions and roots that hold powers, roots and exponentials", () => {
    expect(at("$y = \\frac{x^{2}}{2}$", 4)).toBe(8);
    expect(at("$y = \\frac{1}{\\sqrt{x}}$", 4)).toBe(0.5);
    expect(at("$f(x)=\\frac{1}{1+e^{-x}}$", 0)).toBe(0.5);
    expect(at("$y = \\sqrt[3]{x^{2}}$", 8)).toBeCloseTo(4);
    expect(at("$y = \\log_{2} x$", 8)).toBeCloseTo(3);
    expect(at("$y = \\log_{10}(x)$", 100)).toBeCloseTo(2);
  });

  it("keeps TeX's spacing as space, not a new line", () => {
    expect(readGraph("$y = 2\\;x$").scope).toEqual({});
    expect(at("$y = 2\\;x$", 3)).toBe(6);
  });

  it("reads sin x, sin^2 x and typeset products of letters", () => {
    expect(at("y = sin x", Math.PI / 2)).toBeCloseTo(1);
    expect(at("$y = \\cos^2 x$", 0)).toBeCloseTo(1);
    expect(at("$y = \\sin^{2}(x)$", Math.PI / 2)).toBeCloseTo(1);
    expect(readGraph("$F = ma$").graph).toMatchObject({ kind: "surface", x: "a", y: "m", z: "F" });
    expect(readGraph("m = 2\nb = 1\n$y = mx + b$").graph.kind).toBe("curve");
    expect(at("m = 2\nb = 1\n$y = mx + b$", 3)).toBe(7);
    expect(readGraph("v_0 = 1\n$v = v_{0} + at$").graph).toMatchObject({ kind: "surface", x: "a", y: "t", z: "v" });
  });

  it("puts x, y and z on their own axes, and names the others", () => {
    expect(readGraph("$x^2 + y^2 = r^2$").graph).toMatchObject({ kind: "implicit3", x: "x", y: "y", z: "r" });
    expect(readGraph("t^2 + x^2 = 1").graph).toMatchObject({ kind: "implicit2", x: "x", y: "t" });
  });

  it("treats phi, tau and i as letters to give a value, not built-in numbers", () => {
    expect(() => readGraph("$y = \\sin(x + \\phi) + \\tau$")).toThrow(/up to two/);
    expect(at("phi = 0\n$y = \\sin(x + \\phi)$", Math.PI / 2)).toBeCloseTo(1);
  });

  it("reads r(θ) = …, x(t) = …, and says plainly when the equation isn't last", () => {
    expect(readGraph("r(theta) = theta").graph.kind).toBe("polar");
    expect(readGraph("x(t) = t^2").graph).toMatchObject({ kind: "curve", x: "t", y: "x" });
    expect(() => readGraph("y = x^2; a = 2")).toThrow(/equation goes on the last line/);
  });

  it("keeps a 3D range the right way round", () => {
    expect(range3({ min: -10, max: 10 })).toEqual({ min: -6, max: 6 });
    expect(range3({ min: 8, max: 20 })).toEqual({ min: 8, max: 20 });
    expect(range3({ min: 6, max: 9 })).toEqual({ min: 6, max: 9 });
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

  it("samples a surface in space over the box where it is, so a small one fills the view", () => {
    const s = sampleVolume((x, y, z) => x * x + y * y + z * z - 4, { min: -6, max: 6 });
    for (const r of s.box) {
      expect(r.min).toBeLessThan(-2);
      expect(r.min).toBeGreaterThan(-3.5);
      expect(r.max).toBeGreaterThan(2);
      expect(r.max).toBeLessThan(3.5);
    }
    expect(s.v.length).toBe(41 ** 3);
    // Nowhere zero: the whole range, as sampled.
    expect(sampleVolume(() => 1, { min: -6, max: 6 }).box[0]).toEqual({ min: -6, max: 6 });
  });
});
