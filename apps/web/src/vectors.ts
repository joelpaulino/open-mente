/**
 * Vector diagrams (X2, D98): what a tutor writes to have vectors drawn, and the geometry of drawing
 * them. The tutor writes a fenced block of plain lines; the page draws it. Nothing is asked of a
 * model to draw, and nothing in the block is run: it is numbers and names.
 *
 *     ```vectors
 *     title: Adding two vectors
 *     a = (3, 1)
 *     b = (1, 2) from (3, 1)
 *     a + b = (4, 3) dashed
 *     ```
 *
 * A line is a vector: a name, its components (two for the plane, three for space), optionally where
 * its tail sits (`from`, else the origin) and `dashed`. `P = point (2, 1)` marks a point.
 */

export interface Vector {
  label: string;
  /** Where its tail is. */
  from: number[];
  /** Its components: the arrow runs from `from` to `from + by`. */
  by: number[];
  dashed: boolean;
  /** A point, not an arrow (then `by` is its position and `from` the origin). */
  point: boolean;
}
export interface VectorSpec {
  dim: 2 | 3;
  title: string | null;
  vectors: Vector[];
}

const NUMBER = String.raw`[+\-−]?(?:\d+(?:\.\d+)?|\.\d+)(?:\s*/\s*\d+(?:\.\d+)?)?`;
const TUPLE = new RegExp(String.raw`[(<\[⟨]\s*(${NUMBER}(?:\s*[,;]\s*${NUMBER}){1,2})\s*[)>\]⟩]`);
const num = (s: string): number => {
  const [a, b] = s.replace(/−/g, "-").split("/").map((x) => Number(x.trim()));
  return b === undefined ? a! : a! / b;
};
const tuple = (s: string): number[] | null => {
  const m = TUPLE.exec(s);
  if (!m) return null;
  const v = m[1]!.split(/[,;]/).map(num);
  return v.every((x) => Number.isFinite(x) && Math.abs(x) <= 1e6) ? v : null;
};
/** A name as written: "\vec{a}", "$\mathbf{u}$" and "**v**" are a, u and v; "a+b" keeps its spaces tidy. */
const tidy = (label: string) =>
  label
    .replace(/\$/g, "")
    .replace(/\\(?:vec|mathbf|mathbb|mathrm|boldsymbol|overrightarrow|hat|bar|text)\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\(?:vec|hat|bar)\s*([A-Za-z])/g, "$1")
    .replace(/\\cdot/g, "·")
    .replace(/\\times/g, "×")
    .replace(/\\[a-zA-Z]+/g, (m) => m.slice(1))
    .replace(/[{}*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24);

/** Read a block. Null when it has no vector in it (it is then shown as written). At most 12 vectors; lines that aren't vectors are skipped. */
export function parseVectors(src: string): VectorSpec | null {
  let title: string | null = null;
  const vectors: Vector[] = [];
  for (const raw of src.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;
    const named = /^title\s*:\s*(.+)$/i.exec(line);
    if (named) {
      title = named[1]!.replace(/[$*_`]/g, "").trim().slice(0, 80) || null;
      continue;
    }
    // name = (…) [from (…)] [dashed]   (":" for "=" is taken too)
    const eq = /^(.*?)\s*(?:=|:)\s*(point\s+)?(?=[(<\[⟨])(.*)$/i.exec(line);
    if (!eq) continue;
    const [head, tail] = eq[3]!.split(/\bfrom\b|\bat\b/i);
    const by = tuple(head ?? "");
    if (!by) continue;
    const from = tail ? tuple(tail) : null;
    if (tail && !from) continue;
    vectors.push({ label: tidy(eq[1]!), from: from ?? by.map(() => 0), by, dashed: /\b(?:dashed|dotted)\b/i.test(line), point: !!eq[2] });
    if (vectors.length === 12) break;
  }
  if (!vectors.length) return null;
  // In space when any is; one written with two components then lies in the plane z = 0.
  const dim = vectors.some((v) => v.by.length === 3 || v.from.length === 3) ? 3 : 2;
  const pad = (v: number[]) => [...v, 0, 0, 0].slice(0, dim);
  return { dim, title, vectors: vectors.map((v) => ({ ...v, from: pad(v.from), by: pad(v.by) })) };
}

/** Where an arrow ends. */
export const tip = (v: Vector): number[] => v.from.map((x, i) => x + v.by[i]!);

/** A step for a grid that gives about five lines across `span`: 1, 2 or 5 times a power of ten. */
export function niceStep(span: number): number {
  if (!(span > 0)) return 1;
  const rough = span / 5;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const m = rough / pow;
  return (m >= 7.5 ? 10 : m >= 3.5 ? 5 : m >= 1.5 ? 2 : 1) * pow;
}

/** The part of the plane a 2D diagram shows: every tail and tip and the origin, squared up and widened to whole steps. */
export function frame2d(spec: VectorSpec): { min: [number, number]; max: [number, number]; step: number } {
  const pts = [[0, 0], ...spec.vectors.flatMap((v) => [v.from, tip(v)])];
  let lo = [Math.min(...pts.map((p) => p[0]!)), Math.min(...pts.map((p) => p[1]!))];
  let hi = [Math.max(...pts.map((p) => p[0]!)), Math.max(...pts.map((p) => p[1]!))];
  // The same scale on both axes (an angle drawn is the angle), so the frame is square.
  const span = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, 1e-9);
  const step = niceStep(span * 1.2);
  lo = lo.map((v) => Math.floor((v - step * 0.25) / step) * step);
  hi = hi.map((v) => Math.ceil((v + step * 0.25) / step) * step);
  const side = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!);
  for (const i of [0, 1]) {
    const extra = side - (hi[i]! - lo[i]!);
    // Grown by whole steps, away from the origin's side last, so the lines stay on the grid.
    const up = Math.round(extra / step / 2) * step;
    hi[i] = hi[i]! + up;
    lo[i] = lo[i]! - (extra - up);
  }
  return { min: [lo[0]!, lo[1]!], max: [hi[0]!, hi[1]!], step };
}

/**
 * A point in space as it is drawn: turned about the vertical (z) axis by `yaw` and tipped toward the
 * viewer by `pitch` (radians), seen from far away (no perspective, so parallel arrows stay parallel).
 * x runs right, y up on the page; `depth` grows toward the viewer.
 */
export function project3d(p: readonly number[], yaw: number, pitch: number): { x: number; y: number; depth: number } {
  const [x, y, z] = [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0];
  const xr = x * Math.cos(yaw) - y * Math.sin(yaw);
  const yr = x * Math.sin(yaw) + y * Math.cos(yaw);
  return { x: xr, y: z * Math.cos(pitch) - yr * Math.sin(pitch), depth: -yr * Math.cos(pitch) - z * Math.sin(pitch) };
}

/** How far the axes of a 3D diagram run: past the furthest tail or tip, to a whole step. */
export function reach3d(spec: VectorSpec): { reach: number; step: number } {
  const far = Math.max(1e-9, ...spec.vectors.flatMap((v) => [v.from, tip(v)]).flat().map(Math.abs));
  const step = niceStep(far * 2.4);
  return { reach: Math.ceil((far * 1.15) / step) * step, step };
}

/** A component as it is written in a label: whole numbers as they are, others to two places. */
export const show = (n: number): string => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));
