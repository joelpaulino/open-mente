import { BANDS, type BandId } from "../learner/band.ts";
import { mathEnd, plainDollars } from "./inline-math.ts";
import type { DrawMath } from "./math.ts";
import { DRAWINGS_MAX, drawingsIn } from "../draw/drawings.ts";

/**
 * A worksheet as a typeset document (D103, WS2). The gateway writes Typst source from the problems
 * as the learner is shown them, and the Typst compiler makes the PDF: real text and real math
 * (vector shapes, not a picture of the page), in any language the computer has a font for.
 *
 * What a model wrote must never run as Typst code (which can read files and run programs). So it
 * only ever enters the document as string values: plain text as a string, a formula as the bytes of
 * a drawing of it (`math.ts`), or as its LaTeX in a string when it can't be drawn. Formulas were once
 * converted to Typst's own math, and review twice found a way from there to running code; a filter
 * on the converted text was the wrong wall. The compiler is also shut in an empty folder (`pdf.ts`).
 */

/** A string value in Typst source: shown as written, never read as markup or code. */
export const typstString = (s: string): string => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\n").replace(/\t/g, " ")}"`;

/** Plain text in markup. */
const plain = (s: string): string => (s ? `#${typstString(s)}` : "");

export interface TypstOptions {
  /** Draws a formula (`math.ts`). Without one, or when it can't draw a formula, the formula's LaTeX is shown as it was typed. */
  draw?: DrawMath | undefined;
}

/** Formulas that are hard to read squeezed into a line of text: on paper they are drawn at full size where they stand. */
const FULL_SIZE = /\\(d?frac|begin|sum|int|lim|binom|prod)\b/;

/**
 * A formula on the page: a drawing of it, placed as a picture and set on the line of text, or its
 * LaTeX as typed when it couldn't be drawn. Either way it enters the document as a string value
 * (the drawing's bytes, or the text): no part of a formula is ever Typst markup, math or code.
 */
function math(tex: string, display: boolean, opts: TypstOptions): string {
  const source = tex.trim();
  if (!source) return "";
  const drawn = opts.draw?.(!display && FULL_SIZE.test(source) ? `\\displaystyle ${source}` : source, display) ?? null;
  if (!drawn) return `#raw(${typstString(source)})`;
  const picture = `image(bytes(${typstString(drawn.svg)}), format: "svg", height: ${drawn.height}em)`;
  return display ? `#align(center, ${picture})` : `#box(baseline: ${drawn.depth}em, ${picture})`;
}

/** One line of Markdown: **bold**, *italic*, `code`, $math$; everything else is plain text. */
function inline(text: string, opts: TypstOptions): string {
  const out: string[] = [];
  // As the app's own renderer reads it: no `_italic_` (identifiers have underscores), and a star touching a letter or digit is a product.
  // Which "$" opens a formula and which is a price is `mathEnd`'s to say.
  const pattern = /(\$)|(`[^`\n]+`)|(\*\*(?:\*(?!\*)|[^*\n])+?\*\*)|((?<![\p{L}\p{N}*])\*[^*\s][^*\n]*\*(?![\p{L}\p{N}*]))/gu;
  let at = 0;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(text))) {
    const end = m[1] ? mathEnd(text, m.index) : -1;
    if (m[1] && end < 0) continue;
    // As on the page: "x**2" is a power, not the start of bold; bold that ends in italics ends in three stars.
    if (m[3] && /[\p{L}\p{N})\]]/u.test(text[m.index - 1] ?? "") && /\S/.test(text[m.index + 2] ?? "")) {
      pattern.lastIndex = m.index + 2;
      continue;
    }
    const more = m[3] && (m[3].slice(2, -2).match(/\*/g) ?? []).length % 2 === 1 && text[m.index + m[0].length] === "*" ? "*" : "";
    out.push(plain(plainDollars(text.slice(at, m.index))));
    const token = m[1] ? text.slice(m.index, end + 1) : m[0];
    if (m[1]) out.push(math(token.slice(1, -1), false, opts));
    else if (m[2]) out.push(`#raw(${typstString(token.slice(1, -1))})`);
    else if (m[3]) out.push(`#strong[${inline(token.slice(2, -2) + more, opts)}]`);
    else out.push(`#emph[${inline(token.slice(1, -1), opts)}]`);
    at = pattern.lastIndex = m.index + token.length + more.length;
  }
  out.push(plain(plainDollars(text.slice(at))));
  return out.join("");
}

