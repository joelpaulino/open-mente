/**
 * Drawings made by code (LR4, D101): a lesson or a problem names one in a fenced block,
 *
 *     ```draw
 *     ten-frame 7
 *     ```
 *
 * and the app draws it. What the writer gives is a name and a few numbers, read by a strict grammar; the
 * picture is built here from those numbers alone, so nothing a model wrote is ever part of the SVG.
 * A line that doesn't read as a drawing is left out.
 */

export type Drawing =
  | { kind: "ten-frame"; count: number }
  | { kind: "number-line"; from: number; to: number; marks: number[] }
  | { kind: "fraction-bars"; fractions: { n: number; d: number }[] }
  | { kind: "hundred-chart"; marked: number[] }
  | { kind: "algebra-tiles"; squares: number; xs: number; units: number };

export interface Drawn {
  svg: string;
  /** In CSS pixels (and the points it takes on paper). */
  width: number;
  height: number;
  /** What it shows, in words. */
  alt: string;
}

/** For the writers' prompts: what can be asked for, and how. */
export const DRAWINGS_HELP =
  'The app can draw these for you, exactly, from numbers: put a fenced block with the language "draw" on lines of its own, one drawing a line, where the drawing should appear (in a section\'s body, an explore step, a worked example or a problem\'s prompt): ' +
  "`ten-frame 7` (counters in a frame of ten: two rows of five, filled along the top row first and then the bottom row, so 8 shows a full top row and three in the bottom row with two empty spaces at its end; 0 to 20, where more than 10 is one full frame and a second frame beside it) · `number-line 0 10 3 7` (from, to, then up to 10 numbers to mark, each with a dot and its number above; no jumps or arrows between them; whole numbers between -999 and 999) · `fraction-bars 3/4 2/3` (one bar a fraction, each bar the same length, cut into equal parts with the first ones shaded, one bar under the other; up to 4; denominators up to 12, and no fraction above 1) · " +
  "`hundred-chart 5 10 15` (the chart from 1 to 100, ten in a row, with those numbers coloured) · `algebra-tiles 1 3 -2` (how many x² tiles, x tiles and unit tiles: the x² tiles first, then the x tiles, then the unit tiles stacked two high; up to 4, 8 and 12; a negative count is drawn in the other colour). " +
  "A line outside these limits is not drawn at all, and a text has at most 4 drawings. What you write about a drawing must be true of it as described here (which row is full, where the empty spaces are, what is marked). When something changes (counters added, a ten made, a part shaded), show it before and after: one drawing, the sentence about the change, then the second drawing. Use one where seeing it helps (counting, place value, fractions, skip counting, combining like terms), write the text around it, and never describe a picture the app can't draw as if it were shown. Nothing else can go in a draw block.";

const INT = /^-?\d{1,3}$/;
/** A text's drawings, over all its draw blocks: more are left out (each is up to 30 KB of picture). */
export const DRAWINGS_MAX = 4;
/** The longest line that can be a drawing (a hundred chart with every number named). */
const LINE_MAX = 420;
const ints = (words: string[]): number[] | null => (words.every((w) => INT.test(w)) ? words.map(Number) : null);

/** One line of a draw block, or null when it isn't a drawing the app makes. */
export function parseDrawing(line: string): Drawing | null {
  if (line.length > LINE_MAX) return null;
  const [name, ...rest] = line.trim().toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (!name || rest.length > 100) return null;
  if (name === "fraction-bars") {
    if (rest.length < 1 || rest.length > 4) return null;
    const fractions = rest.map((w) => /^(\d{1,2})\/(\d{1,2})$/.exec(w)).map((m) => (m ? { n: Number(m[1]), d: Number(m[2]) } : null));
    if (fractions.some((f) => !f || f.d < 1 || f.d > 12 || f.n > f.d)) return null;
    return { kind: "fraction-bars", fractions: fractions as { n: number; d: number }[] };
  }
  const n = ints(rest);
  if (!n) return null;
  if (name === "ten-frame") return n.length === 1 && n[0]! >= 0 && n[0]! <= 20 ? { kind: "ten-frame", count: n[0]! } : null;
  if (name === "number-line") {
    const [from, to, ...marks] = n;
    if (from === undefined || to === undefined || to <= from || marks.length > 10 || marks.some((m) => m < from || m > to)) return null;
    return { kind: "number-line", from, to, marks: [...new Set(marks)] };
  }
  if (name === "hundred-chart") return n.every((x) => x >= 1 && x <= 100) ? { kind: "hundred-chart", marked: [...new Set(n)] } : null;
  if (name === "algebra-tiles") {
    const [squares, xs, units] = n;
    if (n.length !== 3 || Math.abs(squares!) > 4 || Math.abs(xs!) > 8 || Math.abs(units!) > 12 || (!squares && !xs && !units)) return null;
    return { kind: "algebra-tiles", squares: squares!, xs: xs!, units: units! };
  }
  return null;
}

