import { describe, expect, it } from "vitest";
import { boxKey, imageBoxes, pageFigures, repeated, textLines, type Ops } from "./pdfFigures.ts";

const OPS: Ops = { save: 1, restore: 2, transform: 3, paintImageXObject: 4, paintFormXObjectBegin: 5, paintFormXObjectEnd: 6 };
const line = (text: string, x: number, y: number, w: number) => ({ text, x, y, w, h: 10 });

describe("a course PDF's figures (D97)", () => {
  it("finds where a page's images are drawn, through the transforms in force", () => {
    // save; scale 200x150 at (72, 400); image; restore; a form moved by (10, 20) with a 50x50 image at (0, 0); an image after the restore.
    const fns = [OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore, OPS.paintFormXObjectBegin, OPS.transform, OPS.paintImageXObject, OPS.paintFormXObjectEnd, OPS.transform, OPS.paintImageXObject];
    const args = [[], [200, 0, 0, 150, 72, 400], ["img1", 800, 600], [], [[1, 0, 0, 1, 10, 20], null], [50, 0, 0, 50, 0, 0], ["img2"], [], [30, 0, 0, 30, 5, 5], ["img3"]];
    expect(imageBoxes(fns, args, OPS)).toEqual([
      { x: 72, y: 400, w: 200, h: 150 },
      { x: 10, y: 20, w: 50, h: 50 },
      { x: 5, y: 5, w: 30, h: 30 },
    ]);
    // An image drawn upside down (a negative scale) still has its place.
    expect(imageBoxes([OPS.transform, OPS.paintImageXObject], [[100, 0, 0, -80, 50, 300], ["i"]], OPS)).toEqual([{ x: 50, y: 220, w: 100, h: 80 }]);
  });

  it("gathers text items into lines", () => {
    const lines = textLines([
      { str: "Figure 2:", x: 72, y: 380, w: 45, h: 10 },
      { str: "A supply curve", x: 120, y: 381, w: 70, h: 10 },
      { str: " ", x: 0, y: 0, w: 0, h: 0 },
      { str: "Body text above.", x: 72, y: 600, w: 300, h: 10 },
    ]);
    expect(lines.map((l) => [l.text, l.x, l.w])).toEqual([["Body text above.", 72, 300], ["Figure 2: A supply curve", 72, 118]]);
  });

  it("takes a picture with the caption under it, joins its pieces, and leaves out specks and page backgrounds", () => {
    const found = pageFigures({
      width: 612,
      height: 792,
      images: [
        { x: 100, y: 400, w: 200, h: 150 }, // the picture, in two pieces
        { x: 302, y: 400, w: 150, h: 150 },
        { x: 20, y: 760, w: 20, h: 20 }, // a bullet
        { x: 0, y: 0, w: 612, h: 792 }, // the page's background
        { x: 72, y: 100, w: 400, h: 6 }, // a rule
      ],
      lines: [line("Figure 3: Demand shifts right when income rises.", 100, 380, 330), line("The curve moves outward.", 100, 366, 150), line("Unrelated text further down the page that is long.", 72, 200, 460)],
    });
    expect(found).toEqual([{ box: { x: 100, y: 400, w: 352, h: 150 }, caption: "Figure 3: Demand shifts right when income rises. The curve moves outward." }]);
  });

  it("finds a figure drawn with lines by its caption: between it and the running text above", () => {
    const body = (y: number) => line("A full line of running text that spans the whole column of the page, more or less.", 72, y, 468);
    const found = pageFigures({
      width: 612,
      height: 792,
      images: [],
      lines: [body(700), body(686), line("x", 180, 560, 6), line("price", 80, 600, 24), line("Figure 4.1: The equilibrium price.", 150, 480, 200), body(450), line("Table 2: Elasticities", 72, 300, 100)],
    });
    // From just above the caption to just under the last full line; a table's caption alone marks nothing.
    expect(found).toEqual([{ box: { x: 61.2, y: 493, w: 489.6, h: 189 }, caption: "Figure 4.1: The equilibrium price." }]);
  });

  it("leaves out what sits at the same place on page after page", () => {
    const logo = { x: 500, y: 740, w: 60, h: 30 };
    const again = repeated([
      { page: 1, box: logo },
      { page: 2, box: logo },
      { page: 3, box: { ...logo, x: 501 } },
      { page: 2, box: { x: 100, y: 300, w: 200, h: 200 } },
    ]);
    expect(again.has(boxKey(logo))).toBe(true);
    expect(again.has(boxKey({ x: 100, y: 300, w: 200, h: 200 }))).toBe(false);
  });
});