/**
 * Markdown with LaTeX (as lessons and problems are written) as Typst markup: paragraphs, lists,
 * fenced code, display and inline math, bold, italic and inline code. Anything else stays as text.
 */
export function markdownToTypst(text: string, opts: TypstOptions = {}): string {
  const blocks: string[] = [];
  // Fenced code first: nothing inside it is Markdown.
  const parts = text.replace(/\r\n/g, "\n").split(/```([A-Za-z0-9_+-]*)[ \t]*\n([\s\S]*?)```/g);
  let drawn = 0;
  for (let i = 0; i < parts.length; i += 3) {
    const prose = parts[i] ?? "";
    // Display math on its own, between paragraphs.
    for (const [k, piece] of prose.split(/\$\$([\s\S]+?)\$\$/g).entries()) {
      if (k % 2 === 1) {
        blocks.push(math(piece, true, opts));
        continue;
      }
      for (const para of piece.split(/\n\s*\n/)) {
        const lines = para.split("\n").map((l) => l.trim()).filter(Boolean);
        if (!lines.length) continue;
        const bullet = /^[-*+]\s+/;
        const numbered = /^\d+[.)]\s+/;
        if (lines.every((l) => bullet.test(l))) blocks.push(`#list(${lines.map((l) => `[${inline(l.replace(bullet, ""), opts)}]`).join(", ")})`);
        else if (lines.every((l) => numbered.test(l))) blocks.push(`#enum(${lines.map((l) => `[${inline(l.replace(numbered, ""), opts)}]`).join(", ")})`);
        else blocks.push(lines.map((l) => inline(l.replace(/^#{1,6}\s+/, ""), opts)).join(" "));
      }
    }
    // A drawing made by code (LR4): built by the app from a name and numbers, placed as a picture. A block with none is left out.
    if (i + 2 < parts.length && (parts[i + 1] ?? "").toLowerCase() === "draw") {
      // (At most 4 a text, as on screen: each is a picture of up to 30 KB.)
      const more = drawingsIn(parts[i + 2] ?? "", DRAWINGS_MAX - drawn);
      drawn += more.length;
      for (const d of more) blocks.push(`#image(bytes(${typstString(d.svg)}), format: "svg", width: ${Math.min(460, Math.round(d.width * 0.75))}pt, alt: ${typstString(d.alt)})`);
    } else if (i + 2 < parts.length) blocks.push(`#raw(block: true, lang: ${typstString(parts[i + 1] || "text")}, ${typstString((parts[i + 2] ?? "").replace(/\n$/, ""))})`);
  }
  return blocks.join("\n\n");
}

/** One problem as it goes on the sheet: what the learner is shown (never the answer), and its answer for the key. */
export interface SheetItem {
  type: string;
  prompt: string;
  /** Multiple choice. */
  options?: string[] | undefined;
  /** Chronology: the events, in the order they are shown. */
  events?: string[] | undefined;
  /** Code: where to start from. */
  starter?: string | undefined;
  /** A passage to revise. */
  passage?: string | undefined;
  /** Balancing an equation. */
  reactants?: string[] | undefined;
  products?: string[] | undefined;
  /** A brief's length. */
  minWords?: number | undefined;
  maxWords?: number | undefined;
  /** The answer, for the key (Markdown with LaTeX). */
  key: string;
}

export interface Sheet {
  title: string;
  code: string;
  /** "grade 4", or null when the goal has none. */
  gradeLabel: string | null;
  band: BandId | null;
  language: string;
  items: SheetItem[];
}

const LETTERS = "ABCDEFGH";
/** A problem this long (its text, passage and starter code) may not fit a page, so it is allowed to break across pages. */
const LONG_PROBLEM = 1500;
/** Type size and answer room by band: younger hands write bigger. */
const LOOK: Record<BandId | "none", { size: number; work: number; line: number; rounded: boolean }> = {
  k2: { size: 16, work: 3.4, line: 28, rounded: true },
  "35": { size: 14, work: 2.8, line: 24, rounded: true },
  "68": { size: 12.5, work: 2.4, line: 20, rounded: false },
  "912": { size: 11.5, work: 2.2, line: 18, rounded: false },
  none: { size: 11.5, work: 2.2, line: 18, rounded: false },
};

/** Where the answer goes, by what kind of problem it is. */
function answerSpace(item: SheetItem, look: (typeof LOOK)[keyof typeof LOOK], opts: TypstOptions): string {
  switch (item.type) {
    case "choice": {
      const options = (item.options ?? []).map((o, k) => `[#om-bubble #h(5pt) #strong(${typstString(`${LETTERS[k] ?? "?"}.`)}) #h(3pt) ${markdownToTypst(o, opts)}]`);
      // Short options sit two to a row; long ones get a row each.
      const columns = (item.options ?? []).every((o) => o.length <= 28) ? "(1fr, 1fr)" : "(1fr,)";
      return `#grid(columns: ${columns}, row-gutter: ${Math.round(look.size * 0.9)}pt, column-gutter: 12pt, ${options.join(", ")})`;
    }
    case "chronology":
      return `#stack(spacing: ${Math.round(look.size * 0.7)}pt, ${(item.events ?? []).map((e) => `[#box(width: 18pt, height: 18pt, stroke: 0.8pt, radius: 3pt, baseline: 4pt) #h(6pt) ${markdownToTypst(e, opts)}]`).join(", ")})\n#v(2pt)\n#om-hint(${typstString("Number the boxes in order: 1 for the earliest.")})`;
    case "equation": {
      const side = (formulas: string[] | undefined) => (formulas ?? []).map((f) => `#om-blank(22pt) #h(2pt) #${typstString(f)}`).join(" #h(4pt) + #h(4pt) ");
      return `#block(inset: (y: 6pt))[${side(item.reactants)} #h(6pt) #sym.arrow.r #h(6pt) ${side(item.products)}]`;
    }
    case "code":
      return `${item.starter ? `#raw(block: true, lang: "python", ${typstString(item.starter)})\n` : ""}#om-workbox(${look.work * 2}cm)`;
    case "identify":
      return `#grid(columns: (1fr, 1fr), column-gutter: 16pt, [#${typstString("Artist")} #om-blank(100%)], [#${typstString("Year")} #om-blank(100%)])`;
    case "essay":
      return `${item.minWords && item.maxWords ? `#om-hint(${typstString(`${item.minWords}–${item.maxWords} words`)})\n` : ""}#om-lines(12)`;
    case "revise":
      return `${item.passage ? `#block(inset: (left: 10pt, y: 4pt), stroke: (left: 2pt + luma(180)))[${markdownToTypst(item.passage, opts)}]\n` : ""}#om-lines(10)`;
    case "short":
    case "analysis":
    case "task":
      return "#om-lines(5)";
    // A number, a quantity, a formula: room to work it out, and a place for the answer.
    default:
      return `#om-workbox(${look.work}cm)\n#v(3pt)\n#align(right)[#${typstString("Answer")} #om-blank(40%)]`;
  }
}

/** The language as the compiler takes it (two or three letters), else English. */
const typstLang = (language: string): string => {
  const primary = language.split("-")[0] ?? "";
  return /^[a-z]{2,3}$/i.test(primary) ? primary.toLowerCase() : "en";
};

/**
 * The whole document: a header with the title and lines for a name and a date, the problems in
 * order with room to answer, and the answer key on a page of its own. The sheet's code is at the
 * foot of every page.
 */
export function sheetToTypst(sheet: Sheet, opts: TypstOptions = {}): string {
  const look = LOOK[sheet.band ?? "none"];
  const band = sheet.band ? BANDS[sheet.band] : null;
  // The two colours of the band's lessons; without a band, the app's own ink and amber.
  const [main, accent] = sheet.band === "k2" ? ["#2a7de1", "#f0780f"] : sheet.band === "35" ? ["#1f6fc4", "#e8791a"] : sheet.band === "68" ? ["#23568f", "#d9730d"] : ["#3a3328", "#9a5200"];
  // Fonts the compiler carries come last, so a page is always typeset; the computer's own come first where a rounder face suits.
  const fonts = look.rounded ? `("Arial Rounded MT Bold", "Trebuchet MS", "Verdana", "DejaVu Sans", "Libertinus Serif")` : `("Libertinus Serif", "New Computer Modern")`;
  const problems = sheet.items
    .map((item, i) => {
      const long = [item.prompt, item.passage ?? "", item.starter ?? ""].join("").length > LONG_PROBLEM;
      return `#om-problem(${i + 1}, ${long})[${markdownToTypst(item.prompt, opts)}][${answerSpace(item, look, opts)}]`;
    })
    .join("\n\n");
  const key = sheet.items
    .map((item, i) => {
      const letter = item.type === "choice" && /^\d+$/.test(item.key) ? `#strong(${typstString(`${LETTERS[Number(item.key)] ?? "?"}.`)}) ${markdownToTypst(item.options?.[Number(item.key)] ?? "", opts)}` : markdownToTypst(item.key.length > 600 ? `${item.key.slice(0, 600)}…` : item.key, opts);
      return `#om-keyline(${i + 1})[${letter}]`;
    })
    .join("\n");
  return `// Made by OpenMente. A model's words are in here only as string values: text, and the bytes of drawn formulas.
#set document(title: ${typstString(sheet.title)})
#set page(paper: "us-letter", margin: (x: 1.9cm, top: 1.8cm, bottom: 2cm), footer: context [#set text(8pt, fill: luma(110)); #${typstString(`Worksheet ${sheet.code}`)} #h(1fr) #counter(page).display()])
#set text(font: ${fonts}, size: ${look.size}pt, lang: ${typstString(typstLang(sheet.language))}, fallback: true)
#set par(leading: 0.7em)
#show raw: set text(font: ("DejaVu Sans Mono",), size: 0.85em)
#let om-main = rgb(${typstString(main)})
#let om-accent = rgb(${typstString(accent)})
#let om-bubble = box(circle(radius: ${look.size * 0.42}pt, stroke: 0.9pt), baseline: ${look.size * 0.12}pt)
#let om-blank(w) = box(width: w, height: ${look.size}pt, stroke: (bottom: 0.6pt))
#let om-hint(t) = text(size: 0.75em, fill: luma(110), t)
#let om-workbox(h) = rect(width: 100%, height: h, stroke: (paint: luma(185), dash: "dashed", thickness: 0.6pt), radius: 4pt)
#let om-lines(n) = stack(spacing: ${look.line}pt, ..range(n).map(_ => line(length: 100%, stroke: 0.5pt + luma(150))))
#let om-problem(n, long, prompt, space) = block(breakable: long, width: 100%, below: ${look.size * 1.3}pt)[
  #grid(columns: (${look.size * 2}pt, 1fr), [#box(fill: om-main, inset: (x: 5pt, y: 3pt), radius: 4pt)[#text(fill: white, weight: "bold", size: 0.8em)[#n]]], [#prompt #v(${look.size * 0.5}pt) #space])
]
#let om-keyline(n, answer) = grid(columns: (24pt, 1fr), [#text(weight: "bold", fill: om-main)[#n.]], answer)

#grid(columns: (1fr, auto), align: (left, right), column-gutter: 14pt,
  [#text(size: 1.6em, weight: "bold", fill: om-accent, ${typstString(sheet.title)}) ${sheet.gradeLabel ? `\\ #om-hint(${typstString(`Written for ${sheet.gradeLabel}${band ? ` (ages ${band.ages})` : ""}`)})` : ""}],
  [#${typstString("Name")} #om-blank(5cm) \\ #v(${look.size * 0.3}pt) #${typstString("Date")} #om-blank(5cm)])
#line(length: 100%, stroke: 1.5pt + om-accent)
#v(4pt)

${problems}

#pagebreak()
#text(size: 1.3em, weight: "bold", ${typstString("Answer key")}) #h(1fr) #om-hint(${typstString(`${sheet.title} · worksheet ${sheet.code}`)})
#line(length: 100%, stroke: 0.6pt)
#set text(size: ${Math.min(look.size, 12)}pt)
#v(2pt)
${key}
`;
}
