import { compile, parse, type MathNode } from "mathjs";

/**
 * What an equation or expression of one to three variables is, as a graph (GR1, D86). Worked out on
 * this computer from what was typed: nothing is sent anywhere and no model is called.
 *
 * - y = f(x), x = f(y), or an expression in one variable: a curve.
 * - r = f(θ): a polar curve.
 * - An equation in x and y (x² + y² = 1): the curve where it holds.
 * - z = f(x, y), or an expression in two variables: a surface.
 * - An equation in x, y and z (x² + y² + z² = 4): the surface where it holds.
 *
 * Other letters are values to give first, one per line ("a = 2"), so a family of curves can be tried.
 */

export type Graph =
  | { kind: "curve"; x: string; y: string; f: (v: number) => number; swap: boolean }
  | { kind: "polar"; f: (theta: number) => number }
  | { kind: "implicit2"; x: string; y: string; f: (x: number, y: number) => number }
  | { kind: "surface"; x: string; y: string; z: string; f: (x: number, y: number) => number }
  | { kind: "implicit3"; f: (x: number, y: number, z: number) => number };

export interface Parsed {
  graph: Graph;
  /** In words, what is drawn: shown above the graph. */
  says: string;
  /** Values given for letters (a = 2). */
  scope: Record<string, number>;
}

const CONSTANTS = new Set(["e", "pi", "i", "E", "PI", "phi", "tau", "Infinity", "NaN", "true", "false"]);
const THETA = new Set(["theta", "θ", "t"]);

/** The letters in an expression that are variables: not functions, not constants, not values given. */
function variables(node: MathNode, scope: Record<string, number>): string[] {
  const found = new Set<string>();
  node.traverse((n, _path, parent) => {
    if (n.type !== "SymbolNode") return;
    const name = (n as unknown as { name: string }).name;
    // The name of a function being called (sin in sin(x)) isn't a variable.
    if (parent && parent.type === "FunctionNode" && (parent as unknown as { fn: MathNode }).fn === n) return;
    if (CONSTANTS.has(name) || name in scope) return;
    found.add(name);
  });
  return [...found].sort();
}

/** A function of named variables, evaluated with the given values; anything not a real number is NaN. */
function fn(node: MathNode, names: string[], scope: Record<string, number>): (...v: number[]) => number {
  const code = node.compile();
  return (...v: number[]) => {
    const s: Record<string, number> = { ...scope };
    names.forEach((n, i) => (s[n] = v[i]!));
    try {
      const r = code.evaluate(s) as unknown;
      return typeof r === "number" && Number.isFinite(r) ? r : NaN;
    } catch {
      return NaN;
    }
  };
}

/** Typeset math (TeX) as mathjs reads it: enough for the formulas a lesson writes. */
export function fromTex(tex: string): string {
  let s = tex.trim().replace(/^\${1,2}|\${1,2}$/g, "");
  const group = (re: RegExp, to: (...a: string[]) => string) => {
    let prev;
    do {
      prev = s;
      s = s.replace(re, to as never);
    } while (s !== prev);
  };
  s = s.replace(/\\left|\\right/g, "").replace(/\\[,;:! ]/g, " ");
  group(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, (_m, a, b) => `((${a})/(${b}))`);
  group(/\\sqrt\[([^\]]*)\]\{([^{}]*)\}/g, (_m, n, a) => `nthRoot(${a}, ${n})`);
  group(/\\sqrt\{([^{}]*)\}/g, (_m, a) => `sqrt(${a})`);
  s = s
    .replace(/\\cdot|\\times/g, "*")
    .replace(/\\div/g, "/")
    .replace(/\\(sin|cos|tan|sec|csc|cot|arcsin|arccos|arctan|sinh|cosh|tanh|exp|log|ln)\b/g, (_m, f: string) => ` ${f === "ln" ? "log" : f === "arcsin" ? "asin" : f === "arccos" ? "acos" : f === "arctan" ? "atan" : f} `)
    .replace(/\\pi/g, "pi")
    .replace(/\\theta/g, "theta")
    .replace(/\\(alpha|beta|gamma|lambda|mu|omega|phi)/g, "$1")
    .replace(/\{/g, "(")
    .replace(/\}/g, ")")
    .replace(/\\/g, "");
  // A function written without brackets (\sin x, \ln 2x) takes the next letter or number as its argument.
  s = s.replace(/\b(sin|cos|tan|sec|csc|cot|asin|acos|atan|sinh|cosh|tanh|exp|log)\s+(\d*\.?\d*[A-Za-z]*\w*)/g, (m, f: string, arg: string) => (arg ? `${f}(${arg})` : m));
  return s.replace(/\s+/g, " ").trim();
}