// One palette, readable on the white card every drawing sits on (on screen in light and dark, and on paper).
const INK = "#2b2a28";
const LINE = "#8a857c";
const FILL = "#e8643c";
const FILL_2 = "#3c7de8";
const SOFT = "#fbe3d6";
const NEG = "#d7dbe3";
const FONT = 'font-family="Helvetica, Arial, sans-serif"';

const r1 = (x: number) => Math.round(x * 10) / 10;
const rect = (x: number, y: number, w: number, h: number, fill: string, stroke = LINE, rx = 0) =>
  `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"${rx ? ` rx="${rx}"` : ""}/>`;
const label = (x: number, y: number, text: string | number, size = 13, weight = 400, fill = INK) =>
  `<text x="${r1(x)}" y="${r1(y)}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="middle" ${FONT}>${text}</text>`;
const wrap = (width: number, height: number, body: string, alt: string): Drawn => ({
  width,
  height,
  alt,
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#ffffff" rx="10"/>${body}</svg>`,
});

function tenFrame(count: number): Drawn {
  const cell = 40;
  const pad = 14;
  const frames = count > 10 ? 2 : 1;
  const frameW = 5 * cell;
  const width = pad * 2 + frames * frameW + (frames - 1) * 24;
  const height = pad * 2 + 2 * cell;
  let body = "";
  for (let f = 0; f < frames; f++) {
    const x0 = pad + f * (frameW + 24);
    for (let i = 0; i < 10; i++) {
      const x = x0 + (i % 5) * cell;
      const y = pad + Math.floor(i / 5) * cell;
      body += rect(x, y, cell, cell, "#ffffff", INK);
      if (f * 10 + i < count) body += `<circle cx="${x + cell / 2}" cy="${y + cell / 2}" r="${cell * 0.34}" fill="${f === 0 ? FILL : FILL_2}"/>`;
    }
  }
  return wrap(width, height, body, `A ten-frame with ${count} counter${count === 1 ? "" : "s"}${count > 10 ? ": one full frame of ten and " + (count - 10) + " more" : ""}.`);
}

function numberLine(from: number, to: number, marks: number[]): Drawn {
  const span = to - from;
  const width = 560;
  // Numbered ticks 1, 2, 5, 10, … apart: at most about 20, and far enough apart that their numbers don't touch.
  const widest = Math.max(String(from).length, String(to).length) * 8 + 8;
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500].find((s) => span / s <= 20 && ((width - 68) * s) / span >= widest) ?? 1000;
  const height = marks.length ? 104 : 70;
  const x0 = 34;
  const x1 = width - 34;
  const y = marks.length ? 58 : 26;
  const at = (v: number) => x0 + ((v - from) / span) * (x1 - x0);
  let body = `<line x1="${x0 - 16}" y1="${y}" x2="${x1 + 16}" y2="${y}" stroke="${INK}" stroke-width="2"/>`;
  body += `<path d="M${x0 - 22} ${y} l8 -5 v10 z M${x1 + 22} ${y} l-8 -5 v10 z" fill="${INK}"/>`;
  const first = Math.ceil(from / step) * step;
  for (let v = first; v <= to; v += step) {
    body += `<line x1="${r1(at(v))}" y1="${y - 7}" x2="${r1(at(v))}" y2="${y + 7}" stroke="${INK}" stroke-width="1.5"/>`;
    body += label(at(v), y + 25, v, 13);
  }
  const sorted = [...marks].sort((a, b) => a - b);
  // A mark's number sits above it; one too close to the mark before it sits a line higher.
  let last = -Infinity;
  let raised = false;
  for (const m of sorted) {
    raised = at(m) - last < String(m).length * 9 + 6 && !raised;
    last = at(m);
    body += `<circle cx="${r1(at(m))}" cy="${y}" r="7" fill="${FILL}"/>`;
    body += label(at(m), y - (raised ? 31 : 16), m, 14, 700, FILL);
  }
  return wrap(width, height, body, `A number line from ${from} to ${to}${sorted.length ? `, with ${sorted.join(", ")} marked` : ""}.`);
}

