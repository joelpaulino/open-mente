import { describe, expect, it } from "vitest";
import { readGraphs } from "./graph.ts";

describe("several functions on one graph in the Graph tab (GR5)", () => {
  it("reads one as before, and several one a line, with values given anywhere", () => {
    expect(readGraphs("a = 2\ny = a * exp(-x^2)")).toHaveLength(1);
    const two = readGraphs("y = x^2\ny = 2x - 1");
    expect(two.map((p) => [p.text, p.parsed.graph.kind])).toEqual([["y = x^2", "curve"], ["y = 2x - 1", "curve"]]);
    const valued = readGraphs("y = a*x\na = 3\ny = x + a");
    const [first, second] = valued.map((p) => p.parsed.graph);
    if (first?.kind === "curve" && second?.kind === "curve") {
      expect(first.f(2)).toBe(6);
      expect(second.f(2)).toBe(5);
    } else throw new Error("not two curves");
    expect(readGraphs("x^2 + y^2 = 9\ny = x").map((p) => p.parsed.graph.kind)).toEqual(["implicit2", "curve"]);
    expect(readGraphs("z = x^2 + y^2\nz = 4 - x").map((p) => p.parsed.graph.kind)).toEqual(["surface", "surface"]);
    expect(readGraphs("r = 1 + cos(theta)\nr = 2").map((p) => p.parsed.graph.kind)).toEqual(["polar", "polar"]);
  });
  it("reads whatever it read before as one, as before", () => {
    for (const one of ["r = 3\nx^2 + y^2 = r^2", "t = 2\ny = t*x", "R = 3\nx^2 + y^2 = R^2", "T = 3\ny = sin(2*pi*x/T)", "x1 = 2\nb = x1 + 1\ny = b*x", "a = 2\ny = a * exp(-x^2)", "r = 1 + cos(theta)"])
      expect(readGraphs(one), one).toHaveLength(1);
    // A radius among several functions is a value: two circles.
    expect(readGraphs("r = 3\nx^2 + y^2 = r^2\nx^2 + y^2 = 4").map((p) => p.parsed.graph.kind)).toEqual(["implicit2", "implicit2"]);
    // A label for each, even beside a value whose name has an axis letter in it.
    expect(readGraphs("y = x\nc = tan(1)\ny = c*x").map((p) => p.text)).toEqual(["y = x", "y = c*x"]);
  });
  it("says why when they can't share a graph", () => {
    expect(() => readGraphs("y = x\nz = x*y")).toThrow(/all of one kind/);
    expect(() => readGraphs("lim x->2 x^2\ny = x")).toThrow(/limit is graphed on its own/);
    expect(() => readGraphs(Array.from({ length: 11 }, (_, k) => `y = ${k}x`).join("\n"))).toThrow(/Up to 10/);
    expect(() => readGraphs("y = x\ny = (")).toThrow(/^"y = \("/);
  });
});
