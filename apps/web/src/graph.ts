import { compile, parse, type MathNode } from "mathjs";

/**
 * What an equation or expression of one to three variables is, as a graph (GR1, D86). Worked out on
 * this computer from what was typed: nothing is sent anywhere and no model is called.
 *
 * - y = f(x), x = f(y), or an expression in one variable: a curve.
 * - r = f(θ): a polar curve.
 * - An equation in two variables (x² + y² = 1): the curve where it holds.
 * - z = f(x, y), or an expression in two variables: a surface.
 * - An equation in three variables (x² + y² + z² = 4): the surface where it holds.
 * - A limit (lim x→2 of an expression in x): the curve near the point approached, with what its
 *   values approach from each side, worked out from values close to it (`Limit`).
 *
 * Other letters are values to give first, one per line ("a = 2"), so a family of curves can be tried.
 */

/**
 * One side of an approach: the number the values settle on; an infinity they grow to; "none" when
 * the function has no values on that side; or null when what they approach can't be read off them
 * (they swing, or close in too slowly to tell).
 */
export type Approach = number | "none" | null;

/** A limit to show on a curve: the point approached, and what the function's values approach there. */
export interface Limit {
  /** The point approached: a number, or an infinity. */
  at: number;
  /** One side only, when the limit was written one-sided (x → a⁺ is "+"). */
  side: "+" | "-" | null;
  /** From below (the left) and from above (the right); for a limit at an infinity, both are that one approach. */
  left: Approach;
  right: Approach;
}

export type Graph =
  | { kind: "curve"; x: string; y: string; f: (v: number) => number; swap: boolean; limit?: Limit }
  | { kind: "polar"; f: (theta: number) => number }
  | { kind: "implicit2"; x: string; y: string; f: (x: number, y: number) => number }
  | { kind: "surface"; x: string; y: string; z: string; f: (x: number, y: number) => number }
  | { kind: "implicit3"; x: string; y: string; z: string; f: (x: number, y: number, z: number) => number };

export interface Parsed {
  graph: Graph;
  /** In words, what is drawn: shown above the graph. A formula in it is between "$". */
  says: string;
  /** The equation or expression drawn, as TeX, to show it typeset. */
  tex: string;
  /** Values given for letters (a = 2). */
  scope: Record<string, number>;
  /** A limit: where its values were read from, said under what they showed (what is nearer, or further out, isn't seen). */
  basis?: string;
}

/** Names that are numbers, not variables. Others (phi, tau, i, E) are letters a formula uses as variables. */
const CONSTANTS = new Set(["e", "pi", "Infinity", "NaN", "true", "false"]);
const THETA = new Set(["theta", "θ", "t"]);
/** Functions a formula may call (with or without brackets): their names are never variables. */
const FUNCTIONS = ["sin", "cos", "tan", "sec", "csc", "cot", "asin", "acos", "atan", "sinh", "cosh", "tanh", "exp", "log", "sqrt", "abs", "nthRoot", "floor", "ceil", "round", "sign"];
const FN = FUNCTIONS.join("|");
/** Greek letters a lesson writes as \alpha …: each a single variable, never split into letters. */
const GREEK = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota", "kappa", "lambda", "mu", "nu", "xi", "rho", "sigma", "tau", "phi", "chi", "psi", "omega", "Gamma", "Delta", "Theta", "Lambda", "Sigma", "Phi", "Psi", "Omega"];
const WORDS = new Set([...FUNCTIONS, ...GREEK, "pi", "Infinity", "NaN"]);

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

type Fn = ((...v: number[]) => number) & { why: (...v: number[]) => string | null };

/** A function of named variables, evaluated with the given values; anything not a real number is NaN. `why` says what went wrong at a point. */
function fn(node: MathNode, names: string[], scope: Record<string, number>): Fn {
  const code = node.compile();
  const run = (v: number[]) => {
    const s: Record<string, number> = { ...scope };
    names.forEach((n, i) => (s[n] = v[i]!));
    return code.evaluate(s) as unknown;
  };
  const f = (...v: number[]) => {
    try {
      const r = run(v);
      return typeof r === "number" && Number.isFinite(r) ? r : NaN;
    } catch {
      return NaN;
    }
  };
  return Object.assign(f, {
    why: (...v: number[]) => {
      try {
        const r = run(v);
        return typeof r === "number" ? null : `it gives ${typeof r === "object" ? "something other than a real number" : String(r)}`;
      } catch (err) {
        return (err as Error).message;
      }
    },
  });
}

