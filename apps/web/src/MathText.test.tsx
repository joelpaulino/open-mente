import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MathText, unescapeTex } from "./MathText.tsx";

describe("MathText", () => {
  it("undoes a model's double escaping of commands, but keeps real line breaks", () => {
    expect(unescapeTex("\\\\lim_{x\\\\to a} f(x)")).toBe("\\lim_{x\\to a} f(x)");
    expect(unescapeTex("\\frac{1}{2}")).toBe("\\frac{1}{2}");
    expect(unescapeTex("a \\\\ b")).toBe("a \\\\ b");
    // Row breaks in real TeX stay: the formula has single-backslash commands.
    expect(unescapeTex("\\begin{aligned} x&=1\\\\y&=2\\end{aligned}")).toBe("\\begin{aligned} x&=1\\\\y&=2\\end{aligned}");
    expect(unescapeTex("\\begin{pmatrix} a & b \\\\c & d\\end{pmatrix}")).toContain("\\\\c");
  });

  it("renders math inside bold, and doesn't show the dollar signs", () => {
    const html = renderToStaticMarkup(<MathText text={"1. **What does $\\\\lim_{x\\\\to a} f(x) = L$ mean?** Say it."} />);
    expect(html).toContain("<strong>What does <span class=\"math-inline\">");
    expect(html).toContain("katex");
    expect(html).not.toContain("$");
    expect(html).not.toContain("katex-error");
  });

  it("keeps bold whose math holds a star", () => {
    const html = renderToStaticMarkup(<MathText text={"**Minimize $x^*$** now"} />);
    expect(html).toContain("<strong>Minimize <span class=\"math-inline\">");
    expect(html).not.toContain("**");
  });
});
