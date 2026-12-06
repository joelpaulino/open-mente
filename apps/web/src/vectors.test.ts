import { describe, expect, it } from "vitest";
import { frame2d, niceStep, parseVectors, project3d, reach3d, tip } from "./vectors.ts";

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
    // Nothing to draw: shown as written.
    expect(parseVectors("no vectors here\nx = 3")).toBeNull();
  });

  it("is in space when any vector is; one written in the plane then lies in z = 0", () => {
    const spec = parseVectors("u = (1, 2, 2)\nv = (2, 0) from (0, 0, 1)\n\\mathbf{u} \\times \\mathbf{v} = (4, 4, -4) dashed")!;
    expect(spec.dim).toBe(3);
    expect(spec.vectors.map((v) => [v.label, v.from, v.by])).toEqual([["u", [0, 0, 0], [1, 2, 2]], ["v", [0, 0, 1], [2, 0, 0]], ["u × v", [0, 0, 0], [4, 4, -4]]]);
    expect(reach3d(spec)).toEqual({ reach: 6, step: 2 });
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
});