/** Throws with a plain reason when a formula gives no real number anywhere it would be drawn (a function that doesn't exist, say). */
/** A formula as mathjs writes it out, tidied: no thin spaces, variables as variables whatever their letter, subscripts kept. */
const texOf = (n: MathNode): string =>
  n
    .toTex({ parenthesis: "auto", implicit: "hide" })
    .replace(/~/g, " ")
    .replace(/\\mathrm\{([A-Za-z])\}/g, "$1")
    .replace(/\\_/g, "_")
    .replace(/\{\s+/g, "{")
    .replace(/\s+/g, " ")
    .trim();

/** A limit as it is written: "\\lim_{x \\to 2^+} …" (typeset) or "lim x->2 …", "lim_(x→0+) …", "limit as x approaches 2 of …" (typed). Null when the line isn't one. */
export function limitOf(line: string): { variable: string; to: string; side: "+" | "-" | null; body: string } | null {
  const s = line
    .replace(/(?<!\\)\$/g, "")
    .replace(/\\displaystyle|\\limits/g, " ")
    .trim()
    .replace(/^\\[([]\s*|\s*\\[)\]]$/g, "")
    // "L = lim …", "f(x) = lim …": what the limit is called isn't part of it.
    .replace(/^[A-Za-z]\w*(\s*\([^()]*\))?\s*=\s*(?=\\?lim)/i, "")
    .trim();
  const tex = /^\\lim\s*_\s*\{\s*(\\?[A-Za-z]+)\s*(?:\\to|\\rightarrow|→|->)\s*((?:[^{}]|\{[^{}]*\})*)\}\s*([\s\S]+)$/.exec(s);
  const typed = tex ? null : /^lim(?:it)?\s*(?:as\s+)?_?\s*[({]?\s*([A-Za-z]\w*)\s*(?:->|→|\\to\b|\b(?:approaches|goes\s+to|tends\s+to|to)\b)\s*(\([^()]*\)|[^\s(){},:]+)\s*[)}]?\s*[,:]?\s*(?:of\s+)?([\s\S]+)$/i.exec(s);
  const m = tex ?? typed;
  if (!m) return null;
  let to = m[2]!.trim().replace(/^\((.*)\)$/, "$1");
  // One side: 2^+, 2^{-}, 0+, 0-.
  const sided = /^(.*?)\s*(?:\^\s*\{?\s*([+-])\s*\}?|([+-]))$/.exec(to);
  let side: "+" | "-" | null = null;
  if (sided && sided[1]!.trim() !== "" && /[0-9A-Za-z)}]$/.test(sided[1]!.trim())) {
    side = (sided[2] ?? sided[3]) as "+" | "-";
    to = sided[1]!.trim();
  }
  // A limit written with its answer ("… = 4") is the limit: the answer is what the graph is for.
  const body = m[3]!.split(/(?<![=<>!])=(?!=)/)[0]!.trim();
  if (!body) return null;
  return { variable: m[1]!.replace(/^\\/, ""), to, side, body };
}

/**
 * Each point is this much closer than the one before (1/√e): so a function that swings isn't sampled at the same place
 * in each swing. Not a round number, whose powers repeat, and not the golden ratio, whose powers fall ever nearer to
 * whole numbers (sin(π/x) sampled that way reads as heading for zero).
 */
const CLOSER = 0.6065306597;

/** What a list of values shows: a number with how far off it may be, an infinity, "none" (no values), or null (can't be read off them). */
type Reading = { to: number; unsure: number } | number | "none" | null;

/**
 * What a list of values taken ever closer shows (the last is the closest). Cautious on purpose: a
 * number only when the values are closing in on it in a way that says where they end, an infinity
 * only when they grow steadily without slowing, and anything else is "can't be read off them".
 */
