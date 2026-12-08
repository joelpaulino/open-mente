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
 * A model wrote the block (or it was pasted), and its lines are worked out as mathematics on this computer, with no
 * click. So a line is read only if it is plain arithmetic in single letters and the functions a calculator has
 * (`plainEquation`): the reader knows many more names, some slow or unbounded, and none of them is reachable from a
 * block. Reading is bounded too: few lines, short lines, shallow nesting, and a clock. Anything else in the block is
 * left out and said under the picture, and a block with nothing to draw is shown as it was written.
 */

/** The most functions on one graph. */
export const FUNCTIONS_MAX = 10;
/** Where an equation in x, y and z holds: each is a whole volume worked out, so only a few. */
const IMPLICIT3_MAX = 2;
/** The most lines tried as functions (some may not be readable), and how long reading a block may take. */
const TRIED_MAX = 14;
const READ_MS = 250;

/** A calculator's functions, and the two names that are numbers or variables. */
const FUNCTIONS = ["sin", "cos", "tan", "sec", "csc", "cot", "asin", "acos", "atan", "sinh", "cosh", "tanh", "exp", "log", "ln", "sqrt", "abs", "floor", "ceil", "round", "sign"];
const NAMES = new Set([...FUNCTIONS, "pi", "theta"]);

/**
 * Is this line plain enough to work out? Digits, single letters, the names above, + - * / ^ ( ) . , = and bars;
 * no other name (single letters are variables), no brackets, strings or anything else.
 */