function fractionBars(fractions: { n: number; d: number }[]): Drawn {
  const width = 480;
  const barW = 380;
  const barH = 38;
  const gap = 14;
  const pad = 14;
  const height = pad * 2 + fractions.length * barH + (fractions.length - 1) * gap;
  let body = "";
  fractions.forEach((f, row) => {
    const y = pad + row * (barH + gap);
    const w = barW / f.d;
    for (let i = 0; i < f.d; i++) body += rect(pad + i * w, y, w, barH, i < f.n ? FILL : "#ffffff", INK);
    body += label(pad + barW + (width - pad - barW) / 2, y + barH / 2 + 6, `${f.n}/${f.d}`, 17, 700);
  });
  return wrap(width, height, body, `Fraction bars: ${fractions.map((f) => `${f.n} of ${f.d} equal parts shaded`).join("; ")}.`);
}

function hundredChart(marked: number[]): Drawn {
  const cell = 30;
  const pad = 12;
  const size = pad * 2 + 10 * cell;
  const on = new Set(marked);
  let body = "";
  for (let v = 1; v <= 100; v++) {
    const x = pad + ((v - 1) % 10) * cell;
    const y = pad + Math.floor((v - 1) / 10) * cell;
    body += rect(x, y, cell, cell, on.has(v) ? FILL : "#ffffff", LINE);
    body += label(x + cell / 2, y + cell / 2 + 4.5, v, 12, on.has(v) ? 700 : 400, on.has(v) ? "#ffffff" : INK);
  }
  const sorted = [...marked].sort((a, b) => a - b);
  const said = sorted.length > 12 ? `${sorted.slice(0, 12).join(", ")} and ${sorted.length - 12} more` : sorted.join(", ");
  return wrap(size, size, body, `A hundred chart${sorted.length ? ` with ${said} coloured` : ""}.`);
}

function algebraTiles(squares: number, xs: number, units: number): Drawn {
  const big = 64;
  const small = 22;
  const gap = 8;
  const pad = 14;
  let x = pad;
  let body = "";
  const tile = (w: number, h: number, negative: boolean, text: string) => {
    body += rect(x, pad + (big - h), w, h, negative ? NEG : SOFT, INK, 3);
    if (text) body += label(x + w / 2, pad + (big - h) + h / 2 + 5, text, 13, 700);
    x += w + gap;
  };
  for (let i = 0; i < Math.abs(squares); i++) tile(big, big, squares < 0, squares < 0 ? "−x²" : "x²");
  if (squares && (xs || units)) x += gap;
  for (let i = 0; i < Math.abs(xs); i++) tile(small, big, xs < 0, xs < 0 ? "−x" : "x");
  if (xs && units) x += gap;
  // Unit tiles in columns of up to two.
  const count = Math.abs(units);
  const x0 = x;
  for (let i = 0; i < count; i++) {
    const cx = x0 + Math.floor(i / 2) * (small + gap);
    const cy = pad + big - small - (i % 2) * (small + gap);
    body += rect(cx, cy, small, small, units < 0 ? NEG : SOFT, INK, 3);
    body += label(cx + small / 2, cy + small / 2 + 4.5, units < 0 ? "−1" : "1", 11, 700);
  }
  if (count) x = x0 + Math.ceil(count / 2) * (small + gap);
  const said = (k: number, name: string) => (k ? `${Math.abs(k)} ${k < 0 ? "negative " : ""}${name} tile${Math.abs(k) === 1 ? "" : "s"}` : null);
  return wrap(x - gap + pad, pad * 2 + big, body, `Algebra tiles: ${[said(squares, "x-squared"), said(xs, "x"), said(units, "unit")].filter(Boolean).join(", ")}.`);
}

export function drawingSvg(d: Drawing): Drawn {
  if (d.kind === "ten-frame") return tenFrame(d.count);
  if (d.kind === "number-line") return numberLine(d.from, d.to, d.marks);
  if (d.kind === "fraction-bars") return fractionBars(d.fractions);
  if (d.kind === "hundred-chart") return hundredChart(d.marked);
  return algebraTiles(d.squares, d.xs, d.units);
}

/** The drawings of a draw block's text, in order; lines that aren't drawings are left out. At most `max` (4 a text). */
export function drawingsIn(block: string, max = DRAWINGS_MAX): Drawn[] {
  const out: Drawn[] = [];
  for (const line of block.split("\n")) {
    if (out.length >= max) break;
    const d = parseDrawing(line);
    if (d) out.push(drawingSvg(d));
  }
  return out;
}