function reading(values: number[]): Reading {
  let end = values.length;
  while (end > 0 && !Number.isFinite(values[end - 1]!)) end--;
  const v = values.slice(0, end).filter((x) => Number.isFinite(x));
  const n = v.length;
  if (n === 0) return "none";
  const a = v[n - 1]!;
  const up = a > 0 ? Infinity : -Infinity;
  const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
  if (end < values.length) {
    // Closer in, the values stop being numbers (too large to hold, or not defined). Shooting up by a thousandfold a
    // step is growth without bound; a value that had stopped moving is that value; anything else can't be told.
    const [x, y, z] = [Math.abs(v[n - 3] ?? NaN), Math.abs(v[n - 2] ?? NaN), Math.abs(a)];
    if (x > 0 && z >= 1000 * y && y >= 1000 * x && Math.sign(a) === Math.sign(v[n - 2]!)) return up;
    if (n >= 6 && a !== 0 && spread(v.slice(-6)) <= 1e-9 * (1 + Math.abs(a))) return { to: a, unsure: 0 };
    return null;
  }
  if (n < 8) return null;
  // Next to the values the function takes on the way, a number this small is nothing: rounding in the arithmetic, not a value.
  const big = Math.max(...v.map(Math.abs));
  const number = (to: number, unsure: number): Reading => ({ to: Math.abs(to) <= 1e-9 * big ? 0 : to, unsure });
  const sizes = v.slice(-6).map(Math.abs);
  // The values themselves a fixed share of the one before, each time (a power of the distance, and nothing added): zero.
  const shares = sizes.slice(1).map((x, k) => x / sizes[k]!);
  if (shares.every((q) => q <= 0.9) && spread(shares) <= 1e-6) return { to: 0, unsure: 0 };
  // Not changing at all: that is the value.
  if (spread(v.slice(-6)) <= 1e-9 * (1 + Math.abs(a))) return number(a, spread(v.slice(-6)));
  // Closing in with each step a fixed share of the one before (how a power of the distance closes in): where it ends
  // can be worked out. Looked for at the closest values first, then a little further off: rounding in the arithmetic
  // grows as the point is neared (a difference of nearly equal numbers), so the closest values can be the worst.
  // A share that drifts, or is near one, is closing in too slowly to say where.
  for (let back = 0; back <= Math.min(14, n - 6); back++) {
    const at = n - 1 - back;
    const x = v[at]!;
    const d = [x - v[at - 1]!, v[at - 1]! - v[at - 2]!, v[at - 2]! - v[at - 3]!, v[at - 3]! - v[at - 4]!];
    if (!(d.every((y) => y > 0) || d.every((y) => y < 0))) continue;
    const r1 = d[0]! / d[1]!;
    const r2 = d[1]! / d[2]!;
    const r3 = d[2]! / d[3]!;
    const drifts = Math.max(Math.abs(r1 - r2), Math.abs(r2 - r3));
    if (r1 > 0.9 || drifts > 0.05 * (1 - r1) ** 2) continue;
    const ends = (y: number, step: number, share: number) => y + (step * share) / (1 - share);
    const to = ends(x, d[0]!, r1);
    // How far off: how much the answer moved in one step, and how much the drift in the share could move it.
    const unsure = Math.max(Math.abs(to - ends(v[at - 1]!, d[1]!, r2)), (Math.abs(d[0]!) * drifts) / (1 - r1) ** 2, back > 0 ? 1e-7 * (1 + Math.abs(to)) : 0);
    if (unsure > 5e-4 * (1 + Math.abs(to))) continue;
    // The values nearer than these must bear it out: no further from that end than these were, but for rounding.
    if (!v.slice(at + 1).every((y) => Math.abs(y - to) <= Math.abs(x - to) + 1e-5 * (1 + Math.abs(to)))) continue;
    return number(Math.abs(to) <= 3 * unsure + 1e-12 ? 0 : to, unsure);
  }
  // Swinging about a value, ever less: the value is within the last swings.
  const w = Math.min(8, Math.floor(n / 2));
  if (spread(v.slice(-w)) <= 0.5 * spread(v.slice(-2 * w, -w))) {
    const unsure = spread(v.slice(-6));
    const last = v.slice(-9).map((y, k, xs) => (k ? y - xs[k - 1]! : 0)).slice(1);
    const oneWay = last.every((y) => y > 0) || last.every((y) => y < 0);
    if (!oneWay && unsure <= 5e-4 * (1 + Math.abs(a))) return number(Math.abs(a) <= 3 * unsure + 1e-12 ? 0 : a, unsure);
  }
  // Growing without bound: every one of the last values larger than the one before, with one sign, not slowing down
  // at all (a value closing in on a number rises ever more slowly), and well past where it began.
  const sign = Math.sign(a);
  const rising = v.slice(-6).every((y) => Math.sign(y) === sign) && sizes.every((y, k) => k === 0 || y > sizes[k - 1]!);
  return rising && sizes[5]! - sizes[4]! >= 0.999 * (sizes[2]! - sizes[1]!) && sizes[5]! >= 3 * Math.abs(v[0]!) ? up : null;
}

/** A number read off values, to the places that can be trusted: four decimal places (four figures, below one), fewer when it may be further off than that. */
function trusted(to: number, unsure: number): number {
  const finest = Math.abs(to) >= 1 ? 1e-4 : Math.abs(to) * 1e-4;
  const unit = unsure > 0 ? 10 ** Math.ceil(Math.log10(3 * unsure)) : 0;
  const r = unit > finest ? Number((Math.round(to / unit) * unit).toPrecision(12)) : Math.abs(to) >= 1 ? Math.round(to * 1e4) / 1e4 : Number(to.toPrecision(4));
  return r === 0 ? 0 : r;
}

/** What a list of values taken ever closer settles on (the last is the closest): a number, an infinity, "none" when there are no values, or null when it can't be read off them. */
export function settles(values: number[]): Approach {
  const r = reading(values);
  return r !== null && typeof r === "object" ? trusted(r.to, r.unsure) : r;
}

/**
 * What f's values approach at a point, from each side: from values ever closer to it (or ever
 * further out, for an infinity), taken twice at different places; the two must agree, or it can't
 * be told. `reach` is how close the closest values were (how far out, for an infinity): a feature
 * of the function nearer than that isn't seen.
 */