/** Read what was typed (one or more lines; values first) as a graph. Throws with a plain reason when it can't be drawn. */
export function readGraph(input: string): Parsed {
  const lines = input
    .split(/\n|;/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (/\\[a-z]|\\\(|\$/.test(l) ? fromTex(l) : l));
  if (lines.length === 0) throw new Error("Type an equation or an expression, such as y = x^2 or x^2 + y^2 = 1.");
  const scope: Record<string, number> = {};
  // Values for letters, given before the equation: a = 2.
  for (const line of lines.slice(0, -1)) {
    const m = /^([A-Za-z]\w*)\s*=\s*(.+)$/.exec(line);
    if (!m) throw new Error(`"${line}" isn't a value: give one as a = 2, on a line before the equation.`);
    const value = compile(m[2]!).evaluate({ ...scope }) as unknown;
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`"${line}" isn't a number.`);
    scope[m[1]!] = value;
  }
  // f(x) = … is y = …; after that a single letter before brackets is a product, as written by hand: x(x + 1).
  const last = lines
    .at(-1)!
    .replace(/^[a-z]\s*\(\s*([a-z])\s*\)\s*=/i, "y =")
    .replace(/(^|[^A-Za-z0-9_.])([A-Za-z])\s*\(/g, "$1$2*(");
  const sides = last.split("=");
  if (sides.length > 2) throw new Error("Write one equation (a single =).");
  let lhs: MathNode | null = null;
  let rhs: MathNode;
  try {
    if (sides.length === 2) {
      lhs = parse(sides[0]!);
      rhs = parse(sides[1]!);
    } else rhs = parse(sides[0]!);
  } catch (err) {
    throw new Error(`That can't be read as math: ${(err as Error).message}`);
  }
  const lhsName = lhs && lhs.type === "SymbolNode" ? (lhs as unknown as { name: string }).name : null;
  const rv = variables(rhs, scope);
  const all = [...new Set([...(lhs ? variables(lhs, scope) : []), ...rv])].sort();
  const extra = (allowed: string[]) => all.filter((v) => !allowed.includes(v));

  // Solved for one variable: y = f(x), x = f(y), z = f(x, y), r = f(θ).
  if (lhsName && !rv.includes(lhsName)) {
    if (lhsName === "r" && rv.every((v) => THETA.has(v)) && rv.length <= 1) {
      const t = rv[0] ?? "theta";
      return { graph: { kind: "polar", f: fn(rhs, [t], scope) }, says: `A polar curve: r as θ goes round.`, scope };
    }
    if (rv.length <= 1) {
      const v = rv[0] ?? (lhsName === "x" ? "y" : "x");
      return { graph: { kind: "curve", x: v, y: lhsName, f: fn(rhs, [v], scope), swap: lhsName === "x" && v === "y" }, says: `${lhsName} as a function of ${v}.`, scope };
    }
    if (rv.length === 2) {
      const [a, b] = rv as [string, string];
      return { graph: { kind: "surface", x: a, y: b, z: lhsName, f: fn(rhs, [a, b], scope) }, says: `A surface: ${lhsName} over ${a} and ${b}.`, scope };
    }
    throw new Error(`${lhsName} depends on ${rv.length} variables (${rv.join(", ")}): a graph can show up to two. Give values for the others first (${rv[2]} = 1).`);
  }
  // An equation that isn't solved for one variable: where it holds.
  if (lhs) {
    const diff = parse(`(${sides[0]}) - (${sides[1]})`);
    if (all.length <= 2) {
      const [a = "x", b = "y"] = all.length === 2 ? all : all[0] === "y" ? ["x", "y"] : [all[0] ?? "x", "y"];
      return { graph: { kind: "implicit2", x: a, y: b, f: fn(diff, [a, b], scope) }, says: `The curve where ${last.replace(/\s+/g, " ")} holds.`, scope };
    }
    if (all.length === 3) {
      return { graph: { kind: "implicit3", f: fn(diff, all, scope) }, says: `The surface where ${last.replace(/\s+/g, " ")} holds (${all.join(", ")}).`, scope };
    }
    throw new Error(`It has ${all.length} variables (${all.join(", ")}): a graph can show up to three. Give values for the others first, one a line (${extra(all.slice(0, 3))[0]} = 1).`);
  }
  // An expression: a curve in one variable, a surface in two.
  if (rv.length <= 1) {
    const v = rv[0] ?? "x";
    return { graph: { kind: "curve", x: v, y: "y", f: fn(rhs, [v], scope), swap: false }, says: `y = ${last} as a function of ${v}.`, scope };
  }
  if (rv.length === 2) {
    const [a, b] = rv as [string, string];
    return { graph: { kind: "surface", x: a, y: b, z: "z", f: fn(rhs, [a, b], scope) }, says: `A surface: z = ${last} over ${a} and ${b}.`, scope };
  }
  throw new Error(`An expression in three variables (${rv.join(", ")}) is a value in space: write it as an equation, such as ${last} = 1, to see the surface where it holds.`);
}

export interface Range {
  min: number;
  max: number;
}

/** Points of a curve, with a break where it jumps (an asymptote) or isn't defined. */
export function sampleCurve(f: (v: number) => number, range: Range, n = 800): { t: number[]; v: (number | null)[]; low: number; high: number } {
  const t: number[] = [];
  const v: (number | null)[] = [];
  const finite: number[] = [];
  for (let i = 0; i <= n; i++) {
    const x = range.min + ((range.max - range.min) * i) / n;
    const y = f(x);
    t.push(x);
    v.push(Number.isFinite(y) ? y : null);
    if (Number.isFinite(y)) finite.push(y);
  }
  // The view: most of the values, not the far ends an asymptote reaches.
  finite.sort((a, b) => a - b);
  let low = finite[Math.floor(finite.length * 0.03)] ?? -1;
  let high = finite[Math.ceil(finite.length * 0.97) - 1] ?? 1;
  if (high - low < 1e-9) {
    low -= 1;
    high += 1;
  }
  const pad = (high - low) * 0.15;
  low -= pad;
  high += pad;
  // A step across the whole view between two neighbours is a jump: not drawn as a line.
  for (let i = 1; i < v.length; i++) {
    const a = v[i - 1];
    const b = v[i];
    if (a != null && b != null && Math.abs(b - a) > (high - low) * 0.9 && Math.sign(a) !== Math.sign(b)) v[i] = null;
  }
  return { t, v, low, high };
}

/** Values of f over a grid: for a surface, or the curve where an equation in two variables holds. */
export function sampleGrid(f: (a: number, b: number) => number, ra: Range, rb: Range, n: number): { a: number[]; b: number[]; z: (number | null)[][] } {
  const a = Array.from({ length: n + 1 }, (_, i) => ra.min + ((ra.max - ra.min) * i) / n);
  const b = Array.from({ length: n + 1 }, (_, i) => rb.min + ((rb.max - rb.min) * i) / n);
  const z = b.map((y) => a.map((x) => {
    const v = f(x, y);
    return Number.isFinite(v) ? v : null;
  }));
  return { a, b, z };
}
