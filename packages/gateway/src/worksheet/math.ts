import { Worker } from "node:worker_threads";

/**
 * A formula as a drawing (D103, WS2). LaTeX written by a model is never given to the typesetter as
 * its own language (where it could call functions, and did, twice, in review): MathJax, a renderer
 * made for LaTeX on web pages, draws it as vector shapes, and the page gets a picture. The worst a
 * formula can then do is fail to draw, and it is shown as it was typed.
 *
 * MathJax is itself given untrusted input here, and a third review found what that allows: a few
 * constructs that take unbounded time or memory, one that writes its own markup into the drawing,
 * and definitions that outlive the formula. So:
 * - formulas are drawn in a worker that is given a fixed time for the whole sheet and then stopped,
 *   and that is made anew for each PDF (nothing one sheet defined is there for the next);
 * - the drawing is not MathJax's markup but a copy of its tree, written out here, with only the
 *   elements and attributes a drawing of a formula has, each value escaped (`cleanSvg`);
 * - the constructs known to misbehave are refused before MathJax sees them, and how much is drawn
 *   (per formula and per sheet) is capped.
 */

/** A formula drawn: the SVG, and its size and how far it hangs below the line, in ems of the text around it. */
export interface DrawnMath {
  svg: string;
  /** Height in em. */
  height: number;
  /** How far below the baseline its bottom edge is, in em (0 or more). */
  depth: number;
}

export type DrawMath = (tex: string, display: boolean) => DrawnMath | null;
export interface MathRequest {
  tex: string;
  display: boolean;
}

/** The longest formula drawn, the largest drawing kept, and the most characters of text (not shapes) one may hold. */
const MAX_TEX = 1000;
const MAX_SVG = 200_000;
const MAX_TEXT_CHARS = 80;
/** One "ex" of MathJax's font, in em (its drawings are 1025 units to the em of the text around them). */
const EX = 0.442;

/**
 * LaTeX that is not drawn, whatever else the formula holds (found in reviews of #181):
 * `\mmlToken` writes attributes of its choosing into the drawing; `\DeclareMathOperator`, labels and
 * references change how later formulas draw; `\pmb` draws its argument twice, so nesting it doubles
 * the work at each level; `alignat` loops as many times as the number it is given. (A command name
 * ends where its letters do: `\tag1` is `\tag`.)
 */
const REFUSED = /\\(mmlToken|DeclareMathOperator|label|tag|eqref|ref|pmb)(?![A-Za-z])|\\begin\s*\{\s*(x*alignat|alignedat|flalign|multline)\*?\s*\}/;
/** An arrow with words over it (as in a reaction): its drawing time quadruples with every two levels of nesting, so a formula may hold a few. */
const X_ARROW = /\\x[A-Za-z]*arrow(?![A-Za-z])/g;
const X_ARROWS_MAX = 3;
/** Equation numbers and labels mean nothing on a worksheet: they are left out, and the formula is drawn without them. */
const UNNUMBER = /\\(notag|nonumber)(?![A-Za-z])|\\(tag|label)\s*\*?\s*\{[^{}]*\}/g;
/** How deep a drawing may nest (the compiler's own reader fails, hard, on very deep ones). */
const MAX_DEPTH = 200;