export function approaches(f: (v: number) => number, at: number): { left: Approach; right: Approach; reach: number } {
  const close = (x: { to: number; unsure: number }, y: { to: number; unsure: number }) => Math.abs(x.to - y.to) <= 3 * (x.unsure + y.unsure) + 1e-9 * (1 + Math.abs(x.to));
  const agreed = (points: (shift: number) => number[]): Reading => {
    const one = reading(points(1).map(f));
    const two = reading(points(0.77).map(f));
    if (one === "none" || two === "none") return one === two ? "none" : null;
    if (one === null || two === null) return null;
    if (typeof one === "number" || typeof two === "number") return one === two ? one : null;
    return close(one, two) ? { to: one.to, unsure: Math.max(one.unsure, two.unsure, Math.abs(one.to - two.to)) } : null;
  };
  const shown = (r: Reading): Approach => (r !== null && typeof r === "object" ? trusted(r.to, r.unsure) : r);
  if (!Number.isFinite(at)) {
    const out = shown(agreed((shift) => Array.from({ length: 24 }, (_, k) => ((at > 0 ? 10 : -10) * shift) / CLOSER ** k)));
    return { left: out, right: out, reach: 10 / CLOSER ** 23 };
  }
  // From a tenth of the point's size away down to a hundred-thousandth (further off for a very large point, where nearer values can't be told apart).
  const far = 0.1 * Math.max(1, Math.abs(at));
  const near = Math.max(1e-5, Math.abs(at) * 1e-11);
  const count = Math.min(60, Math.ceil(Math.log(far / near) / Math.log(1 / CLOSER)) + 1);
  const side = (dir: 1 | -1) => agreed((shift) => Array.from({ length: count }, (_, k) => at + dir * far * shift * CLOSER ** k));
  let left = side(-1);
  let right = side(1);
  const numbers = (r: Reading): r is { to: number; unsure: number } => r !== null && typeof r === "object";
  // The two sides at the same value, as far as either can be trusted: one value.
  if (numbers(left) && numbers(right) && close(left, right)) left = right = { to: left.unsure <= right.unsure ? left.to : right.to, unsure: Math.max(left.unsure, right.unsure) };
  // The function's own value at the point, when it has one and the values close in on it: the limit is that value.
  // (Its value there, when that is nothing beside the values around it, is zero: rounding in the arithmetic.)
  const around = [f(at - far), f(at + far)].filter((x) => Number.isFinite(x)).map(Math.abs);
  const there = f(at);
  const here = Number.isFinite(there) && Math.abs(there) <= 1e-9 * Math.max(0, ...around) ? 0 : there;
  // (Only when they are the same to a part in a million: a value set apart from the rest by a little is not the limit.)
  const snap = (r: Reading): Reading => (numbers(r) && Number.isFinite(here) && Math.abs(r.to - here) <= Math.min(3 * r.unsure + 1e-9 * (1 + Math.abs(here)), 1e-6 * (1 + Math.abs(here))) ? { to: here, unsure: 0 } : r);
  left = snap(left);
  right = snap(right);
  return { left: shown(left), right: shown(right), reach: far * CLOSER ** (count - 1) };
}

/** A number in a sentence: an infinity by its sign, a real minus sign, at most four decimal places. */
const said = (n: number): string => (n === Infinity ? "+∞" : n === -Infinity ? "−∞" : String(Math.abs(n) >= 1 || n === 0 ? Math.round(n * 1e4) / 1e4 : Number(n.toPrecision(4))).replace(/-/g, "−"));

function drawable(f: Fn, points: number[][]) {
  if (points.some((p) => Number.isFinite(f(...p)))) return;
  const why = points.map((p) => f.why(...p)).find(Boolean);
  throw new Error(`It can't be worked out as a number anywhere it would be drawn${why ? ` (${why})` : ""}. Check the names of functions: ln is log, and powers are written x^2.`);
}
const span = (n: number, lo = -10, hi = 10) => Array.from({ length: n }, (_, i) => lo + ((hi - lo) * (i + 0.5)) / n);
const grid2 = span(15).flatMap((a) => span(15).map((b) => [a, b]));
const grid3 = span(7, -6, 6).flatMap((a) => span(7, -6, 6).flatMap((b) => span(7, -6, 6).map((c) => [a, b, c])));

/** The variables in the order they go on the axes: x, y, z first, then the others by name. */
function axes(names: string[]): string[] {
  const rank = (n: string) => (n === "x" ? 0 : n === "y" ? 1 : n === "z" ? 2 : 3);
  return [...names].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** The text of a braced group (or a single token) at i, and where it ends. */
function readGroup(s: string, i: number): { text: string; end: number } {
  while (s[i] === " ") i++;
  if (s[i] === "{") {
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      if (s[j] === "{") depth++;
      else if (s[j] === "}" && --depth === 0) return { text: s.slice(i + 1, j), end: j + 1 };
    }
    return { text: s.slice(i + 1), end: s.length };
  }
  if (s[i] === "\\") {
    const m = /^\\[A-Za-z]+/.exec(s.slice(i));
    if (m) return { text: m[0], end: i + m[0].length };
  }
  return { text: s[i] ?? "", end: Math.min(i + 1, s.length) };
}

