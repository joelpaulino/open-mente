import { describe, expect, it } from "vitest";
import { readGraphs } from "./graph.ts";

describe("several functions on one graph in the Graph tab (GR5)", () => {
  it("reads one as before, and several one a line, with values given anywhere", () => {
    expect(readGraphs("a = 2\ny = a * exp(-x^2)")).toHaveLength(1);
    const two = readGraphs("y = x^2\ny = 2x - 1");
    expect(two.map((p) => p.graph.kind)).toEqual(["curve", "curve"]);
    const valued = readGraphs("y = a*x\na = 3\ny = x + a");
    const [first, second] = valued.map((p) => p.graph);
    if (first?.kind === "curve" && second?.kind === "curve") {
      expect(first.f(2)).toBe(6);
      expect(second.f(2)).toBe(5);
    } else throw new Error("not two curves");
    expect(readGraphs("x^2 + y^2 = 9\ny = x").map((p) => p.graph.kind)).toEqual(["implicit2", "curve"]);
    expect(readGraphs("z = x^2 + y^2\nz = 4 - x").map((p) => p.graph.kind)).toEqual(["surface", "surface"]);
    expect(readGraphs("r = 1 + cos(theta)\nr = 2").map((p) => p.graph.kind)).toEqual(["polar", "polar"]);
  });
  it("says why when they can't share a graph", () => {
    expect(() => readGraphs("y = x\nz = x*y")).toThrow(/all of one kind/);
    expect(() => readGraphs("lim x->2 x^2\ny = x")).toThrow(/limit is graphed on its own/);
    expect(() => readGraphs(Array.from({ length: 11 }, (_, k) => `y = ${k}x`).join("\n"))).toThrow(/Up to 10/);
    expect(() => readGraphs("y = x\ny = (")).toThrow(/^"y = \("/);
  });
});