export function plainEquation(line: string): boolean {
  if (line.length > 120 || !/^[0-9A-Za-z+\-*/^()., =|]+$/.test(line)) return false;
  const words = line.match(/[A-Za-z]+/g) ?? [];
  if (words.some((w) => w.length > 1 && !NAMES.has(w))) return false;
  // A letter with digits after it ("a2", "x2") would be a name of its own, one more axis: only single letters.
  if (/[A-Za-z]\d/.test(line)) return false;
  // A function is called: "sin(x)", not "sin" as if it were a letter.
  if (FUNCTIONS.some((f) => new RegExp(`(?:^|[^A-Za-z])${f}(?![A-Za-z]| *\\()`).test(line))) return false;
  // A point is a decimal point (not "2.e5", not a method of a value: "sqrt(-1).abs()"); no number in e-notation or
  // too long to be meant; no huge power, and no tower of them.
  if (/\.(?!\d)/.test(line) || /\d[eE][+-]?\d/.test(line) || /\d{13,}/.test(line)) return false;
  if (/\^[\s(+-]*\d{4,}/.test(line) || (line.match(/\^/g) ?? []).length > 6 || (line.match(/\|/g) ?? []).length > 4) return false;
  // Nothing nested deeply: writing a formula out (for the legend) doubles its work with every function inside a function.
  let depth = 0;
  for (const c of line) {
    if (c === "(" && ++depth > 5) return false;
    if (c === ")") depth--;
  }
  return true;
}

export interface GraphBlock {
  title: string | null;
  /** The range of the first variable (x): what the block gave, or −10 to 10. */
  range: Range;
  /** The block gave its range ("from 0 to 4pi"): a polar curve is drawn over it instead of one turn. */
  ranged: boolean;
  /** Curves in the plane (also where an equation in x and y holds), polar curves, or surfaces in space: never mixed. */
  kind: "plane" | "polar" | "space";
  items: { text: string; parsed: Parsed }[];
  /** Lines that asked for something but aren't drawn (not plain, not readable, a letter with no value, another kind): said under the picture. */
  left: string[];
}

/** The single letters in a line (not the letters of a name). */
const lettersOf = (line: string): string[] => (line.match(/[A-Za-z]+/g) ?? []).filter((w) => w.length === 1);

/** An end of a range: a number, or a simple multiple of pi (-pi, 2pi, pi/2, 3*pi/4). */
function end(text: string): number | null {
  const m = /^(-?)(\d+(?:\.\d+)?)?\*?(pi)?(?:\/(\d+))?$/.exec(text.replace(/\s+/g, ""));
  if (!m || (!m[2] && !m[3]) || (m[4] && !m[3])) return null;
  const v = ((m[1] ? -1 : 1) * (m[2] ? Number(m[2]) : 1) * (m[3] ? Math.PI : 1)) / (m[4] ? Number(m[4]) : 1);
  return Number.isFinite(v) && Math.abs(v) <= 1e6 ? v : null;
}

/** Read a block. Null when it has nothing to draw. Lines that aren't a function the block may hold are left out, and listed. */
export function readGraphBlock(src: string): GraphBlock | null {
  const started = performance.now();
  let title: string | null = null;
  let range: Range = { min: -10, max: 10 };
  let ranged = false;
  /** A value for a letter (a = 2, k = log(2)/5, b = a^2): where it was written, the letter, the line. */
  const values: { at: number; letter: string; line: string }[] = [];
  const lines: { at: number; line: string }[] = [];
  const left: string[] = [];
  // r is a polar curve's own letter ("r = 2" is a circle), unless another line uses it as a number: x^2 + y^2 = r^2.
  const radius = src.split("\n").some((l) => !/^\s*r\s*=/.test(l) && !/^\s*title\s*:/i.test(l) && lettersOf(l).includes("r"));
  src
    .split("\n")
    .slice(0, 40)
    .forEach((raw, at) => {
      const line = raw.trim().slice(0, 300);
      if (!line) return;
      const named = /^title\s*:\s*(.+)$/i.exec(line);
      if (named) {
        title = named[1]!.replace(/[<>]/g, "").slice(0, 100);
        return;
      }
      const span = /^from\s+(\S.*?)\s+to\s+(\S.*)$/i.exec(line);
      if (span) {
        const [a, b] = [end(span[1]!), end(span[2]!)];
        if (a !== null && b !== null && a < b) {
          range = { min: a, max: b };
          ranged = true;
        } else left.push(line);
        return;
      }
      // A value: a single letter that isn't an axis or e, given arithmetic in numbers and other values (a = 2, k = log(2)/5, b = a^2).
      const value = /^([A-Za-z])\s*=\s*(.+)$/.exec(line);
      // e is the number e: a block doesn't get to say otherwise under a legend that reads e^x.
      if (value?.[1] === "e") {
        left.push(line);
        return;
      }
      if (value && !/^[xyzXYZ]$/.test(value[1]!) && (value[1] !== "r" || radius) && !/theta/.test(value[2]!) && !lettersOf(value[2]!).some((l) => /^[xyzXYZ]$/.test(l) || (l === "r" && !radius))) {
        if (plainEquation(line) && values.length < 20) values.push({ at, letter: value[1]!, line });
        else left.push(line);
        return;
      }
      lines.push({ at, line });
    });
  /**
   * A letter's value as seen from a line of the block: the one written last before it, or, never given before it, the
   * first after it; written out in numbers and constants, the values it is built on taken in the same way from where it
   * was written. Null when there is none, it goes round in a circle, or it gets too long to be meant.
   */
  const valueOf = (letter: string, at: number, visiting: Set<string>): string | null => {
    const v = values.filter((w) => w.letter === letter && w.at < at).pop() ?? values.find((w) => w.letter === letter);
    if (!v || visiting.has(`${letter}@${v.at}`)) return null;
    const inner = new Set(visiting).add(`${letter}@${v.at}`);
    let failed = false;
    const text = v.line.slice(v.line.indexOf("=") + 1).replace(/[A-Za-z]+/g, (w) => {
      if (w.length > 1 || w === "e" || failed) return w;
      const sub = valueOf(w, v.at, inner);
      if (sub === null) failed = true;
      return `(${sub ?? ""})`;
    });
    return failed || text.length > 600 ? null : text.trim();
  };
  const items: GraphBlock["items"] = [];
  let tried = 0;
  for (const { at, line } of lines) {
    let parsed: Parsed | null = null;
    // The letters a line may use: its axes (x, y, z; or r, for a polar one, with theta), e, the name and variable of
    // "f(x) =", and letters given a value. Any other letter would be read as one more axis ("y = a*x^2" a surface over
    // x and a), which nobody asked for.
    const polar = /^r\s*(?:\(\s*theta\s*\))?\s*=/.test(line);
    const named = /^([A-Za-z])\s*\(\s*([A-Za-z])\s*\)\s*=/.exec(line);
    const letters = lettersOf(named ? line.slice(named[0].length) : line);
    const own = (l: string) => l === "e" || l === named?.[2] || (polar ? l === "r" : /^[xyz]$/.test(l));
    const free = letters.filter((l) => !own(l));
    let closed: Map<string, string> | null = new Map();
    for (const l of new Set(free)) {
      const v = valueOf(l, at, new Set());
      if (v === null) {
        closed = null;
        break;
      }
      closed.set(l, v);
    }
    const usable = closed !== null && !(polar && letters.some((l) => /^[xyz]$/.test(l)));
    if (usable && items.length < FUNCTIONS_MAX && tried < TRIED_MAX && performance.now() - started < READ_MS && plainEquation(line) && !limitOf(line)) {
      tried++;
      try {
        // Each letter's value written out in numbers: what a value is built on is taken where that value was written.
        parsed = readGraph([...[...closed!].map(([l, v]) => `${l} = ${v}`), line].join("\n"));
      } catch {
        // Not something that can be drawn.
      }
    }
    // "z = …" is a surface, though it uses only x or only y (a plane, a trough): z over x and y.
    const g = parsed?.graph;
    if (parsed && g?.kind === "curve" && g.y === "z" && !g.swap) parsed = { ...parsed, graph: { kind: "surface", x: "x", y: "y", z: "z", f: g.x === "y" ? (_x, y) => g.f(y) : (x) => g.f(x) } };
    if (parsed) items.push({ text: line, parsed });
    else left.push(line);
  }
  const of = (p: Parsed): GraphBlock["kind"] => (p.graph.kind === "polar" ? "polar" : p.graph.kind === "surface" || p.graph.kind === "implicit3" ? "space" : "plane");
  // In space if any line is a surface; otherwise what the first function is decides. The others of that kind are drawn.
  const kind = items.some((i) => of(i.parsed) === "space") ? "space" : items[0] ? of(items[0].parsed) : "plane";
  let volumes = 0;
  const same = items.filter((i) => (of(i.parsed) === kind && (i.parsed.graph.kind !== "implicit3" || ++volumes <= IMPLICIT3_MAX)) || (left.push(i.text), false));
  if (same.length === 0) return null;
  return { title, range, ranged, kind, items: same, left: left.slice(0, 6).map((l) => l.slice(0, 80)) };
}