/** Fractions, roots, powers and subscripts, with groups read by their nesting (a fraction may hold a power or a root). */
function expand(s: string): string {
  let out = "";
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i);
    const cmd = /^\\(d|t)?frac/.exec(rest);
    if (cmd) {
      const a = readGroup(s, i + cmd[0].length);
      const b = readGroup(s, a.end);
      out += `((${expand(a.text)})/(${expand(b.text)}))`;
      i = b.end;
      continue;
    }
    if (rest.startsWith("\\sqrt")) {
      let j = i + 5;
      let n: string | null = null;
      if (s[j] === "[") {
        const close = s.indexOf("]", j);
        n = s.slice(j + 1, close < 0 ? s.length : close);
        j = close < 0 ? s.length : close + 1;
      }
      const a = readGroup(s, j);
      out += n ? ` nthRoot(${expand(a.text)}, ${expand(n)})` : ` sqrt(${expand(a.text)})`;
      i = a.end;
      continue;
    }
    // \log_{b} x is log(x, b).
    const logBase = /^\\log\s*_/.exec(rest);
    if (logBase) {
      const base = readGroup(s, i + logBase[0].length);
      let j = base.end;
      while (s[j] === " ") j++;
      let arg: string;
      if (s[j] === "(" || s.startsWith("\\left(", j)) {
        const open = s.indexOf("(", j);
        let depth = 0;
        let k = open;
        for (; k < s.length; k++) {
          if (s[k] === "(") depth++;
          else if (s[k] === ")" && --depth === 0) break;
        }
        arg = s.slice(open + 1, k).replace(/\\right$/, "");
        j = k + 1;
      } else {
        const g = readGroup(s, j);
        const word = /^[0-9.]*[A-Za-z]?/.exec(s.slice(j))![0];
        arg = g.text.startsWith("\\") || s[j] === "{" ? g.text : word || g.text;
        j = g.text.startsWith("\\") || s[j] === "{" ? g.end : j + Math.max(word.length, 1);
      }
      out += ` log(${expand(arg)}, ${expand(base.text)}) `;
      i = j;
      continue;
    }
    if (s[i] === "^") {
      const a = readGroup(s, i + 1);
      out += `^(${expand(a.text)})`;
      i = a.end;
      continue;
    }
    // A subscript is part of the name: v_{0} is the variable v_0.
    if (s[i] === "_") {
      const a = readGroup(s, i + 1);
      out += `_${a.text.replace(/[^A-Za-z0-9]/g, "")}`;
      i = a.end;
      continue;
    }
    out += s[i];
    i++;
  }
  return out;
}

/** Typeset math (TeX) as mathjs reads it: enough for the formulas a lesson writes. */
export function fromTex(tex: string): string {
  let s = tex.trim().replace(/(?<!\\)\$/g, "");
  s = s
    .replace(/\\left|\\right/g, "")
    .replace(/\\(lvert|rvert|vert|mid)\b/g, "|")
    .replace(/\\(quad|qquad)\b/g, " ")
    .replace(/\\[,;:! ]/g, " ")
    .replace(/\\(text|mathrm|operatorname)\s*\{([^{}]*)\}/g, "$2");
  s = expand(s)
    .replace(/\\cdot|\\times/g, "*")
    .replace(/\\div/g, "/")
    .replace(/\\(arcsin|arccos|arctan|ln|sin|cos|tan|sec|csc|cot|sinh|cosh|tanh|exp|log)\b/g, (_m, f: string) => ` ${f === "ln" ? "log" : f.startsWith("arc") ? `a${f.slice(3)}` : f} `)
    .replace(/\\([A-Za-z]+)/g, "$1")
    .replace(/\{/g, "(")
    .replace(/\}/g, ")")
    .replace(/\\/g, "");
  // In typeset math a run of letters is a product (mx is m times x), unless it is a function or a Greek letter.
  s = s.replace(/[A-Za-z][A-Za-z0-9_]*/g, (w) => (w.length > 1 && /^[A-Za-z]+$/.test(w) && !WORDS.has(w) ? w.split("").join("*") : w));
  return s.replace(/\s+/g, " ").trim();
}

/** A function written without brackets before a root or an absolute value ("sin sqrt(x)", "ln abs(x)", as typeset math reads) takes the whole of it: sin(sqrt(x)). */
function rootArguments(line: string): string {
  const before = new RegExp(`\\b(${FN})\\s+(?=(sqrt|nthRoot|abs)\\()`, "g");
  let out = line;
  for (let m = before.exec(out); m; m = before.exec(out)) {
    const open = out.indexOf("(", m.index + m[0].length);
    let depth = 0;
    let k = open;
    for (; k < out.length; k++) {
      if (out[k] === "(") depth++;
      else if (out[k] === ")" && --depth === 0) break;
    }
    if (k >= out.length) break;
    out = `${out.slice(0, m.index)}${m[1]}(${out.slice(m.index + m[0].length, k + 1)})${out.slice(k + 1)}`;
    before.lastIndex = m.index + m[1]!.length + 1;
  }
  return out;
}

