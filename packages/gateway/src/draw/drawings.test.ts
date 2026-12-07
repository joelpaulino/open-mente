import { describe, expect, it } from "vitest";
import { compileTypst } from "../worksheet/pdf.ts";
import { markdownToTypst } from "../worksheet/typst.ts";
import { drawingSvg, drawingsIn, parseDrawing } from "./drawings.ts";

describe("drawings made by code (LR4, D101)", () => {
  it("reads a name and its numbers", () => {
    expect(parseDrawing("ten-frame 7")).toEqual({ kind: "ten-frame", count: 7 });
    expect(parseDrawing("  Ten-Frame   14 ")).toEqual({ kind: "ten-frame", count: 14 });
    expect(parseDrawing("number-line 0 10 3 7")).toEqual({ kind: "number-line", from: 0, to: 10, marks: [3, 7] });
    expect(parseDrawing("number-line -5 5")).toEqual({ kind: "number-line", from: -5, to: 5, marks: [] });
    expect(parseDrawing("fraction-bars 3/4, 2/3")).toEqual({ kind: "fraction-bars", fractions: [{ n: 3, d: 4 }, { n: 2, d: 3 }] });
    expect(parseDrawing("hundred-chart 5 10 15 5")).toEqual({ kind: "hundred-chart", marked: [5, 10, 15] });
    expect(parseDrawing("hundred-chart")).toEqual({ kind: "hundred-chart", marked: [] });
    expect(parseDrawing("algebra-tiles 1 3 -2")).toEqual({ kind: "algebra-tiles", squares: 1, xs: 3, units: -2 });
  });

  it("leaves out what it can't draw exactly", () => {
    for (const line of [
      "",
      "pie-chart 3",
      "ten-frame",
      "ten-frame 21",
      "ten-frame -1",
      "ten-frame seven",
      "ten-frame 7 8",
      "ten-frame 7.5",
      "number-line 10 0",
      "number-line 0 5000",
      "number-line 0 1000",
      `hundred-chart ${"7 ".repeat(250)}`,
      "number-line 0 10 11",
      "number-line 0 10 1 2 3 4 5 6 7 8 9 10 0",
      "fraction-bars 5/4",
      "fraction-bars 1/0",
      "fraction-bars 1/13",
      "fraction-bars 1/2 1/3 1/4 1/5 1/6",
      "fraction-bars 0.5",
      "hundred-chart 0",
      "hundred-chart 101",
      "algebra-tiles 0 0 0",
      "algebra-tiles 5 0 0",
      "algebra-tiles 1 2",
      'ten-frame 7"/><script>alert(1)</script>',
      "ten-frame 7 <svg onload=x>",
      "ten-frame 99999999999999999999",
      "ten-frame 1e1",
      "ten-frame 0x7",
    ])
      expect(parseDrawing(line), line).toBeNull();
  });

  it("draws from the numbers alone: a picture with nothing in it but shapes and numbers", () => {
    const all = ["ten-frame 0", "ten-frame 7", "ten-frame 20", "number-line 0 10 3 7", "number-line -20 20", "number-line 0 900 250", "number-line -999 999 -998 -997 5", "fraction-bars 3/4 2/3 0/1 12/12", "hundred-chart 5 10 15", "algebra-tiles 4 8 12", "algebra-tiles -2 -3 -5", "algebra-tiles 0 0 1"];
    for (const line of all) {
      const d = drawingSvg(parseDrawing(line)!);
      expect(d.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ')).toBe(true);
      // Only the elements and attributes the drawings are built from; no script, link, style, image or handler.
      expect([...new Set([...d.svg.matchAll(/<([a-z]+)/g)].map((m) => m[1]))].every((t) => ["svg", "rect", "circle", "line", "path", "text"].includes(t!)), line).toBe(true);
      expect(/\son[a-z]+=|href|style=|url\(|<!|&/i.test(d.svg), line).toBe(false);
      expect(d.svg).not.toMatch(/NaN|undefined|Infinity/);
      expect(d.width).toBeGreaterThan(40);
      expect(d.width).toBeLessThanOrEqual(760); // (on paper it is at most 460pt wide, inside a page's text width)
      expect(d.height).toBeGreaterThan(40);
      expect(d.alt.length).toBeGreaterThan(10);
    }
    expect((drawingSvg(parseDrawing("ten-frame 7")!).svg.match(/<circle/g) ?? []).length).toBe(7);
    expect((drawingSvg(parseDrawing("ten-frame 14")!).svg.match(/<circle/g) ?? []).length).toBe(14);
    expect(drawingSvg(parseDrawing("ten-frame 14")!).alt).toBe("A ten-frame with 14 counters: one full frame of ten and 4 more.");
    expect(drawingSvg(parseDrawing("number-line 0 10 7 3")!).alt).toBe("A number line from 0 to 10, with 3, 7 marked.");
    expect(drawingSvg(parseDrawing("fraction-bars 3/4")!).alt).toBe("Fraction bars: 3 of 4 equal parts shaded.");
    expect(drawingSvg(parseDrawing("algebra-tiles 1 3 -2")!).alt).toBe("Algebra tiles: 1 x-squared tile, 3 x tiles, 2 negative unit tiles.");
  });

  it("a number line's numbers never touch, whatever its ends", () => {
    for (const line of ["number-line 0 10", "number-line -20 20", "number-line 100 200", "number-line -999 -899", "number-line -999 999", "number-line 3 47", "number-line 0 999", "number-line 990 999"]) {
      const svg = drawingSvg(parseDrawing(line)!).svg;
      const labels = [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)" font-size="13"[^>]*>(-?\d+)<\/text>/g)].map((m) => ({ x: Number(m[1]), chars: m[3]!.length }));
      expect(labels.length, line).toBeGreaterThanOrEqual(2);
      expect(labels.length, line).toBeLessThanOrEqual(21);
      for (let i = 1; i < labels.length; i++) expect(labels[i]!.x - labels[i - 1]!.x, line).toBeGreaterThanOrEqual(((labels[i]!.chars + labels[i - 1]!.chars) / 2) * 7.5);
    }
    // Marks next to each other: the second's number is set a line higher.
    const ys = [...drawingSvg(parseDrawing("number-line 0 100 50 51")!).svg.matchAll(/y="([\d.]+)" font-size="14"/g)].map((m) => Number(m[1]));
    expect(new Set(ys).size).toBe(2);
  });

  it("a block gives its drawings in order, at most four, without the lines that aren't drawings", () => {
    expect(drawingsIn("ten-frame 3\nnot a drawing\nfraction-bars 1/2").map((d) => d.alt)).toEqual(["A ten-frame with 3 counters.", "Fraction bars: 1 of 2 equal parts shaded."]);
    expect(drawingsIn(Array.from({ length: 9 }, (_, i) => `ten-frame ${i}`).join("\n"))).toHaveLength(4);
    expect(drawingsIn("#read(\"/etc/passwd\")")).toEqual([]);
    expect(drawingsIn("ten-frame 1\nten-frame 2\nten-frame 3", 2)).toHaveLength(2);
    expect(drawingsIn("ten-frame 1", 0)).toEqual([]);
  });

  it("on paper a draw block is its pictures, and nothing of the block's text reaches the page", async () => {
    const typst = markdownToTypst('How many counters?\n\n```draw\nten-frame 7\n#read("/etc/passwd")\n```\n\nWrite the number.');
    expect(typst).toContain("#image(bytes(");
    expect(typst).not.toContain("passwd");
    expect(typst).not.toContain("ten-frame 7");
    expect((typst.match(/#image\(/g) ?? []).length).toBe(1);
    // A block with no drawing in it is left out, not shown as code.
    expect(markdownToTypst("Look.\n\n```draw\npie 3\n```\n\nDone.")).not.toMatch(/raw|pie/);
    // Spaces after the language, as the screen also reads it.
    expect(markdownToTypst("```draw  \nten-frame 7\n```")).toMatch(/^#image\(/);
    // A text has at most four drawings, however many blocks it has: the rest are left out.
    const many = markdownToTypst(Array.from({ length: 300 }, () => "```draw\nhundred-chart 1 2\nhundred-chart 3 4\n```").join("\n"));
    expect((many.match(/#image\(/g) ?? []).length).toBe(4);
    expect(many.length).toBeLessThan(150_000);
    // Other fenced code is still code.
    expect(markdownToTypst("```python\nprint(1)\n```")).toContain("#raw(");
    const pdf = await compileTypst(typst);
    expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe("%PDF-");
  });
});
