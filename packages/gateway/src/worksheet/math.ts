/**
 * A formula as a drawing (D103, WS2). LaTeX written by a model is never given to the typesetter as
 * its own language (where it could call functions, and did, twice, in review): MathJax, a renderer
 * built to take untrusted LaTeX on web pages, draws it as vector shapes, and the page gets a
 * picture. The worst a formula can now do is fail to draw, and then it is shown as it was typed.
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

/** The longest formula drawn, and the largest drawing kept. */
const MAX_TEX = 1000;
const MAX_SVG = 200_000;
/** One "ex" of MathJax's font, in em. */
const EX = 0.431;

let ready: Promise<DrawMath> | null = null;

/** The renderer, loaded when a PDF is first asked for (it is large, and nothing else needs it). */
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
    // division) and text macros. Not the packages that make links, load others or run markup.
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
      // Its own limits on how much a formula may expand: a formula that defines itself in terms of itself stops there.
      InputJax: new TeX({ packages: ["base", "ams", "boldsymbol", "cancel", "enclose", "textmacros"], maxMacros: 200, maxBuffer: 2000 }),
      // Every glyph as its own shape: the drawing needs no font and refers to nothing outside itself.
      OutputJax: new SVG({ fontCache: "none" }),
    });
    return (tex: string, display: boolean): DrawnMath | null => {
      const source = tex.trim();
      if (!source || source.length > MAX_TEX) return null;
      try {
        const html = adaptor.innerHTML(doc.convert(source, { display, em: 16, ex: 8, containerWidth: 80 * 16 }));
        const svg = /<svg[\s\S]*<\/svg>/
          .exec(html)?.[0]
          // Rules (under a column sum, in a table) get their thickness from a style sheet on a web page; here it is written on them.
          ?.replace(/class="mjx-solid"/g, 'stroke-width="70"')
          .replace(/class="mjx-dashed"/g, 'stroke-width="70" stroke-dasharray="140"')
          .replace(/class="mjx-dotted"/g, 'stroke-width="70" stroke-linecap="round" stroke-dasharray="0,140"');
        // A formula it couldn't read comes back as an error box: that is not a drawing of the formula.
        if (!svg || svg.length > MAX_SVG || /data-mjx-error|merror/.test(html)) return null;
        // Shapes and text only: nothing that points anywhere, embeds anything or carries markup.
        if (/<(image|foreignObject|script|a|use|style)\b|href\s*=/i.test(svg)) return null;
        const height = Number(/\bheight="([\d.]+)ex"/.exec(svg)?.[1]);
        const below = Number(/vertical-align:\s*(-?[\d.]+)ex/.exec(svg)?.[1] ?? 0);
        if (!Number.isFinite(height) || height <= 0 || height > 60 || !Number.isFinite(below)) return null;
        return { svg, height: Math.round(height * EX * 1000) / 1000, depth: Math.round(Math.max(0, -below) * EX * 1000) / 1000 };
      } catch {
        // Too deep, or something the renderer gives up on.
        return null;
      }
    };
  })());
}
