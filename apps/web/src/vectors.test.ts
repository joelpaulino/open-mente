import { describe, expect, it } from "vitest";
import { angleBetween, frame2d, niceStep, parseVectors, planeAxes, project3d, reach3d, tip } from "./vectors.ts";

describe("vector diagrams (X2)", () => {
  it("reads a block of vectors: names, components, where the tail sits, dashed, points, a title", () => {
    const spec = parseVectors(`title: Adding two vectors
a = (3, 1)
$\\vec{b}$ = <1, 2> from (3, 1)
a + b = [4, 3] dashed
P = point (2, -1.5)
half: (1/2, −3/4)
this line is prose and is skipped
c = (1, 2, 3, 4)`)!;
    expect(spec.dim).toBe(2);
    expect(spec.title).toBe("Adding two vectors");
    expect(spec.vectors).toEqual([
      { label: "a", from: [0, 0], by: [3, 1], dashed: false, point: false },
      { label: "b", from: [3, 1], by: [1, 2], dashed: false, point: false },
      { label: "a + b", from: [0, 0], by: [4, 3], dashed: true, point: false },
      { label: "P", from: [0, 0], by: [2, -1.5], dashed: false, point: true },
      { label: "half", from: [0, 0], by: [0.5, -0.75], dashed: false, point: false },
    ]);
    expect(tip(spec.vectors[1]!)).toEqual([4, 3]);
    expect(spec).toMatchObject({ lines: [], planes: [], angles: [], matrix: null, field: null });
    // Nothing to draw: shown as written.
    expect(parseVectors("no vectors here\nx = 3")).toBeNull();
  });

  it("is in space when any vector is; one written in the plane then lies in z = 0", () => {
    const spec = parseVectors("u = (1, 2, 2)\nv = (2, 0) from (0, 0, 1)\n\\mathbf{u} \\times \\mathbf{v} = (4, 4, -4) dashed")!;
    expect(spec.dim).toBe(3);
    expect(spec.vectors.map((v) => [v.label, v.from, v.by])).toEqual([["u", [0, 0, 0], [1, 2, 2]], ["v", [0, 0, 1], [2, 0, 0]], ["u × v", [0, 0, 0], [4, 4, -4]]]);
    expect(reach3d(spec)).toEqual({ reach: 4 * 1.15, step: 2 });
  });

  it("frames a plane diagram on whole steps, square, with the origin and every arrow inside", () => {
    expect([niceStep(5), niceStep(12), niceStep(47), niceStep(0.9), niceStep(0)]).toEqual([1, 2, 10, 0.2, 1]);
    const f = frame2d(parseVectors("a = (3, 1)\nb = (1, 2) from (3, 1)")!);
    expect(f.step).toBe(1);
    expect(f.max[0] - f.min[0]).toBe(f.max[1] - f.min[1]);
    expect(f.min[0]).toBeLessThanOrEqual(0);
    expect(f.min[1]).toBeLessThanOrEqual(0);
    expect(f.max[0]).toBeGreaterThanOrEqual(4);
    expect(f.max[1]).toBeGreaterThanOrEqual(3);
    // Negative and large: still square, on the grid.
    const g = frame2d(parseVectors("w = (-40, 15)")!);
    expect(g.step).toBe(10);
    expect([g.min[0] % 10, g.max[1] % 10].map(Math.abs)).toEqual([0, 0]);
    expect(g.max[0] - g.min[0]).toBe(g.max[1] - g.min[1]);
  });

  it("projects space onto the page: z is up, and turning about z moves x and y, not z", () => {
    const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 10);
    const up = project3d([0, 0, 2], 0.6, 0);
    close(up.x, 0);
    close(up.y, 2);
    const x = project3d([1, 0, 0], 0, 0);
    close(x.x, 1);
    close(x.y, 0);
    // Turned a quarter: x points away from the viewer, so it is drawn at the centre.
    close(project3d([1, 0, 0], Math.PI / 2, 0).x, 0);
    // Tipped toward the viewer, the ground plane opens up: y shows as downward on the page.
    expect(project3d([0, 1, 0], 0, 0.5).y).toBeLessThan(0);
    // Parallel arrows stay parallel (no perspective).
    const a = project3d([1, 2, 3], 0.4, 0.3);
    const b = project3d([2, 4, 6], 0.4, 0.3);
    close(b.x, 2 * a.x);
    close(b.y, 2 * a.y);
  });

  it("reads lines, planes, angles, a matrix and a field beside the vectors", () => {
    const plane = parseVectors(`a = (3, 0)
b = (2, 2)
angle θ: a, b
angle: a, nobody
L = line through (0, 1) along (2, 1)
line (0, 0) to (1, 3)
matrix: (2, 1; 0, 1)
field: (-y, x)`)!;
    expect(plane.dim).toBe(2);
    expect(plane.angles).toEqual([{ label: "θ", a: 0, b: 1 }]);
    expect(plane.lines).toEqual([{ label: "L", through: [0, 1], dir: [2, 1] }, { label: "", through: [0, 0], dir: [1, 3] }]);
    expect(plane.matrix).toEqual([[2, 1], [0, 1]]);
    expect(plane.field).toEqual(["-y", "x"]);
    expect(angleBetween([3, 0], [2, 2])).toBeCloseTo(45, 10);
    // A field's formula is a model's, and is worked out: only plain arithmetic in x, y, z is taken.
    for (const bad of ['evaluate("1+1") + x', "zeros(100000000)*0 + x", "ones(5000,5000)[1,1]*x", "x.constructor", "import(y)", "a = 3", "x^99999", "12345678901234567890*x", "x; y", "f(x) = x"])
      expect(parseVectors(`field: (${bad}, y)`)?.field ?? null, bad).toBeNull();
    for (const good of ["-y", "x^2 + y^2", "sin(x)*cos(y)", "sqrt(abs(x)) / 2", "exp(-x^2)", "2.5*x - pi"]) expect(parseVectors(`field: (${good}, y)`)!.field, good).toEqual([good, "y"]);
    // A matrix has entries of a size that can be drawn, and no line of a picture is very long.
    expect(parseVectors(`a = (1, 2)\nmatrix: (${"9".repeat(300)}, 0; 0, 1)`)!.matrix).toBeNull();
    expect(parseVectors(`a${" ".repeat(400)} = (1, 2)`)).toBeNull();
    // Alone, each is still a picture; in space a matrix isn't drawn and a field needs three formulas.
    expect(parseVectors("matrix: [[0, -1], [1, 0]]")!.matrix).toEqual([[0, -1], [1, 0]]);
    expect(parseVectors("field: (y, -x, atan2(y, x))")).toMatchObject({ dim: 3, field: ["y", "-x", "atan2(y, x)"], vectors: [] });
    const space = parseVectors("n = (1, 1, 1)\nΠ = plane normal (1, 1, 1) through (0, 0, 2)\nline through (0, 0, 0) along (1, 0, 1)\nmatrix: (1, 0; 0, 1)\nfield: (x, y)")!;
    expect(space).toMatchObject({ dim: 3, planes: [{ label: "Π", normal: [1, 1, 1], through: [0, 0, 2] }], lines: [{ through: [0, 0, 0], dir: [1, 0, 1] }], matrix: null, field: null });
    // A plane's patch lies in it: both of its directions are perpendicular to the normal and to each other, and of length one.
    const [u, v] = planeAxes([1, 1, 1]);
    const dot = (p: number[], q: number[]) => p.reduce((n, x, i) => n + x * q[i]!, 0);
    for (const d of [dot(u, [1, 1, 1]), dot(v, [1, 1, 1]), dot(u, v)]) expect(d).toBeCloseTo(0, 10);
    for (const d of [dot(u, u), dot(v, v)]) expect(d).toBeCloseTo(1, 10);
    // A matrix or a field alone has a frame to be drawn in.
    const f = frame2d(parseVectors("field: (-y, x)")!);
    expect(f.max[0] - f.min[0]).toBeGreaterThanOrEqual(6);
  });
});