/** What is written by hand, as mathjs reads it: ln, sin^2 x, sin x, f(x) = …, and a letter before brackets as a product. */
function normalize(line: string): string {
  return (
    // Bars are an absolute value: |x|, 2|x - 1|. (Not the "or" between two comparisons.)
    rootArguments(line.replace(/\bln\b/g, "log").replace(/\|([^|<>=]+)\|/g, " abs($1)"))
      .replace(/\bln\b/g, "log")
      // sin^2 x and sin^(2)(x) are (sin x)^2.
      .replace(new RegExp(`\\b(${FN})\\s*\\^\\s*(\\([^()]*\\)|[0-9.]+)\\s*(\\([^()]*\\)|[0-9.]*[A-Za-z_]\\w*|[0-9.]+)`, "g"), (_m, f: string, p: string, a: string) => `${f}(${a.replace(/^\((.*)\)$/, "$1")})^${p}`)
      // A function written without brackets (sin x, log 2x) takes the next letter or number.
      .replace(new RegExp(`\\b(${FN})\\s+([0-9.]*[A-Za-z_]\\w*|[0-9.]+)`, "g"), "$1($2)")
      // f(x) = … is y = …; r(θ) = … is r = …; x(t) = … is x = ….
      .replace(/^([A-Za-z])\s*\(\s*([A-Za-z]\w*)\s*\)\s*=/, (_m, f: string) => (/[fghFGH]/.test(f) ? "y =" : `${f} =`))
      // A single letter before brackets is a product, as written by hand: x(x + 1).
      .replace(/(^|[^A-Za-z0-9_.])([A-Za-z])\s*\(/g, "$1$2*(")
  );
}

/** What is typed, with its equation (the last part) replaced: the values given before it stay, one a line, however they were separated. */
export function withEquation(input: string, equation: string): string {
  const parts = input
    .split(/\n|(?<!\\);/)
    .map((l) => l.trim())
    .filter(Boolean);
  return [...parts.slice(0, -1), equation].join("\n");
}

/** Read what was typed (one or more lines; values first) as a graph. Throws with a plain reason when it can't be drawn. */
export function readGraph(input: string): Parsed {
  // Lines, or parts split by ";" (but not TeX's "\;" space).
  const typed = input
    .split(/\n|(?<!\\);/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (typed.length === 0) throw new Error("Type an equation or an expression, such as y = x^2 or x^2 + y^2 = 1.");
  const lines = typed.map((l) => normalize(/\\[A-Za-z]|\\\(|\$/.test(l) ? fromTex(l) : l));
  const scope: Record<string, number> = {};
  // Values for letters, given before the equation: a = 2.
  lines.slice(0, -1).forEach((line, i) => {
    const m = /^([A-Za-z]\w*)\s*=\s*(.+)$/.exec(line);
    if (!m) throw new Error(`"${typed[i]}" isn't a value: give one as a = 2, on a line before the equation.`);
    let value: unknown;
    try {
      value = compile(m[2]!).evaluate({ ...scope }) as unknown;
    } catch {
      value = null;
    }
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`"${typed[i]}" isn't a number. Values (a = 2) go first, and the equation goes on the last line.`);
    scope[m[1]!] = value;
  });
  // A limit: the curve of what is inside it, near the point approached, with what its values approach there.
  const lim = limitOf(typed.at(-1)!);
  // Written as a limit, but not in a way that is read: say so, instead of drawing its letters as something else.
  if (!lim && (/\\lim(?![A-Za-z])/.test(typed.at(-1)!) || /^lim(it)?\s*_?\s*[({]?\s*[A-Za-z]\w*\s*(->|→)/i.test(typed.at(-1)!)))
    throw new Error("That limit can't be read. Write what is approached and then the expression: lim x->2 (x^2 - 4)/(x - 2), or lim x->0+ 1/x, or lim x->inf 1/x.");
  if (lim) {
    const isTex = (t: string) => /\\[A-Za-z]|\\\(|\$/.test(t);
    const read = (t: string) => normalize(isTex(t) ? fromTex(t) : t);
    const v = lim.variable;
    let body: MathNode;
    try {
      body = parse(read(lim.body));
    } catch (err) {
      throw new Error(`What is inside the limit can't be read as math: ${(err as Error).message}`);
    }
    const others = variables(body, scope).filter((n) => n !== v);
    if (others.length) throw new Error(`The limit is in ${v}, and what is inside it also has ${others.join(", ")}. A letter needs a value first, on a line of its own (a = 1); a function named by a letter, such as f, has to be written out.`);
    const far = /^([+-]?)\s*(\\infty|infinity|inf|∞|oo)$/i.exec(lim.to);
    let at: number;
    if (far) at = far[1] === "-" ? -Infinity : Infinity;
    else {
      let value: unknown;
      try {
        value = compile(read(lim.to)).evaluate({ ...scope }) as unknown;
      } catch {
        value = null;
      }
      if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`"${lim.to}" isn't a number: a limit is taken as ${v} approaches a number, or infinity.`);
      at = value;
    }
    const f = fn(body, [v], scope);
    const near = Number.isFinite(at) ? [0.3, 0.1, 0.01, -0.01, -0.1, -0.3].map((h) => [at + h * Math.max(1, Math.abs(at))]) : [10, 100, 1000].map((x) => [at > 0 ? x : -x]);
    drawable(f, near);
    const { left, right, reach } = approaches(f, at);
    const basis = Number.isFinite(at)
      ? `Read from values of the function as close as ${said(Number(reach.toPrecision(1)))} to ${v} = ${said(at)}, not proved: anything it does closer than that isn't seen.`
      : `Read from values of the function out to ${v} = ${at < 0 ? "−" : ""}1,000,000, not proved: anything it does beyond that isn't seen.`;
    const limit: Limit = { at, side: Number.isFinite(at) ? lim.side : null, left, right };
    const where = `${v} → ${said(at)}`;
    // What is on the upright axis: "y", unless the limit's own letter is y.
    const out = v === "y" ? "the value" : "y";
    const definite = (a: Approach): a is number => typeof a === "number";
    const one = (a: number) => (Number.isFinite(a) ? `approaches ${said(a)}` : `grows without bound (→ ${said(a)})`);
    const unread = "the values don't settle on a number that can be read off them";
    let says: string;
    if (!Number.isFinite(at)) says = definite(left) ? `As ${where}, ${out} ${one(left)}.` : `As ${where}, ${unread}.`;
    else if (limit.side) {
      const a = limit.side === "+" ? right : left;
      const from = limit.side === "+" ? "from the right" : "from the left";
      says = definite(a) ? `As ${where} ${from}, ${out} ${one(a)}.` : a === "none" ? `As ${where} ${from}: no values were found on that side.` : `As ${where} ${from}, ${unread}.`;
    } else if (definite(left) && left === right) says = `As ${where}, ${out} ${one(left)}${Number.isFinite(left) && !Number.isFinite(f(at)) ? ` (the function has no value at ${v} = ${said(at)} itself)` : ""}.`;
    else if (definite(left) && definite(right)) says = `As ${where}, ${out} ${one(left)} from the left and ${one(right)} from the right: the two sides differ, so there is no limit.`;
    else if (left === "none" || right === "none") {
      const a = left === "none" ? right : left;
      const has = left === "none" ? "right" : "left";
      says = definite(a) ? `As ${where}, ${out} ${one(a)} (no values were found to the ${has === "right" ? "left" : "right"} of ${v} = ${said(at)}).` : `As ${where}, ${unread} (no values were found to the ${has === "right" ? "left" : "right"} of ${v} = ${said(at)}).`;
    } else if (left === null && right === null) says = `As ${where}, ${unread}.`;
    else {
      const a = definite(left) ? left : (right as number);
      says = `As ${where}, ${out} ${one(a)} from the ${definite(left) ? "left" : "right"}; from the ${definite(left) ? "right" : "left"}, ${unread}.`;
    }
    let inside = "";
    try {
      inside = isTex(lim.body) ? lim.body : texOf(body);
    } catch {
      inside = "";
    }
    const target = far ? `${at < 0 ? "-" : ""}\\infty` : isTex(lim.to) ? lim.to : said(at).replace("−", "-");
    const tex = inside ? `\\lim_{${v.length > 1 ? `\\${v}` : v} \\to ${target}${limit.side ? `^{${limit.side}}` : ""}} ${inside}` : "";
    return { graph: { kind: "curve", x: v, y: v === "y" ? "value" : "y", f, swap: false, limit }, says, tex, scope, basis };
  }
  const last = lines.at(-1)!;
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
  const all = axes([...new Set([...(lhs ? variables(lhs, scope) : []), ...rv])]);
  const written = typed.at(-1)!.replace(/\s+/g, " ");
  // As TeX, to show typeset: what was written when it was written as TeX; otherwise what was read, written out.
  let tex: string;
  if (/\\[A-Za-z]|\\\(|\$/.test(written)) tex = written.replace(/(?<!\\)\$/g, "").replace(/^\\\(|\\\)$/g, "").trim();
  else {
    try {
      tex = lhs ? `${texOf(lhs)} = ${texOf(rhs)}` : texOf(rhs);
    } catch {
      tex = "";
    }
  }
  // In a sentence: typeset where it can be, as written otherwise.
  const shown = tex ? `$${tex}$` : written;

  // Solved for one variable: y = f(x), x = f(y), z = f(x, y), r = f(θ).
  if (lhsName && !CONSTANTS.has(lhsName) && !(lhsName in scope) && !rv.includes(lhsName)) {
    if (lhsName === "r" && rv.every((v) => THETA.has(v)) && rv.length <= 1) {
      const t = rv[0] ?? "theta";
      const f = fn(rhs, [t], scope);
      drawable(f, span(24, 0, 2 * Math.PI).map((v) => [v]));
      return { graph: { kind: "polar", f }, says: `A polar curve: r as θ goes round.`, tex, scope };
    }
    if (rv.length <= 1) {
      const v = rv[0] ?? (lhsName === "x" ? "y" : "x");
      const f = fn(rhs, [v], scope);
      drawable(f, span(41).map((t) => [t]));
      return { graph: { kind: "curve", x: v, y: lhsName, f, swap: lhsName === "x" && v === "y" }, says: `${lhsName} as a function of ${v}.`, tex, scope };
    }
    if (rv.length === 2) {
      const [a, b] = axes(rv) as [string, string];
      const f = fn(rhs, [a, b], scope);
      drawable(f, grid2);
      return { graph: { kind: "surface", x: a, y: b, z: lhsName, f }, says: `A surface: ${lhsName} over ${a} and ${b}.`, tex, scope };
    }
    throw new Error(`${lhsName} depends on ${rv.length} variables (${rv.join(", ")}): a graph can show up to two. Give values for the others first (${axes(rv)[2]} = 1).`);
  }
  // An equation that isn't solved for one variable: where it holds.
  if (lhs) {
    const diff = parse(`(${sides[0]}) - (${sides[1]})`);
    if (all.length <= 2) {
      const [a, b] = (all.length === 2 ? all : all[0] === "y" ? ["x", "y"] : [all[0] ?? "x", "y"]) as [string, string];
      const f = fn(diff, [a, b], scope);
      drawable(f, grid2);
      return { graph: { kind: "implicit2", x: a, y: b, f }, says: `The curve where ${shown} holds.`, tex, scope };
    }
    if (all.length === 3) {
      const [a, b, c] = all as [string, string, string];
      const f = fn(diff, [a, b, c], scope);
      drawable(f, grid3);
      return { graph: { kind: "implicit3", x: a, y: b, z: c, f }, says: `The surface where ${shown} holds (${all.join(", ")}).`, tex, scope };
    }
    throw new Error(`It has ${all.length} variables (${all.join(", ")}): a graph can show up to three. Give values for the others first, one a line (${all[3]} = 1).`);
  }
  // An expression: a curve in one variable, a surface in two.
  if (rv.length <= 1) {
    const v = rv[0] ?? "x";
    const f = fn(rhs, [v], scope);
    drawable(f, span(41).map((t) => [t]));
    return { graph: { kind: "curve", x: v, y: "y", f, swap: false }, says: `y = ${shown} as a function of ${v}.`, tex, scope };
  }
  if (rv.length === 2) {
    const [a, b] = axes(rv) as [string, string];
    const f = fn(rhs, [a, b], scope);
    drawable(f, grid2);
    return { graph: { kind: "surface", x: a, y: b, z: "z", f }, says: `A surface: z = ${shown} over ${a} and ${b}.`, tex, scope };
  }
  throw new Error(`An expression in three variables (${rv.join(", ")}) is a value in space: write it as an equation, such as ${written} = 1, to see the surface where it holds.`);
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
  const z = b.map((y) =>
    a.map((x) => {
      const v = f(x, y);
      return Number.isFinite(v) ? v : null;
    }),
  );
  return { a, b, z };
}

/** The range for a 3D view: the one chosen, kept within ±6 so it stays quick to draw (or the one chosen if it lies outside that). */
export function range3(range: Range): Range {
  const r = { min: Math.max(range.min, -6), max: Math.min(range.max, 6) };
  return r.max - r.min > 1e-9 ? r : range;
}

/**
 * Values of F(x, y, z) over a box, for the surface where F = 0: sampled coarsely over the range first,
 * then again, finer, over the box where F changes sign (with a margin), so a small surface fills the view.
 */
export function sampleVolume(f: (x: number, y: number, z: number) => number, range: Range): { x: number[]; y: number[]; z: number[]; v: number[]; box: [Range, Range, Range] } {
  const at = (box: [Range, Range, Range], n: number) => {
    const axis = (r: Range) => Array.from({ length: n + 1 }, (_, i) => r.min + ((r.max - r.min) * i) / n);
    const [ax, ay, az] = box.map(axis) as [number[], number[], number[]];
    const out = { x: [] as number[], y: [] as number[], z: [] as number[], v: [] as number[] };
    for (const x of ax)
      for (const y of ay)
        for (const z of az) {
          const v = f(x, y, z);
          out.x.push(x);
          out.y.push(y);
          out.z.push(z);
          // Where F isn't defined it is treated as far from zero: no surface is drawn there.
          out.v.push(Number.isFinite(v) ? v : 1e6);
        }
    return { ...out, axes: [ax, ay, az] as const };
  };
  const whole: [Range, Range, Range] = [range, range, range];
  const n = 24;
  const coarse = at(whole, n);
  const idx = (i: number, j: number, k: number) => (i * (n + 1) + j) * (n + 1) + k;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= n; j++)
      for (let k = 0; k <= n; k++) {
        const v = coarse.v[idx(i, j, k)]!;
        const crosses = [[i + 1, j, k], [i, j + 1, k], [i, j, k + 1]].some(([a, b, c]) => a! <= n && b! <= n && c! <= n && Math.sign(coarse.v[idx(a!, b!, c!)]!) !== Math.sign(v));
        if (!crosses) continue;
        [i, j, k].forEach((p, d) => {
          lo[d] = Math.min(lo[d]!, coarse.axes[d]![p]!);
          hi[d] = Math.max(hi[d]!, coarse.axes[d]![Math.min(p + 1, n)]!);
        });
      }
  // No crossing found: what was sampled is shown as it is.
  if (!Number.isFinite(lo[0])) return { x: coarse.x, y: coarse.y, z: coarse.z, v: coarse.v, box: whole };
  const box = [0, 1, 2].map((d) => {
    const pad = Math.max((hi[d]! - lo[d]!) * 0.15, (range.max - range.min) / n);
    return { min: Math.max(range.min, lo[d]! - pad), max: Math.min(range.max, hi[d]! + pad) };
  }) as [Range, Range, Range];
  const fine = at(box, 40);
  return { x: fine.x, y: fine.y, z: fine.z, v: fine.v, box };
}
