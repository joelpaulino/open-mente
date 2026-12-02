import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MathText, tableCells, unescapeTex } from "./MathText.tsx";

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

  it("renders Markdown tables, with formatting and math in the cells", () => {
    const md = ["Pick the right graph type:", "| Your IV is... | Use | Example |", "|---|---|---|", "| Categories (groups) | **Bar graph** | Fertilizer vs. no fertilizer |", "| A distance $|x - a|$ | **Line graph** | Height on days 0, 5 |", "After the table."].join("\n");
    const html = renderToStaticMarkup(<MathText text={md} />);
    expect(html).toContain("<table");
    expect(html).toContain("<th>Your IV is...</th>");
    expect(html).toContain("<td><strong>Bar graph</strong></td>");
    expect((html.match(/<tr>/g) ?? []).length).toBe(3);
    expect(html).toContain("katex"); // the |x - a| formula stayed one cell
    expect(html).toContain("<p>Pick the right graph type:</p>");
    expect(html).toContain("<p>After the table.</p>");
    expect(html).not.toContain("|---|");
  });

  it("leaves a line with a pipe alone when it isn't a table", () => {
    const html = renderToStaticMarkup(<MathText text={"Use a | b to mean or.\nNext line."} />);
    expect(html).not.toContain("<table");
    expect(tableCells("| a \\| b | `x|y` |")).toEqual(["a | b", "`x|y`"]);
  });

  it("renders numbered and bulleted lists as lists, and *italics*", () => {
    const md = ["1. **What did she change?** The caffeine concentration.", "This is the **independent variable**.", "2. **Null hypothesis**: *There is no difference in heart rate.*", "3. Replication: 10 per group."].join("\n");
    const html = renderToStaticMarkup(<MathText text={md} />);
    expect((html.match(/<li>/g) ?? []).length).toBe(3);
    expect(html).toContain("<ol");
    expect(html).toContain("<li><strong>What did she change?</strong> The caffeine concentration.<br/>This is the <strong>independent variable</strong>.</li>");
    expect(html).toContain("<em>There is no difference in heart rate.</em>");
    expect(html).not.toContain("1. ");
    const bullets = renderToStaticMarkup(<MathText text={"Remember:\n- one thing\n- another, $x^*$ included"} />);
    expect(bullets).toContain("<ul");
    expect((bullets.match(/<li>/g) ?? []).length).toBe(2);
    // A lone star or a product isn't italics.
    expect(renderToStaticMarkup(<MathText text={"2 * 3 * 4 and a * b"} />)).not.toContain("<em>");
  });

  it("renders a table whose header cells are formulas", () => {
    const md = ["| $x_i$ | $x_i - \\bar{x}$ | $(x_i - \\bar{x})^2$ |", "|---|---|---|", "| 10 | −2 | 4 |", "| 12 | 0 | 0 |"].join("\n");
    const html = renderToStaticMarkup(<MathText text={md} />);
    expect((html.match(/<th>/g) ?? []).length).toBe(3);
    expect((html.match(/<td>/g) ?? []).length).toBe(6);
    expect(html).not.toContain("katex-error");
  });

  it("keeps bold whose math holds a star", () => {
    const html = renderToStaticMarkup(<MathText text={"**Minimize $x^*$** now"} />);
    expect(html).toContain("<strong>Minimize <span class=\"math-inline\">");
    expect(html).not.toContain("**");
  });
});
