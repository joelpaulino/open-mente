import { describe, expect, it } from "vitest";
import { plainEquation, readGraphBlock } from "./graphBlock.ts";

describe("a graph a tutor asks for", () => {
  it("reads up to ten functions onto one set of axes", () => {
    const g = readGraphBlock("title: A parabola and its tangent at x = 1\ny = x^2\ny = 2x - 1\nfrom -3 to 3")!;
    expect(g).toMatchObject({ title: "A parabola and its tangent at x = 1", range: { min: -3, max: 3 }, kind: "plane" });
    expect(g.items.map((i) => i.text)).toEqual(["y = x^2", "y = 2x - 1"]);
    const [parabola, tangent] = g.items.map((i) => i.parsed.graph);
    if (parabola!.kind === "curve" && tangent!.kind === "curve") {
      expect(parabola!.f(3)).toBe(9);
      expect(tangent!.f(1)).toBe(1);
    }
    const many = readGraphBlock(Array.from({ length: 14 }, (_, k) => `y = ${k + 1}x`).join("\n"))!;
    expect(many.items).toHaveLength(10);
    expect(many.range).toEqual({ min: -10, max: 10 });
  });
  it("takes values for letters, expressions, and curves where an equation holds", () => {
    const g = readGraphBlock("a = 2\ny = a*x^2\nsin(x)/x\nx^2 + y^2 = 9")!;
    expect(g.items.map((i) => i.parsed.graph.kind)).toEqual(["curve", "curve", "implicit2"]);
    const first = g.items[0]!.parsed.graph;
    if (first.kind === "curve") expect(first.f(3)).toBe(18);
  });
  it("draws surfaces in space, or polar curves, but doesn't mix the kinds: the first decides", () => {
    const space = readGraphBlock("z = x^2 + y^2\nz = 4 - x\ny = x^2")!;
    expect(space.kind).toBe("space");
    expect(space.items.map((i) => i.text)).toEqual(["z = x^2 + y^2", "z = 4 - x"]);
    const plane = space.items[1]!.parsed.graph;
    expect(plane.kind).toBe("surface");
    if (plane.kind === "surface") expect(plane.f(1, 7)).toBe(3);
    const polar = readGraphBlock("r = 1 + cos(theta)\nr = 2\ny = x")!;
    expect(polar.kind).toBe("polar");
    expect(polar.items).toHaveLength(2);
    // A surface anywhere in the block puts it in space, whichever line came first; what isn't one is said to be left out.
    const mixed = readGraphBlock("y = x\nz = x*y")!;
    expect(mixed).toMatchObject({ kind: "space", left: ["y = x"] });
    expect(readGraphBlock("z = 4 - x\nz = x^2 + y^2")!.items.map((i) => i.parsed.graph.kind)).toEqual(["surface", "surface"]);
    // Where an equation in three letters holds is a whole volume worked out: two at most.
    expect(readGraphBlock("x^2 + y^2 + z^2 = 4\nx^2 + y^2 + z^2 = 9\nx^2 + y^2 + z^2 = 16")!.items).toHaveLength(2);
  });
  it("is nothing when there is nothing to draw", () => {
    for (const none of ["", "title: only a title", "y = ", "from 3 to 1", "a = 2", "lim x->2 x^2", "y = a*x^2", "y = m*x + b"]) expect(readGraphBlock(none)).toBeNull();
    // Values are arithmetic too, hold wherever they are written, and never replace e.
    const valued = readGraphBlock("y = a*x + k\na = pi\nk = 1/2\ne = 2\ny = e^x\ny = 2x(x + 1)\ny = q*x")!;
    expect(valued).toMatchObject({ kind: "plane", left: ["e = 2", "y = q*x"] });
    const [line, exp, cubic] = valued.items.map((i) => i.parsed.graph);
    if (line!.kind === "curve" && exp!.kind === "curve" && cubic!.kind === "curve") {
      expect(line!.f(1)).toBeCloseTo(Math.PI + 0.5);
      expect(exp!.f(1)).toBeCloseTo(Math.E);
      expect(cubic!.f(2)).toBe(12);
    } else throw new Error("not three curves");
    // A range that isn't one is ignored, not obeyed.
    expect(readGraphBlock("y = x\nfrom 5 to 1")!.range).toEqual({ min: -10, max: 10 });
    expect(readGraphBlock("y = x\nfrom -1e9 to 1e9")!.range).toEqual({ min: -10, max: 10 });
  });
});

describe("what a block's line may be (a model wrote it, and it is worked out here)", () => {
  it("lets plain arithmetic through", () => {
    for (const ok of ["y = x^2", "y = 2x - 1", "(x + 1)/(x - 2)", "y = sin(x) + cos(2x)", "r = 1 + cos(theta)", "z = exp(-(x^2 + y^2))", "y = |x - 1|", "y = sqrt(abs(x))", "y = ln(x)", "y = a*x + b", "x^2 + y^2 = 9", "y = 3.5e", "y = pi*x"]) expect(plainEquation(ok)).toBe(true);
  });
  it("lets nothing else through", () => {
    const hostile = [
      "y = factorial(x)", // a name the calculator doesn't have
      "y = zeros(1000000)", // the reader's matrix makers
      "y = range(0, 1e9)",
      "y = import(x)",
      "y = evaluate(x)",
      "y = parse(x)",
      "y = gamma(x)",
      "y = x!", // a factorial
      "y = [1, 2, 3]", // a matrix
      "y = {a: 1}",
      "y = x; z = 2", // a second statement
      "y = \"x\"",
      "y = x % 2",
      "y = x:10", // a range
      "y = x^99999", // a power meant to be slow
      "y = x^(99999)",
      "y = 1e999",
      "y = 2.e5*x", // e-notation by another door
      "y = x^2.e3",
      "y = x^+9999",
      "y = sqrt(-1).abs()", // a method of a value
      "y = x^x^x^x^x^x^x^x", // a tower
      "y = 1234567890123456",
      "y = \\frac{1}{x}", // not plain
      "y = $x$",
      "f(x) = xx + sinx", // a name that isn't one
      "y = cos(x) > 0 ? 1 : 2",
      "y = x\ny = 2",
      `y = ${"(".repeat(120)}x${")".repeat(120)}`, // too long to be meant
    ];
    for (const no of hostile) expect(plainEquation(no)).toBe(false);
    // And so a block of them draws nothing, or only what is plain.
    expect(readGraphBlock(hostile.filter((h) => !h.includes("\n")).join("\n"))).toBeNull();
    expect(readGraphBlock(`y = zeros(1000000)\ny = x^2`)!.items.map((i) => i.text)).toEqual(["y = x^2"]);
  });
});