/** What a drawing of a formula is made of. Everything else in MathJax's output is left out. */
const ELEMENTS = new Set(["svg", "g", "path", "rect", "line", "ellipse", "text"]);
/** Attributes kept, each with the form its value must have. (No style, class, id, links, filters or events.) */
const NUMBER = /^-?\d+(\.\d+)?(e-?\d{1,2})?$/;
const ATTRIBUTES: Record<string, RegExp> = {
  xmlns: /^http:\/\/www\.w3\.org\/2000\/svg$/,
  viewBox: /^-?\d+(\.\d+)? -?\d+(\.\d+)? \d+(\.\d+)? \d+(\.\d+)?$/,
  width: /^\d+(\.\d+)?(ex)?$/,
  height: /^\d+(\.\d+)?(ex)?$/,
  x: NUMBER,
  y: NUMBER,
  x1: NUMBER,
  y1: NUMBER,
  x2: NUMBER,
  y2: NUMBER,
  cx: NUMBER,
  cy: NUMBER,
  rx: NUMBER,
  ry: NUMBER,
  d: /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s-]+$/,
  transform: /^(?:(?:translate|scale|rotate|matrix)\(-?[\d.eE,\s-]+\)\s*)+$/,
  fill: /^(none|currentColor|black|#[0-9a-fA-F]{3,6})$/,
  stroke: /^(none|currentColor|black|#[0-9a-fA-F]{3,6})$/,
  "stroke-width": /^\d+(\.\d+)?$/,
  "stroke-dasharray": /^[\d., ]+$/,
  "stroke-linecap": /^(round|butt|square)$/,
  "stroke-thickness": /^\d+(\.\d+)?$/,
  "font-size": /^\d+(\.\d+)?(px|em|%)?$/,
  "font-style": /^(normal|italic)$/,
  "font-weight": /^(normal|bold)$/,
};

const escapeXml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

interface Tree {
  kind(node: unknown): string;
  childNodes(node: unknown): unknown[];
  allAttributes(node: unknown): { name: string; value: string }[];
  value(node: unknown): string;
}

/**
 * MathJax's drawing, written out again: only a drawing's elements and attributes, each value in the
 * form it must have, text escaped. Null when the tree says the formula couldn't be read, or holds
 * more text than a formula's few stray characters.
 */
export function cleanSvg(tree: Tree, root: unknown): { svg: string; height: number; below: number } | null {
  const find = (node: unknown): unknown | null => {
    if (tree.kind(node) === "svg") return node;
    for (const child of tree.childNodes(node)) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  const svgNode = find(root);
  if (!svgNode) return null;
  let failed = false;
  let textChars = 0;
  let below = 0;
  let height = Number.NaN;
  let framed = false;
  const write = (node: unknown, depth: number): string => {
    const kind = tree.kind(node);
    if (kind === "#text") {
      // Only characters an XML document may hold (no controls, no half of a pair, not U+FFFE or U+FFFF).
      const text = Array.from(tree.value(node))
        .filter((ch) => {
          const c = ch.codePointAt(0)!;
          return c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || c >= 0x10000;
        })
        .join("");
      textChars += text.length;
      return escapeXml(text);
    }
    if (depth > MAX_DEPTH) {
      failed = true;
      return "";
    }
    const top = depth === 0;
    const all = tree.allAttributes(node);
    // An error box in place of the formula: not a drawing of it.
    if (all.some((a) => a.name === "data-mjx-error" || (a.name === "data-mml-node" && a.value === "merror"))) failed = true;
    if (!ELEMENTS.has(kind)) return "";
    const kept = new Map<string, string>();
    for (const { name, value } of all) {
      if (name === "style") {
        if (top) below = Number(/vertical-align:\s*(-?\d+(?:\.\d+)?)ex/.exec(value)?.[1] ?? 0);
        // The one thing a drawing needs from a style: how thick a stroke is (a long-division sign, an enclosure). As a number, onto the shape.
        const thick = /(?:^|;)\s*stroke-width:\s*(\d+(?:\.\d+)?)\s*(?:;|$)/.exec(value)?.[1];
        if (thick && !kept.has("stroke-width")) kept.set("stroke-width", thick);
        continue;
      }
      // A rule's thickness comes from a style sheet on a web page (by its class): written on it here.
      if (name === "class" && /^mjx-(solid|dashed|dotted)$/.test(value)) {
        kept.set("stroke-width", "70");
        if (value === "mjx-dashed") kept.set("stroke-dasharray", "140");
        if (value === "mjx-dotted") kept.set("stroke-linecap", "round").set("stroke-dasharray", "0,140");
        continue;
      }
      // The frame of a table is an outline, not a filled box (that too is in the web page's style sheet).
      if (name === "data-frame" && kind === "rect") kept.set("fill", "none");
      const form = ATTRIBUTES[name];
      if (!form || !form.test(value)) continue;
      if (top && name === "height") height = Number(value.replace("ex", ""));
      if (top && name === "viewBox") framed = true;
      kept.set(name, value);
    }
    const attributes = [...kept].map(([name, value]) => ` ${name}="${escapeXml(value)}"`).join("");
    const inner = tree.childNodes(node).map((child) => write(child, depth + 1)).join("");
    return `<${kind}${attributes}>${inner}</${kind}>`;
  };
  const svg = write(svgNode, 0);
  // (The error mark is on a node above or below the drawing.)
  const marked = (node: unknown): boolean => tree.kind(node) !== "#text" && (tree.allAttributes(node).some((a) => a.name === "data-mjx-error") || tree.childNodes(node).some(marked));
  if (failed || marked(root) || textChars > MAX_TEXT_CHARS || svg.length > MAX_SVG) return null;
  // (Its size must be on the drawing itself: a numbered formula's is not, and it is drawn over itself.)
  if (!Number.isFinite(height) || height <= 0 || height > 60 || !Number.isFinite(below) || !framed) return null;
  return { svg, height, below };
}

let ready: Promise<DrawMath> | null = null;

/**
 * The renderer in this thread. Used by the drawing worker (and by tests of the drawing itself);
 * a PDF is made through `drawAll`, which runs it in a worker with a time limit.
 */
export function loadMath(): Promise<DrawMath> {
  return (ready ??= (async () => {
    const [{ mathjax }, { TeX }, { SVG }, { liteAdaptor }, { RegisterHTMLHandler }] = await Promise.all([
      import("mathjax-full/js/mathjax.js"),
      import("mathjax-full/js/input/tex.js"),
      import("mathjax-full/js/output/svg.js"),
      import("mathjax-full/js/adaptors/liteAdaptor.js"),
      import("mathjax-full/js/handlers/html.js"),
    ]);
    // The LaTeX it reads: the base, AMS (cases, matrices, aligned), bold symbols, cancelling, enclosures (long
    // division) and text macros. Not the packages that make links, load others, define macros or run markup.
    await Promise.all([
      import("mathjax-full/js/input/tex/base/BaseConfiguration.js"),
      import("mathjax-full/js/input/tex/ams/AmsConfiguration.js"),
      import("mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js"),
      import("mathjax-full/js/input/tex/cancel/CancelConfiguration.js"),
      import("mathjax-full/js/input/tex/enclose/EncloseConfiguration.js"),
      import("mathjax-full/js/input/tex/textmacros/TextMacrosConfiguration.js"),
    ]);
    const adaptor = liteAdaptor();
    RegisterHTMLHandler(adaptor);
    const doc = mathjax.document("", {
      // Its own limits on how much a formula may expand.
      InputJax: new TeX({ packages: ["base", "ams", "boldsymbol", "cancel", "enclose", "textmacros"], maxMacros: 200, maxBuffer: 2000 }),
      // Every glyph as its own shape: the drawing needs no font and refers to nothing outside itself.
      OutputJax: new SVG({ fontCache: "none" }),
    });
    const tree = adaptor as unknown as Tree;
    return (tex: string, display: boolean): DrawnMath | null => {
      if (tex.length > MAX_TEX) return null;
      const source = tex.replace(UNNUMBER, " ").trim();
      if (!source || REFUSED.test(source) || (source.match(X_ARROW)?.length ?? 0) > X_ARROWS_MAX) return null;
      try {
        const clean = cleanSvg(tree, doc.convert(source, { display, em: 16, ex: 8, containerWidth: 80 * 16 }));
        if (!clean) return null;
        return { svg: clean.svg, height: Math.round(clean.height * EX * 1000) / 1000, depth: Math.round(Math.max(0, -clean.below) * EX * 1000) / 1000 };
      } catch {
        // Too deep, or something the renderer gives up on.
        return null;
      }
    };
  })());
}

/** The most formulas of one sheet that are drawn, how much drawing and how many characters of text in drawings a sheet may hold, and how long drawing a sheet may take. */
export const SHEET_FORMULAS = 300;
const SHEET_SVG = 3_000_000;
const SHEET_TEXT = 1500;
export const DRAW_TIMEOUT_MS = 12_000;
/** How much the gateway's memory may grow while a sheet's formulas are drawn before the drawing is stopped. */
const DRAW_MEMORY_BYTES = 600 * 1024 * 1024;

/** The worker module, resolved so it works under Node (file URL) and in a Bun-compiled binary (as the math checker's is). */
function workerEntry(): string | URL {
  return "Bun" in globalThis && import.meta.url.includes("$bunfs") ? "./worksheet/math-worker.ts" : new URL("./math-worker.ts", import.meta.url);
}

/**
 * Draw a sheet's formulas, in a worker of their own that is stopped when the time is up: whatever a
 * formula makes the renderer do, the gateway goes on answering, and the sheet comes out with the
 * formulas drawn so far (the rest as typed). A new worker each time: nothing is left of the last sheet.
 */
export function drawAll(requests: readonly MathRequest[], timeoutMs = DRAW_TIMEOUT_MS, memoryBytes = DRAW_MEMORY_BYTES): Promise<(DrawnMath | null)[]> {
  const results: (DrawnMath | null)[] = requests.map(() => null);
  const asked = requests.slice(0, SHEET_FORMULAS);
  if (!asked.length) return Promise.resolve(results);
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      // (A memory limit too, where the runtime keeps one: a formula can ask for a great deal.)
      worker = new Worker(workerEntry(), { workerData: { requests: asked }, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    } catch {
      return resolve(results);
    }
    let size = 0;
    let text = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(watch);
      void worker.terminate();
      resolve(results);
    };
    const timer = setTimeout(finish, timeoutMs);
    // The runtime's own memory limit for a worker isn't kept everywhere (the desktop app's isn't), so the gateway
    // watches its own memory while the worker draws, and stops it when a formula makes it grow too far.
    const before = process.memoryUsage().rss;
    const watch = setInterval(() => {
      if (process.memoryUsage().rss - before > memoryBytes) finish();
    }, 100);
    worker.on("message", (m: { index: number; drawn: DrawnMath | null } | { done: true }) => {
      if ("done" in m) return finish();
      if (!m.drawn) return;
      // Sent one by one, so what was drawn before the time ran out is kept. (Text in a drawing is slow to typeset: a sheet takes only so much.)
      const letters = (m.drawn.svg.match(/<text/g) ?? []).length;
      if (size + m.drawn.svg.length > SHEET_SVG || text + letters > SHEET_TEXT) return;
      size += m.drawn.svg.length;
      text += letters;
      results[m.index] = m.drawn;
    });
    worker.on("error", finish);
    worker.on("exit", finish);
  });
}
