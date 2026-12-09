/**
 * The visual math editor (MathLive) produces LaTeX; the gateway's checker reads learner-style text
 * (3/4, 2x cos(x^2), sqrt(2), [[1,2],[3,4]]) with SymPy. This turns one into the other, so the
 * checker and its contract stay exactly as they are. The learner sees the result ("Checked as …").
 */

/** Function names MathLive writes as \operatorname{…} that the checker knows. */
const FUNCTIONS = new Set(["arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "sec", "csc", "cot", "log", "ln", "exp"]);

/** The text from `start` (an opening parenthesis) to its matching close, and the index after it. */
function group(s: string, start: number): { inner: string; end: number } | null {
  if (s[start] !== "(") return null;
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")" && --depth === 0) return { inner: s.slice(start + 1, i), end: i + 1 };
  }
  return null;
}

/** ASCIIMath's root(n)(x) → (x)^(1/(n)). */
function roots(s: string): string {
  let out = "";
  let i = 0;
  while (i < s.length) {
    if (s.startsWith("root(", i)) {
      const n = group(s, i + 4);
      const x = n ? group(s, n.end) : null;
      if (n && x) {
        out += `(${roots(x.inner)})^(1/(${roots(n.inner)}))`;
        i = x.end;
        continue;
      }
    }
    out += s[i];
    i++;
  }
  return out;
}

const TRIG = "sin|cos|tan|sec|csc|cot|sinh|cosh|tanh";

/**
 * Function powers and log bases, which ASCIIMath writes in a way SymPy can't read:
 * "sin ^2x" → (sin(x))^2, "sin ^(-1)(x)" → asin(x), "log _2(8)" → log(8, 2).
 */
function functionForms(s: string): string {
  const arg = (from: number): { text: string; end: number } | null => {
    let i = from;
    while (s[i] === " ") i++;
    const g = group(s, i);
    if (g) return { text: g.inner, end: g.end };
    const m = /^[A-Za-z0-9.]+/.exec(s.slice(i));
    return m ? { text: m[0], end: i + m[0].length } : null;
  };
  const head = new RegExp(`^(${TRIG}|log) ?(\\^|_)(\\((-?[A-Za-z0-9.]+)\\)|-?[A-Za-z0-9.])`);
  let out = "";
  let i = 0;
  while (i < s.length) {
    const prev = s[i - 1];
    const m = prev && /[A-Za-z]/.test(prev) ? null : head.exec(s.slice(i));
    if (m) {
      const [, name, op, , inner] = m;
      const value = inner ?? m[3]!;
      const a = arg(i + m[0].length);
      if (a) {
        const x = functionForms(a.text);
        if (op === "_" && name === "log") out += `log(${x}, ${value})`;
        else if (op === "^" && value === "-1" && name !== "log") out += `a${name}(${x})`;
        else if (op === "^") out += `(${name}(${x}))^(${value})`;
        else out += m[0] + `(${x})`;
        i = a.end;
        continue;
      }
    }
    out += s[i];
    i++;
  }
  return out;
}

/** The text inside the braces that open at `start`, and the index after the closing brace. */
export function braced(s: string, start: number): { inner: string; end: number } | null {
  let i = start;
  while (s[i] === " ") i++;
  if (s[i] !== "{") return null;
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "{") depth++;
    else if (s[j] === "}" && --depth === 0) return { inner: s.slice(i + 1, j), end: j + 1 };
  }
  return null;
}

/**
 * Terms cancelled in the working (T2) count for what they are: \cancel{x}, \bcancel{x} and \xcancel{x}
 * are x, a mark on the page and not a change to the value; \cancelto{0}{x} is what the arrow points to, 0.
 * Each in brackets, so a cancelled sum stays one term.
 */
export function uncancel(t: string): string {
  const head = /\\(cancelto|[bx]?cancel)(?![A-Za-z])/g;
  let out = "";
  let from = 0;
  for (let m = head.exec(t); m; m = head.exec(t)) {
    const first = braced(t, m.index + m[0].length);
    const second = m[1] === "cancelto" && first ? braced(t, first.end) : null;
    if (!first || (m[1] === "cancelto" && !second)) continue;
    // (For \cancelto, the first argument is the value it goes to.)
    const kept = first.inner;
    out += t.slice(from, m.index) + `\\left(${uncancel(kept)}\\right)`;
    from = (second ?? first).end;
    head.lastIndex = from;
  }
  return out + t.slice(from);
}

const MATRIX = /^\\begin\{([pbBvV]?matrix)\}([\s\S]*)\\end\{\1\}$/;

/** LaTeX from the editor → the text the checker reads. */
export function latexToAnswer(latex: string, toAscii: (latex: string) => string): string {
  const t = uncancel(latex.trim());
  if (!t) return "";
  // A matrix becomes [[…],[…]], each cell converted on its own.
  const m = MATRIX.exec(t);
  if (m) {
    const rows = m[2]!
      .split(/\\\\/)
      .map((r) => r.trim())
      .filter(Boolean)
      .map((r) => `[${r.split("&").map((c) => latexToAnswer(c, toAscii)).join(",")}]`);
    return `[${rows.join(",")}]`;
  }
  const named = t
    .replace(/\\operatorname\{([a-zA-Z]+)\}/g, (all, name: string) => (FUNCTIONS.has(name) ? `\\${name}` : all))
    // A mixed number (2⅓) is 2 + 1/3, not 2 × 1/3; a digit before a fraction with a letter stays a product.
    .replace(/(^|[\s+\-=(,])(\d+)\s*\\frac\{(\d+)\}\{(\d+)\}/g, "$1\\left($2+\\frac{$3}{$4}\\right)")
    // Degrees: the checker compares the number.
    .replace(/\^\{?\\circ\}?|\\degree|°/g, "");
  let a = toAscii(named);
  a = roots(a);
  a = functionForms(a);
  a = a.replace(/\|([^|]+)\|/g, "Abs($1)");
  // ± has no single value, and ASCIIMath writes it "+-", which would read as minus: keep it visible.
  if (/\\pm|±/.test(t)) a = a.replace(/\+-/g, "±");
  return a.replace(/\s+/g, " ").trim();
}
