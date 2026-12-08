import { limitOf, readGraph, type Parsed, type Range } from "./graph.ts";

/**
 * A graph a tutor (or a lesson's writer) asked for: a fenced block of functions the page draws on one
 * set of axes, with the Graph tool's reader.
 *
 * ```graph
 * title: A parabola and its tangent at x = 1
 * y = x^2
 * y = 2x - 1
 * from -3 to 3
 * ```
 *
 * A model wrote the block, and its lines are worked out as mathematics on this computer. So a line is
 * read only if it is plain arithmetic in single letters and the functions a calculator has
 * (`plainEquation`): the reader knows many more names, some slow or unbounded, and none of them is
 * reachable from a block. Anything else in the block is left out, and a block with nothing to draw is
 * shown as it was written.
 */

/** The most functions on one graph. */
export const FUNCTIONS_MAX = 10;
/** Where an equation in x, y and z holds: each is a whole volume worked out, so only a few. */
const IMPLICIT3_MAX = 2;

/** The names a block's equation may use besides single letters. */
const NAMES = new Set(["sin", "cos", "tan", "sec", "csc", "cot", "asin", "acos", "atan", "sinh", "cosh", "tanh", "exp", "log", "ln", "sqrt", "abs", "floor", "ceil", "round", "sign", "pi", "theta"]);

/**
 * Is this line plain enough to work out? Digits, single letters, the names above, + - * / ^ ( ) . , = and bars;
 * no other name (single letters are variables), no brackets, strings or anything else, no number too long to be
 * meant, no tower of a power.
 */
export function plainEquation(line: string): boolean {
  if (line.length > 200 || !/^[0-9A-Za-z+\-*/^()., =|]+$/.test(line)) return false;
  if ((line.match(/[A-Za-z]+/g) ?? []).some((w) => w.length > 1 && !NAMES.has(w))) return false;
  // A point is a decimal point (not "2.e5", not a method of a value: "sqrt(-1).abs()"); no number in e-notation or
  // too long to be meant; no huge power, and no tower of them.
  if (/\.(?!\d)/.test(line) || /\d[eE][+-]?\d/.test(line) || /\d{13,}/.test(line)) return false;
  return !/\^[\s(+-]*\d{4,}/.test(line) && (line.match(/\^/g) ?? []).length <= 6;
}

export interface GraphBlock {
  title: string | null;
  /** The range of the first variable (x): what the block gave, or −10 to 10. */
  range: Range;
  /** Curves in the plane (also where an equation in x and y holds), polar curves, or surfaces in space: never mixed. */
  kind: "plane" | "polar" | "space";
  items: { text: string; parsed: Parsed }[];
  /** Lines that asked for something but aren't drawn (not plain, not readable, or of another kind): said under the picture. */
  left: string[];
}

/** A value for a letter (a = 2, k = 1/2, c = pi/4): a single letter that isn't an axis or a constant, and arithmetic with no other letter in it. */
const VALUE = /^([A-Za-z])\s*=\s*((?:[0-9+\-*/^(). ]|pi|sqrt)+)$/;

/** Read a block. Null when it has nothing to draw. Lines that aren't a function the block may hold are left out, and listed. */
export function readGraphBlock(src: string): GraphBlock | null {
  let title: string | null = null;
  let range: Range = { min: -10, max: 10 };
  const values: string[] = [];
  const lines: string[] = [];
  const left: string[] = [];
  for (const raw of src.split("\n").slice(0, 40)) {
    const line = raw.trim().slice(0, 300);
    if (!line) continue;
    const named = /^title\s*:\s*(.+)$/i.exec(line);
    if (named) {
      title = named[1]!.replace(/[<>]/g, "").slice(0, 100);
      continue;
    }
    const span = /^from\s+(-?\d+(?:\.\d+)?)\s+to\s+(-?\d+(?:\.\d+)?)$/i.exec(line);
    if (span) {
      const [a, b] = [Number(span[1]), Number(span[2])];
      if (a < b && b - a <= 1e6 && Math.abs(a) <= 1e6 && Math.abs(b) <= 1e6) range = { min: a, max: b };
      continue;
    }
    const value = VALUE.exec(line);
    if (value && !/^[xyzrXYZ]$/.test(value[1]!)) {
      // e and i are numbers already: a block doesn't get to say otherwise under a legend that reads e^x.
      if (/^[ei]$/.test(value[1]!) || !plainEquation(line) || values.length >= 10) left.push(line);
      else values.push(line);
      continue;
    }
    lines.push(line);
  }
  // The values hold for every function, wherever in the block they were written.
  const items: GraphBlock["items"] = [];
  for (const line of lines) {
    let parsed: Parsed | null = null;
    if (items.length < FUNCTIONS_MAX && plainEquation(line) && !limitOf(line))
      try {
        parsed = readGraph([...values, line].join("\n"));
      } catch {
        // Not something that can be drawn.
      }
    // A letter with no value makes "y = a*x^2" a surface over x and a: not what was asked for, so it isn't drawn.
    const g = parsed?.graph;
    if (g?.kind === "surface" && !(g.x === "x" && g.y === "y" && g.z === "z")) parsed = null;
    if (parsed) items.push({ text: line, parsed });
    else left.push(line);
  }
  const of = (p: Parsed): GraphBlock["kind"] => (p.graph.kind === "polar" ? "polar" : p.graph.kind === "surface" || p.graph.kind === "implicit3" ? "space" : "plane");
  // In space if any line is a surface; otherwise what the first function is decides. The others of that kind are drawn.
  const kind = items.some((i) => of(i.parsed) === "space") ? "space" : items[0] ? of(items[0].parsed) : "plane";
  // Among surfaces, "z = 4 - x" is a surface too (a plane), not a curve: z over x and y, though it uses only one.
  if (kind === "space")
    for (const item of items) {
      const g = item.parsed.graph;
      if (g.kind === "curve" && g.y === "z" && !g.swap) item.parsed = { ...item.parsed, graph: { kind: "surface", x: "x", y: "y", z: "z", f: g.x === "y" ? (_x, y) => g.f(y) : (x) => g.f(x) } };
    }
  let volumes = 0;
  const same = items.filter((i) => (of(i.parsed) === kind && (i.parsed.graph.kind !== "implicit3" || ++volumes <= IMPLICIT3_MAX)) || (left.push(i.text), false));
  if (same.length === 0) return null;
  return { title, range, kind, items: same, left: left.slice(0, 6).map((l) => l.slice(0, 80)) };
}
