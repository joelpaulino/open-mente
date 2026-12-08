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
    expect(readGraphBlock("y = x\nfrom 5 to 1")).toMatchObject({ range: { min: -10, max: 10 }, left: ["from 5 to 1"] });
    expect(readGraphBlock("y = x\nfrom -1e9 to 1e9")!.range).toEqual({ min: -10, max: 10 });
  });
});

describe("a block a tutor would plausibly write is drawn as meant, or said to be left out", () => {
  const kinds = (b: string) => readGraphBlock(b)?.items.map((i) => i.parsed.graph.kind);
  it("gives letters their values: built on e, on a function, on another value; by family; untouched by a bad one", () => {
    const f = (b: string, k = 0) => {
      const g = readGraphBlock(b)!.items[k]!.parsed.graph;
      if (g.kind !== "curve") throw new Error(`${b}: ${g.kind}`);
      return g.f;
    };
    expect(f("a = e\ny = a^x")(1)).toBeCloseTo(Math.E);
    expect(f("k = log(2)/5\ny = exp(-k*x)")(5)).toBeCloseTo(0.5);
    expect(f("a = 2\nb = a^2\ny = a*x + b")(1)).toBe(6);
    expect(f("i = 0.05\ny = 1000*(1 + i)^x")(1)).toBeCloseTo(1050);
    // A family: each curve takes the value written before it.
    expect(f("a = 1\ny = a*x^2\na = 2\ny = a*x^2", 0)(3)).toBe(9);
    expect(f("a = 1\ny = a*x^2\na = 2\ny = a*x^2", 1)(3)).toBe(18);
    // A value nothing uses doesn't empty the block, whatever it is.
    expect(readGraphBlock("a = 1/0\ny = x^2\ny = x")!.items).toHaveLength(2);
  });
  it("doesn't draw a letter with no value as one more axis", () => {
    for (const none of ["y = c", "y = a^2 + 1", "x = c", "x^2 + y^2 = a", "x*y = k", "y = sin", "X = 2", "y = i*x"]) expect(readGraphBlock(none)).toBeNull();
    // r is a number where a line uses it as one: a circle of radius 3, not a cone.
    expect(readGraphBlock("x^2 + y^2 = r^2\nr = 3\ny = x")).toMatchObject({ kind: "plane", left: [] });
    expect(kinds("x^2 + y^2 = r^2\nr = 3\ny = x")).toEqual(["implicit2", "curve"]);
    expect(readGraphBlock("z = x^2 + y^2\nz = c")).toMatchObject({ kind: "space", left: ["z = c"] });
  });
  it("takes z = … for a surface even of one letter, and a range in multiples of pi", () => {
    expect(kinds("z = x^2")).toEqual(["surface"]);
    expect(kinds("z = x^2\nz = y^2\nz = 5")).toEqual(["surface", "surface", "surface"]);
    expect(readGraphBlock("y = sin(x)\nfrom -2pi to 2pi")!.range).toEqual({ min: -2 * Math.PI, max: 2 * Math.PI });
    expect(readGraphBlock("y = sin(x)\nfrom 0 to 3*pi/2")!.range.max).toBeCloseTo(4.712389);
    expect(readGraphBlock("y = x\nfrom here to there")).toMatchObject({ range: { min: -10, max: 10 }, left: ["from here to there"] });
    expect(kinds("r = 1 + cos(theta)\nr = 2")).toEqual(["polar", "polar"]);
  });
  it("takes function notation, values built on values written anywhere, and a polar range", () => {
    expect(kinds("f(x) = x^2\ng(x) = 2x - 1")).toEqual(["curve", "curve"]);
    expect(kinds("h(t) = t^2")).toEqual(["curve"]);
    const f = (b: string, k = 0) => {
      const g = readGraphBlock(b)!.items[k]!.parsed.graph;
      if (g.kind !== "curve") throw new Error(`${b}: ${g.kind}`);
      return g.f;
    };
    // What a value is built on is taken where that value was written.
    expect(f("a = 1\nb = a + 1\na = 5\ny = b*x")(1)).toBe(2);
    expect(f("a = 1\nb = a + 1\ny = b*x\na = 5\ny = b*x + a", 1)(1)).toBe(7);
    expect(f("y = b*x\nb = a^2\na = 3")(1)).toBe(9);
    expect(readGraphBlock("a = b\nb = a\ny = a*x")).toBeNull();
    expect(readGraphBlock("r = theta\nfrom 0 to 4pi")).toMatchObject({ kind: "polar", ranged: true });
    // A letter with digits after it would be a name of its own, one more axis.
    for (const named of ["y = a2*x", "y = x2", "y = 3x2 + 1", "y = theta2", "y = e1"]) expect(plainEquation(named), named).toBe(false);
  });
  it("is read quickly whatever it holds", () => {
    const nested = `y = ${"sin(".repeat(22)}x${")".repeat(22)}`;
    expect(plainEquation(nested)).toBe(false);
    const slow = Array.from({ length: 40 }, () => `sqrt(-1)*y*z${"*x".repeat(50)}=z`).join("\n");
    const t0 = performance.now();
    readGraphBlock(`${nested}\n${slow}`);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
  it("writes a product with a star so that it can be typeset", () => {
    expect(readGraphBlock("s = 2\ny = x*s")!.items[0]!.parsed.tex).not.toMatch(/cdots|cdot[a-z]/);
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
