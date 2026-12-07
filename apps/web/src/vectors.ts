/**
 * Vector diagrams (X2, D98): what a tutor writes to have vectors drawn, and the geometry of drawing
 * them. The tutor writes a fenced block of plain lines; the page draws it. Nothing is asked of a
 * model to draw. The block is numbers and names; the one thing worked out is a field's formula, and
 * only when it is plain arithmetic in x, y, z (`plainFormula`).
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
 * Besides vectors: `L = line through (0, 1) along (2, 1)` (or `line (0, 1) to (2, 2)`),
 * `plane normal (1, 1, 1) through (0, 0, 2)`, `angle θ: a, b` (between two vectors by name),
 * `matrix: (2, 1; 0, 1)` (what a 2×2 matrix does to the grid), and `field: (-y, x)` (a vector field,
 * each component a formula in x, y and, in space, z).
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
/** A whole line: through a point, along a direction. */
export interface Line {
  label: string;
  through: number[];
  dir: number[];
}
/** A plane in space: its normal, and a point on it. */
export interface Plane {
  label: string;
  normal: number[];
  through: number[];
}
/** The angle between two of the vectors, marked with an arc. */
export interface Angle {
  label: string;
  a: number;
  b: number;
}
export interface VectorSpec {
  dim: 2 | 3;
  title: string | null;
  vectors: Vector[];
  lines: Line[];
  planes: Plane[];
  angles: Angle[];
  /** A 2×2 matrix as what it does to the plane: its rows. The grid is drawn where the matrix sends it. */
  matrix: [[number, number], [number, number]] | null;
  /** A vector field: a formula for each component, in x, y (and z). */
  field: string[] | null;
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

/** The parts of "(a, b, c)" at its top level: commas inside brackets belong to a formula ("atan2(y, x)"). */
function topLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let part = "";
  for (const ch of body) {
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) {
      parts.push(part.trim());
      part = "";
    } else part += ch;
  }
  parts.push(part.trim());
  return parts;
}

/** What a field's formula may be made of: x, y, z, numbers, pi, e and these functions. */
const FIELD_WORDS = new Set(["sin", "cos", "tan", "sec", "csc", "cot", "asin", "acos", "atan", "atan2", "sinh", "cosh", "tanh", "exp", "log", "sqrt", "abs", "floor", "ceil", "round", "sign", "x", "y", "z", "pi", "e"]);
/**
 * A field's formula is written by a model and worked out by the Graph tool's reader, so only plain arithmetic
 * in x, y, z gets that far: no other names (the reader knows many more functions, some of them slow or
 * unbounded), no brackets or strings, and no number too long to be meant.
 */
export function plainFormula(text: string): boolean {
  if (!/^[0-9A-Za-z_+\-*/^()., ]+$/.test(text)) return false;
  if ((text.match(/[A-Za-z_][A-Za-z_0-9]*/g) ?? []).some((w) => !FIELD_WORDS.has(w))) return false;
  return !/\d{13,}/.test(text) && !/\^\s*-?\s*\d{4,}/.test(text);
}

