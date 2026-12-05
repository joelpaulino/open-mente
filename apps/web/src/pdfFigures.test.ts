import { describe, expect, it } from "vitest";
import { imageBoxes, pageFigures, textLines, type Ops } from "./pdfFigures.ts";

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

  it("doesn't take a sentence for a caption, or the paragraph after a caption for part of it", () => {
    const body = (text: string, y: number) => line(text, 72, y, 468);
    // A paragraph that begins "Figure 3 shows…" under a heading marks no figure.
    expect(pageFigures({ width: 612, height: 792, images: [], lines: [line("2.1 Results", 72, 700, 80), body("Figure 3 shows that the demand curve shifts to the right when income rises, as expected.", 640), body("More running text follows here across the whole column of the page.", 626)] })).toEqual([]);
    // Nor do words that merely start like one.
    expect(pageFigures({ width: 612, height: 792, images: [], lines: [body("Example in which the limit does not exist at the corner of the graph, shown here.", 640), body("Figure it out from the table in the appendix before reading on to the next part.", 600)] })).toEqual([]);
    // A caption's own second line is kept; the paragraph that starts further down isn't.
    const [found] = pageFigures({
      width: 612,
      height: 792,
      images: [{ x: 100, y: 400, w: 300, h: 200 }],
      lines: [line("Figure 5: Marginal cost and", 100, 384, 200), line("average cost curves.", 100, 372, 120), body("The next paragraph begins here and runs across the full width of the column.", 340)],
    });
    expect(found!.caption).toBe("Figure 5: Marginal cost and average cost curves.");
  });

  it("counts a one-colour image (a scanned diagram) as an image, and leaves tiled patterns out", () => {
    const ops = { ...OPS, paintImageMaskXObject: 7 };
    expect(imageBoxes([ops.transform, ops.paintImageMaskXObject, 99], [[120, 0, 0, 90, 10, 10], [{}], ["tile", 1, 1, [0, 0, 5, 5]]], ops)).toEqual([{ x: 10, y: 10, w: 120, h: 90 }]);
  });
});
