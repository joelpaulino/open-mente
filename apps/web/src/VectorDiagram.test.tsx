import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { fieldAt, VectorDiagram } from "./VectorDiagram.tsx";
import { parseVectors } from "./vectors.ts";

const draw = (block: string) => renderToStaticMarkup(<VectorDiagram spec={parseVectors(block)!} />);
const count = (html: string, re: RegExp) => html.match(re)?.length ?? 0;

const BLOCKS = {
  sum: "title: Adding two vectors\na = (3, 1)\nb = (1, 2) from (3, 1)\na + b = (4, 3) dashed\nangle θ: a, a + b",
  line: "u = (2, 2)\nL = line through (0, 1) along (2, -1)\nP = point (2, 0)",
  matrix: "title: A shear\nmatrix: (1, 1; 0, 1)",
  field: "title: A rotation field\nfield: (-y, x)",
  cross: "title: A cross product\nu = (2, 0, 0)\nv = (0, 2, 0)\nu × v = (0, 0, 4) dashed\nangle: u, v",
  plane: "n = (1, 1, 1)\nΠ = plane normal (1, 1, 1) through (0, 0, 2)\nline through (0, 0, 0) along (1, 1, 1)",
  field3: "field: (-y, x, 0.5)",
};

describe("drawing vectors (X2)", () => {
  it("draws arrows, names and a key in the plane, with an angle's arc", () => {
    const html = draw(BLOCKS.sum);
    expect(count(html, /stroke-width="2.4"/g)).toBe(3);
    expect(html).toContain('stroke-dasharray="6 5"');
    expect(html).toContain("<strong>Adding two vectors</strong>");
    expect(html).toContain("b = (1, 2), from (3, 1)");
    expect(count(html, /class="arc"/g)).toBe(1);
    expect(html).toMatch(/θ = 18\.43° between a and a \+ b/);
    expect(html).not.toContain("Drag the picture");
  });

  it("draws a line, a point, what a matrix does to the grid, and a field", () => {
    expect(draw(BLOCKS.line)).toContain("L: through (0, 1) along (2, -1)");
    expect(count(draw(BLOCKS.line), /<circle/g)).toBe(1);
    const sheared = draw(BLOCKS.matrix);
    expect(count(sheared, /class="grid-moved"/g)).toBeGreaterThan(10);
    expect(sheared).toContain("(1, 0) goes to (1, 0), (0, 1) to (1, 1)");
    const field = draw(BLOCKS.field);
    expect(count(field, /class="field"/g)).toBeGreaterThan(20);
    // A field's formulas are a model's: plain arithmetic in x, y, z is worked out, anything else is not a field.
    expect(fieldAt(["-y", "x"], 2)!([1, 2])).toEqual([-2, 1]);
    expect(fieldAt(["x*y", "sin(x)", "z^2"], 3)!([2, 3, 4])).toEqual([6, Math.sin(2), 16]);
    expect(fieldAt(["alert(1)", "x"], 2)).toBeNull();
    expect(fieldAt(["zeros(100000000)*0 + x", "y"], 2)).toBeNull();
    expect(draw("a = (1, 2)\nfield: (alert(1), x)")).not.toContain('class="field"');
  });

  it("draws in space, turnable: axes, the floor, shadows, a plane, an arc, a field", () => {
    const cross = draw(BLOCKS.cross);
    expect(cross).toContain('class="turnable"');
    expect(cross).toContain("Drag the picture to turn it.");
    expect(count(cross, /stroke-width="2.4"/g)).toBe(3);
    expect(cross).toMatch(/angle = 90° between u and v/);
    const plane = draw(BLOCKS.plane);
    expect(count(plane, /class="plane"/g)).toBe(1);
    expect(plane).toContain("Π: normal (1, 1, 1) through (0, 0, 2)");
    expect(count(draw(BLOCKS.field3), /class="field"/g)).toBeGreaterThan(20);
  });
});