/** Read a block. Null when it has nothing to draw in it (it is then shown as written). At most 12 vectors; lines that say nothing drawable are skipped. */
export function parseVectors(src: string): VectorSpec | null {
  let title: string | null = null;
  const vectors: Vector[] = [];
  const lines: Line[] = [];
  const planes: Plane[] = [];
  const wanted: { label: string; a: string; b: string }[] = [];
  let matrix: VectorSpec["matrix"] = null;
  let field: string[] | null = null;
  const all = new RegExp(TUPLE.source, "g");
  const tuples = (t: string) => [...t.matchAll(all)].map((m) => tuple(m[0])).filter((v): v is number[] => !!v);
  for (const raw of src.split("\n")) {
    // (No line of a picture is long; a very long one is slow to read and is left out.)
    if (raw.length > 300) continue;
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;
    const named = /^title\s*:\s*(.+)$/i.exec(line);
    if (named) {
      title = named[1]!.replace(/[$*_`]/g, "").trim().slice(0, 80) || null;
      continue;
    }
    // What isn't a vector: a line, a plane, an angle, a matrix, a field. (An optional name first: "L = line …".)
    const other = /^(?:(.*?)\s*[=:]\s*)?(line|plane|angle|matrix|transform|field)\b\s*(.*)$/i.exec(line);
    if (other) {
      const [, name = "", kind, rest = ""] = other;
      const what = kind!.toLowerCase();
      const pts = tuples(rest);
      if (what === "line" && pts.length === 2 && lines.length < 6) {
        const [p, q] = pts as [number[], number[]];
        const to = /\bto\b/i.test(rest);
        if (p.length === q.length) lines.push({ label: tidy(name), through: p, dir: to ? q.map((v, i) => v - p[i]!) : q });
      } else if (what === "plane" && pts.length >= 1 && pts[0]!.length === 3 && planes.length < 3) {
        planes.push({ label: tidy(name), normal: pts[0]!, through: pts[1]?.length === 3 ? pts[1] : [0, 0, 0] });
      } else if (what === "angle") {
        // "angle θ: a, b" or "θ = angle a, b"
        const m = /^(.*?)[:=]?\s*([^,:=]+),\s*([^,]+)$/.exec(rest.replace(/^between\s+/i, ""));
        if (m && wanted.length < 4) wanted.push({ label: tidy(name || m[1]!) , a: tidy(m[2]!), b: tidy(m[3]!) });
      } else if (what === "matrix" || what === "transform") {
        const nums = rest.replace(/^\s*[:=]\s*/, "").match(new RegExp(NUMBER, "g"))?.map(num) ?? [];
        if (nums.length === 4 && nums.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e6)) matrix = [[nums[0]!, nums[1]!], [nums[2]!, nums[3]!]];
      } else if (what === "field") {
        const body = /[(<\[](.*)[)>\]]\s*$/.exec(rest.replace(/^\s*[:=]\s*/, ""))?.[1];
        const parts = body ? topLevel(body) : [];
        if ((parts.length === 2 || parts.length === 3) && parts.every((p) => p.length > 0 && p.length <= 80 && plainFormula(p))) field = parts;
      }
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
  if (!vectors.length && !lines.length && !planes.length && !matrix && !field) return null;
  // In space when anything is; what was written with two components then lies in the plane z = 0.
  const dim = vectors.some((v) => v.by.length === 3 || v.from.length === 3) || lines.some((l) => l.through.length === 3) || planes.length > 0 || field?.length === 3 ? 3 : 2;
  const pad = (v: number[]) => [...v, 0, 0, 0].slice(0, dim);
  // An angle is between two vectors that were drawn, by their names.
  const index = (name: string) => vectors.findIndex((v) => !v.point && v.label.toLowerCase() === name.toLowerCase());
  const angles = wanted.map((w) => ({ label: w.label, a: index(w.a), b: index(w.b) })).filter((x) => x.a >= 0 && x.b >= 0 && x.a !== x.b);
  return {
    dim,
    title,
    vectors: vectors.map((v) => ({ ...v, from: pad(v.from), by: pad(v.by) })),
    lines: lines.filter((l) => l.dir.some((x) => x !== 0)).map((l) => ({ ...l, through: pad(l.through), dir: pad(l.dir) })),
    planes: planes.filter((p) => p.normal.some((x) => x !== 0)),
    angles,
    // (A matrix is drawn for the plane; a field's formulas must match the picture's dimension.)
    matrix: dim === 2 ? matrix : null,
    field: field && field.length === dim ? field : null,
  };
}

/** The angle between two vectors, in degrees. */
export function angleBetween(a: readonly number[], b: readonly number[]): number {
  const dot = a.reduce((n, x, i) => n + x * (b[i] ?? 0), 0);
  const len = (v: readonly number[]) => Math.hypot(...v);
  if (!len(a) || !len(b)) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, dot / (len(a) * len(b))))) * 180) / Math.PI;
}

/** Two unit vectors across a plane with this normal (and across each other): what its patch is drawn along. */
export function planeAxes(normal: readonly number[]): [number[], number[]] {
  const n = Math.hypot(...normal) || 1;
  const [a, b, c] = normal.map((x) => x / n) as [number, number, number];
  // Any direction not along the normal, made perpendicular to it.
  const seed = Math.abs(c) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u0 = [b * seed[2]! - c * seed[1]!, c * seed[0]! - a * seed[2]!, a * seed[1]! - b * seed[0]!];
  const ul = Math.hypot(...u0);
  const u = u0.map((x) => x / ul);
  return [u, [b * u[2]! - c * u[1]!, c * u[0]! - a * u[2]!, a * u[1]! - b * u[0]!]];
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
  const m = spec.matrix;
  const pts = [
    [0, 0],
    ...spec.vectors.flatMap((v) => [v.from, tip(v)]),
    ...spec.lines.map((l) => l.through),
    // What a matrix does is seen on the unit square and where it lands; a field or a line alone needs some plane to be in.
    ...(m ? [[1, 1], [m[0][0], m[1][0]], [m[0][1], m[1][1]], [m[0][0] + m[0][1], m[1][0] + m[1][1]]] : []),
    ...(spec.field || (!spec.vectors.length && !m) ? [[-3, -3], [3, 3]] : []),
  ];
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

/** How far the axes of a 3D diagram run (a little past the furthest tail or tip), and the step of the marks along them (three or four an axis). */
export function reach3d(spec: VectorSpec): { reach: number; step: number } {
  const given = [...spec.vectors.flatMap((v) => [v.from, tip(v)]), ...spec.lines.map((l) => l.through), ...spec.planes.map((p) => p.through)].flat().map(Math.abs);
  // (Nothing with a size of its own, a field or a plane through the origin: three units each way.)
  const far = Math.max(1e-9, ...(given.some((x) => x > 0) ? given : [3]));
  return { reach: far * 1.15, step: niceStep(far * 2) };
}

/** A component as it is written in a label: whole numbers as they are, others to two places. */
export const show = (n: number): string => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));
