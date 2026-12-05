/**
 * The figures of a course PDF (D97): the pictures, diagrams and worked examples in it, cut out as
 * images in the learner's browser, each with its page and its caption. Found two ways: images
 * placed on a page (from the page's drawing instructions), and, for a "Figure 3: …" caption with
 * no image by it (a plot or diagram drawn with lines), the space between the caption and the text
 * above it. Each is cropped from the page as pdf.js draws it, so what is kept is what the page shows.
 *
 * The geometry is plain functions of plain data (tested); `readCourseDocument` drives pdf.js and the canvas.
 */

/** A rectangle on a page in PDF units (72 to the inch), origin at the bottom left. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** A line of a page's text, where it sits. */
export interface TextLine extends Box {
  text: string;
}
export interface FoundFigure {
  box: Box;
  caption: string;
}

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** `m` applied inside `ctm` (as pdf.js's Util.transform). */
const mul = (ctm: Matrix, m: Matrix): Matrix => [
  ctm[0] * m[0] + ctm[2] * m[1],
  ctm[1] * m[0] + ctm[3] * m[1],
  ctm[0] * m[2] + ctm[2] * m[3],
  ctm[1] * m[2] + ctm[3] * m[3],
  ctm[0] * m[4] + ctm[2] * m[5] + ctm[4],
  ctm[1] * m[4] + ctm[3] * m[5] + ctm[5],
];

/** The operator numbers this needs, as pdf.js names them (`pdfjs.OPS`). */
export interface Ops {
  save: number;
  restore: number;
  transform: number;
  paintImageXObject: number;
  paintInlineImageXObject?: number;
  /** A one-colour image (a scanned diagram is often one). */
  paintImageMaskXObject?: number;
  paintFormXObjectBegin: number;
  paintFormXObjectEnd: number;
}

/**
 * Where a page's images are drawn: an image fills the unit square of the coordinates in force when
 * it is painted, so its place is that square under the current transform.
 */
export function imageBoxes(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>, ops: Ops): Box[] {
  const out: Box[] = [];
  const stack: Matrix[] = [];
  let ctm: Matrix = IDENTITY;
  const asMatrix = (v: unknown): Matrix | null => (v && typeof v === "object" && "length" in v && (v as ArrayLike<unknown>).length >= 6 ? (Array.from(v as ArrayLike<number>).slice(0, 6).map(Number) as Matrix) : null);
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = (argsArray[i] ?? []) as unknown[];
    if (fn === ops.save) stack.push(ctm);
    else if (fn === ops.restore) ctm = stack.pop() ?? ctm;
    else if (fn === ops.transform) {
      const m = asMatrix(args);
      if (m) ctm = mul(ctm, m);
    } else if (fn === ops.paintFormXObjectBegin) {
      stack.push(ctm);
      const m = asMatrix(args[0]);
      if (m) ctm = mul(ctm, m);
    } else if (fn === ops.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    // (Images painted many times over as a pattern carry their places in their own arguments: tiles, not figures.)
    else if (fn === ops.paintImageXObject || fn === ops.paintInlineImageXObject || fn === ops.paintImageMaskXObject) {
      const xs = [ctm[4], ctm[0] + ctm[4], ctm[2] + ctm[4], ctm[0] + ctm[2] + ctm[4]];
      const ys = [ctm[5], ctm[1] + ctm[5], ctm[3] + ctm[5], ctm[1] + ctm[3] + ctm[5]];
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      const box = { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
      if ([box.x, box.y, box.w, box.h].every(Number.isFinite)) out.push(box);
    }
  }
  return out;
}

/** A page's text items gathered into lines (items on one baseline, left to right). */
export function textLines(items: readonly { str: string; x: number; y: number; w: number; h: number }[]): TextLine[] {
  const rows = new Map<number, { str: string; x: number; y: number; w: number; h: number }[]>();
  for (const it of items) {
    if (!it.str.trim()) continue;
    // Items within 2 units of a baseline are one line.
    const key = [...rows.keys()].find((k) => Math.abs(k - it.y) <= 2) ?? it.y;
    rows.set(key, [...(rows.get(key) ?? []), it]);
  }
  return [...rows.entries()]
    .map(([y, row]) => {
      row.sort((a, b) => a.x - b.x);
      const x = row[0]!.x;
      const right = Math.max(...row.map((r) => r.x + r.w));
      return { text: row.map((r) => r.str).join(" ").replace(/\s+/g, " ").trim(), x, y, w: right - x, h: Math.max(...row.map((r) => r.h), 6) };
    })
    .sort((a, b) => b.y - a.y);
}

/** "Figure 3", "Fig. 2.1", "Table 4", "Example 1.2", in the languages course material is mostly written in. */
const CAPTION = /^(?:[Ff]ig(?:ure|ura)?\.?|FIGURE|[Tt]able|TABLE|[Tt]abla|[Cc]hart|[Dd]iagram|[Ee]xample|EXAMPLE|[Ee]jemplo|[Ee]xhibit|[Pp]late|[Aa]bbildung|[Aa]bb\.|[Tt]ableau|[Ss]chéma)\s*(?:\d|[IVX]+\b)/;
/** A caption proper, not a sentence that begins "Figure 3 shows…": the number is followed by a colon, a full stop or a dash, or ends the line. */
const LABELLED = /^\S+\s*[\dIVX]+(?:[.\-–]\d+)*\s*(?:[:.–—-]|$)/;

const overlapX = (a: Box, b: Box) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
const union = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};
const near = (a: Box, b: Box, gap: number) => a.x - gap < b.x + b.w && b.x - gap < a.x + a.w && a.y - gap < b.y + b.h && b.y - gap < a.y + a.h;

/**
 * The figures of one page: its images (pieces of one picture joined; specks, rules and page
 * backgrounds left out), each with the caption under it (or just above it, as tables have), and
 * the drawn figures that only a caption marks.
 */
export function pageFigures(page: { width: number; height: number; images: readonly Box[]; lines: readonly TextLine[] }): FoundFigure[] {
  const area = page.width * page.height;
  // Join pieces of one picture, then drop what is too small to be one or covers the page.
  const boxes: Box[] = [];
  // (A background is put aside first: joined with what lies on it, it would swallow every picture on the page.)
  for (const b of page.images.filter((b) => b.w >= 12 && b.h >= 12 && b.w * b.h <= area * 0.92)) {
    let merged = b;
    for (let i = boxes.length - 1; i >= 0; i--) {
      if (near(boxes[i]!, merged, 6)) {
        merged = union(boxes[i]!, merged);
        boxes.splice(i, 1);
      }
    }
    boxes.push(merged);
  }
  const pictures = boxes.filter((b) => b.w >= 60 && b.h >= 45 && b.w * b.h <= area * 0.92);
  const captions = page.lines.filter((l) => CAPTION.test(l.text));
  const used = new Set<TextLine>();
  // The caption's own line and the one or two that continue it.
  const full = (c: TextLine) => {
    const rest: TextLine[] = [];
    for (const l of page.lines.filter((l) => l.y < c.y && Math.abs(l.x - c.x) <= 24)) {
      // Each the very next line down, set as tight as a caption's lines are; a paragraph after the caption starts further off.
      const prev = rest.at(-1) ?? c;
      if (rest.length === 2 || prev.y - l.y > c.h * 1.7 || CAPTION.test(l.text)) break;
      rest.push(l);
    }
    return [c, ...rest].map((l) => l.text).join(" ").slice(0, 300);
  };
  const out: FoundFigure[] = pictures.map((box) => {
    const under = captions.filter((c) => !used.has(c) && c.y + c.h <= box.y + 4 && box.y - (c.y + c.h) <= 90 && overlapX(box, c) > 0).sort((a, b) => b.y - a.y)[0];
    const over = captions.filter((c) => !used.has(c) && c.y >= box.y + box.h - 4 && c.y - (box.y + box.h) <= 40 && overlapX(box, c) > 0).sort((a, b) => a.y - b.y)[0];
    const caption = under ?? over;
    if (caption) used.add(caption);
    return { box, caption: caption ? full(caption) : "" };
  });
  // Figures drawn with lines have no image: the caption marks them. The figure is between the caption and
  // the nearest full line of running text above it (labels inside a figure are short lines).
  const widest = Math.max(0, ...page.lines.map((l) => l.w));
  const left = Math.min(...page.lines.map((l) => l.x), page.width * 0.1);
  const right = Math.max(...page.lines.map((l) => l.x + l.w), page.width * 0.9);
  for (const c of captions) {
    if (used.has(c) || !/^(?:fig|chart|diagram|abb|schéma)/i.test(c.text) || !LABELLED.test(c.text)) continue;
    const bottom = c.y + c.h + 3;
    const body = page.lines.filter((l) => l.y > bottom && l.w >= widest * 0.6 && !CAPTION.test(l.text)).sort((a, b) => a.y - b.y)[0];
    const top = body ? body.y - 4 : page.height - 36;
    const r = (v: number) => Math.round(v * 10) / 10;
    const box = { x: r(left), y: r(bottom), w: r(right - left), h: r(top - bottom) };
    if (box.h < 50 || box.h > page.height * 0.75) continue;
    // Not where an image was already found.
    if (out.some((f) => near(f.box, box, 0) && Math.min(f.box.y + f.box.h, box.y + box.h) - Math.max(f.box.y, box.y) > box.h * 0.3)) continue;
    out.push({ box, caption: full(c) });
  }
  return out;
}

export interface DocumentFigure {
  page: number;
  caption: string;
  width: number;
  height: number;
  contentType: "image/jpeg";
  /** The image, base64. */
  data: string;
}
export interface CourseDocument {
  pages: string[];
  figures: DocumentFigure[];
  /** Pages past the most a document keeps, left out. */
  cut?: number;
}

const MAX_PAGES = 800;
const MAX_PAGE_CHARS = 20_000;
const MAX_FIGURES = 200;

/**
 * Read a PDF whole: every page's text, and its figures as images. In the browser, with pdf.js
 * (its compatibility build, as for reading text). `onProgress` is told the page being read.
 */
export async function readCourseDocument(data: ArrayBuffer, onProgress?: (page: number, pages: number) => void): Promise<CourseDocument> {
  const [pdfjs, worker] = await Promise.all([import("pdfjs-dist/legacy/build/pdf.mjs"), import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data });
  const ops = pdfjs.OPS as unknown as Ops;
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    const repeats = new Map<string, number>();
    const found: { page: number; caption: string; width: number; height: number; data: string }[] = [];
    // A logo or a header picture is the same image on page after page: one whose image was seen before isn't a
    // figure (nor was the first of them), and doesn't take one of the document's places. By the image itself,
    // not where it sits: slides put different plots in the same spot.
    const seen = new Set<string>();
    const count = Math.min(doc.numPages, MAX_PAGES);
    // One canvas for the pages and one for the cuts, reused: a browser gives a page only so much canvas.
    const canvas = document.createElement("canvas");
    const cut = document.createElement("canvas");
    for (let n = 1; n <= count; n++) {
      onProgress?.(n, count);
      const page = await doc.getPage(n);
      try {
        const content = await page.getTextContent();
        // The text, as when a document is read for its text alone.
        let line = "";
        const lines: string[] = [];
        const items: { str: string; x: number; y: number; w: number; h: number }[] = [];
        for (const item of content.items) {
          if (!("str" in item)) continue;
          line += item.str;
          if (item.hasEOL) {
            lines.push(line.trimEnd());
            line = "";
          }
          const t = item.transform as number[];
          items.push({ str: item.str, x: t[4] ?? 0, y: t[5] ?? 0, w: item.width, h: item.height || Math.abs(t[3] ?? 0) });
        }
        if (line.trim()) lines.push(line.trimEnd());
        pages.push(lines.join("\n").replace(/[ \t]+\n/g, "\n").trim().slice(0, MAX_PAGE_CHARS));

        if (found.length >= MAX_FIGURES) continue;
        // A page whose figures can't be read still gives its text.
        try {
          const list = await page.getOperatorList();
          // (The page's own size: a rotated page's figures drawn with lines are placed less surely; its pictures are cut right.)
          const base = page.getViewport({ scale: 1 });
          const figures = pageFigures({ width: base.width, height: base.height, images: imageBoxes(list.fnArray, list.argsArray, ops), lines: textLines(items) });
          if (!figures.length) continue;
          // The page as it is drawn, at about 1400 pixels across; each figure is cut from it.
          const scale = Math.min(2.5, Math.max(1, 1400 / base.width));
          const viewport = page.getViewport({ scale });
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const ctx = canvas.getContext("2d");
          if (!ctx) continue;
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport, canvas } as never).promise;
          for (const f of figures) {
            if (found.length >= MAX_FIGURES) break;
            const [x1, y1] = viewport.convertToViewportPoint(f.box.x, f.box.y) as [number, number];
            const [x2, y2] = viewport.convertToViewportPoint(f.box.x + f.box.w, f.box.y + f.box.h) as [number, number];
            const x = Math.max(0, Math.floor(Math.min(x1, x2)) - 6);
            const y = Math.max(0, Math.floor(Math.min(y1, y2)) - 6);
            const w = Math.min(canvas.width - x, Math.ceil(Math.abs(x2 - x1)) + 12);
            const h = Math.min(canvas.height - y, Math.ceil(Math.abs(y2 - y1)) + 12);
            if (w < 40 || h < 40) continue;
            cut.width = w;
            cut.height = h;
            cut.getContext("2d")?.drawImage(canvas, x, y, w, h, 0, 0, w, h);
            const url = cut.toDataURL("image/jpeg", 0.86);
            const image = url.slice(url.indexOf(",") + 1);
            repeats.set(image, (repeats.get(image) ?? 0) + 1);
            if (seen.has(image)) continue;
            seen.add(image);
            found.push({ page: n, caption: f.caption, width: w, height: h, data: image });
          }
        } catch {
          // this page's figures are left out
        }
      } finally {
        page.cleanup();
      }
    }
    canvas.width = canvas.height = cut.width = cut.height = 0;
    return {
      pages,
      // (One seen again later wasn't a figure the first time either.)
      figures: found.filter((f) => repeats.get(f.data) === 1).map((f) => ({ ...f, contentType: "image/jpeg" as const })),
      ...(doc.numPages > count ? { cut: doc.numPages - count } : {}),
    };
  } finally {
    await task.destroy();
  }
}
