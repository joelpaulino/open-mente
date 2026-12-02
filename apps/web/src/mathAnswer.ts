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

const MATRIX = /^\\begin\{([pbBvV]?matrix)\}([\s\S]*)\\end\{\1\}$/;

/** LaTeX from the editor → the text the checker reads. */
export function latexToAnswer(latex: string, toAscii: (latex: string) => string): string {
  const t = latex.trim();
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
  const named = t.replace(/\\operatorname\{([a-zA-Z]+)\}/g, (all, name: string) => (FUNCTIONS.has(name) ? `\\${name}` : all));
  let a = toAscii(named);
  a = roots(a);
  a = a.replace(/\|([^|]+)\|/g, "Abs($1)");
  return a.replace(/\s+/g, " ").trim();
}
