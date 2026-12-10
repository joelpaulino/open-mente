import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { displayTex, FormulaText, InlineText, MathText, tableCells, unescapeTex } from "./MathText.tsx";

describe("a quoted passage (FormulaText)", () => {
  const shown = (t: string) => renderToStaticMarkup(<FormulaText text={t} />);
  it("draws its formulas and leaves everything else as it was selected", () => {
    const html = shown("power rule $\\frac{d}{dx}x^n = n x^{n-1}$");
    expect(html.startsWith("power rule <span class=\"math-inline\">")).toBe(true);
    expect(html).not.toContain("$");
    expect(shown("first\n$$x^2$$\nlast")).toContain("class=\"math-display\"");
  });
  it("is not read as Markdown: code, stars, hashes and list marks are the passage's own", () => {
    for (const own of ["x**2 + y**2", "def f(x):\n    return x * 2", "a *b* c", "# of users", "- 5 apples\n3) third", "| a | b |", "costs $5 and $10"]) expect(shown(own)).toBe(own.replace(/&/g, "&amp;"));
  });
});

describe("a concept's mastery criteria (InlineText)", () => {
  it("draws its formulas inside the line, and leaves plain criteria as written", () => {
    const html = renderToStaticMarkup(<p><InlineText text={"Estimates changes with $f(a+h) \\approx f(a) + f'(a)h$ and evaluates $(1 + r/n)^n \\to e^r$."} /></p>);
    expect(html).toContain("katex");
    expect(html).not.toContain("katex-error");
    expect(html).not.toContain("$");
    expect(html).not.toMatch(/<p>.*<p>/);
    expect(renderToStaticMarkup(<InlineText text="Explains why a limit exists" />)).toBe("Explains why a limit exists");
  });
});

describe("MathText", () => {
  it("draws cancelled terms (T2)", () => {
    for (const t of ["\\cancel{x}", "\\bcancel{x}", "\\xcancel{x}", "\\cancelto{0}{x}"]) {
      const html = renderToStaticMarkup(<MathText text={`so $${t}$`} />);
      expect(html).toContain("katex");
      expect(html).not.toContain("katex-error");
      // An unknown command is drawn in red as its name, without the error class.
      expect(html).not.toContain("#cc0000");
    }
  });
  it("keeps the punctuation after a formula on the formula's line", () => {
    const html = renderToStaticMarkup(<MathText text={"for any real $n$. Then ($x$), and \"$y$\"; but $z$ alone and $w$ - not a dash."} />);
    // The full stop, the bracket and comma, the quote and semicolon: each inside the same unbreakable run as its formula.
    expect(html.match(/<span class="math-keep">/g)).toHaveLength(3);
    expect(html).toMatch(/<span class="math-keep"><span class="math-inline">.*?<\/span>\.<\/span> Then \(/);
    expect(html).toMatch(/<\/span>\),<\/span> and/);
    expect(html).toMatch(/<\/span>&quot;;<\/span> but/);
    // Nothing after it, or a space first: the formula as it was.
    expect(html).toMatch(/but <span class="math-inline">/);
    expect(html).toContain("</span> - not a dash.");
    // A space left before the full stop is not shown; an ellipsis or a decimal after a formula is not taken for one.
    expect(renderToStaticMarkup(<MathText text={"for any real $n$ ."} />)).toMatch(/<\/span>\.<\/span><\/p>/);
    expect(renderToStaticMarkup(<MathText text={"so $x$ ... and $y$ .5"} />)).not.toContain("math-keep");
    // A mark set off by a space is taken only where it ends something: a ratio, a spaced ellipsis and ".NET" are left alone.
    for (const own of ["ratio $x$ : $y$", "$x$ := 5", "$x$ . . .", "is $x$ .NET"]) expect(renderToStaticMarkup(<MathText text={own} />)).not.toContain("math-keep");
    // A formula long enough to wrap still wraps (no line-wide keep): its full stop is set as the end of its last piece.
    const long = renderToStaticMarkup(<MathText text={"so $a + b = c$ . Then"} />);
    expect(long).not.toContain("math-keep");
    expect(long).toMatch(/c\.<\/annotation>/);
    expect(long).toMatch(/<span class="mord">\.<\/span><\/span><\/span><\/span><\/span> Then/);
    expect(long.split('class="katex-base"')).toHaveLength(4);
  });

  it("reads bold that holds italics, and both at once", () => {
    const html = renderToStaticMarkup(<MathText text={"**Step 3 (if you want to see *why* the rule works):**\nThen ***both*** and **a*b** and 2*x*y."} />);
    expect(html).toContain("<strong>Step 3 (if you want to see <em>why</em> the rule works):</strong>");
    expect(html).toContain("<strong><em>both</em></strong>");
    // A star that is a product stays a star, in bold or out of it.
    expect(html).toContain("<strong>a*b</strong> and 2*x*y.");
    expect(html).not.toContain("**");
  });
  it("leaves powers written with two stars alone, and ends bold where its italics end", () => {
    const plain = (t: string) => renderToStaticMarkup(<MathText text={t} />);
    for (const code of ["a**2 + 2*a*b + b**2", "x**2 * y**2", "x**2 - 2*x + 1 = (x - 1)**2", "In Python, 2**3 * 5 gives 40 and 3**2 gives 9."]) expect(plain(code)).toBe(`<div class="math-text "><p>${code}</p></div>`);
    expect(plain("**Step *one***")).toContain("<strong>Step <em>one</em></strong></p>");
    expect(plain("**a *b* c *d***")).toContain("<strong>a <em>b</em> c <em>d</em></strong></p>");
    expect(plain("**a** * **b**")).toContain("<strong>a</strong> * <strong>b</strong>");
  });
  it("gives up an unclosed bold on a line of formulas at once (a reply still arriving)", () => {
    const line = `**Step 1: multiply ${Array.from({ length: 40 }, (_, i) => `$a_{${i}}$`).join(" * ")}.`;
    const started = performance.now();
    const html = renderToStaticMarkup(<MathText text={line} />);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(html.match(/class="math-inline"/g)).toHaveLength(40);
    const italic = `*note ${Array.from({ length: 40 }, (_, i) => `$b_{${i}}$`).join(", ")}`;
    const again = performance.now();
    renderToStaticMarkup(<MathText text={italic} />);
    expect(performance.now() - again).toBeLessThan(1000);
  });
  it("takes a hash for a heading only where it is one", () => {
    const plain = (t: string) => renderToStaticMarkup(<MathText text={t} />);
    expect(plain("## Learning C#")).toContain(">Learning C#</p>");
    expect(plain("# of students = 30")).not.toContain("md-heading");
    expect(plain("# of apples")).not.toContain("md-heading");
    expect(plain("# Limits")).toContain("md-heading major");
    // A line of underscores is a blank to fill in, not a rule.
    expect(plain("Answer:\n________")).not.toContain("md-rule");
  });
  it("reads headings and rules written inside a text", () => {
    const html = renderToStaticMarkup(<MathText text={"## What \"multiply by the conjugate\" means\nFor $f(x) = \\sqrt{x}$, the quotient is\n\n### A *smaller* one ###\n\n---\n\nAfter the rule. #1 is not a heading, nor is a # in a line."} />);
    expect(html).toContain('<p class="md-heading major" role="heading" aria-level="5">What &quot;multiply by the conjugate&quot; means</p>');
    expect(html).toContain('<p class="md-heading" role="heading" aria-level="6">A <em>smaller</em> one</p>');
    expect(html).toContain('<hr class="md-rule"/>');
    expect(html).toContain("#1 is not a heading, nor is a # in a line.");
    expect(html).not.toContain("##");
    // A minus sign in front of maths is still not a rule, and a table's separator row is still a table's.
    expect(renderToStaticMarkup(<MathText text={"- 3x = 6\n- x = 2"} />)).not.toContain("md-rule");
    expect(renderToStaticMarkup(<MathText text={"| a | b |\n|---|---|\n| 1 | 2 |"} />)).toContain("md-table");
  });

  it("reads prices as text, not as a formula between two dollar signs", () => {
    const html = renderToStaticMarkup(<MathText text={"Grapes cost $2.40 per pound. You buy 3.5 pounds and pay with a \\$20 bill. Solve $x + 1 = 2$."} />);
    expect(html).toContain("Grapes cost $2.40 per pound. You buy 3.5 pounds and pay with a $20 bill. Solve ");
    expect(html.match(/class="math-inline"/g)).toHaveLength(1);
  });

  it("keeps prices apart in a table row and in bold", () => {
    expect(tableCells("| Apples | $5 | $10 |")).toEqual(["Apples", "$5", "$10"]);
    expect(tableCells("| $|x|$ | $2.40 | `a|b` |")).toEqual(["$|x|$", "$2.40", "`a|b`"]);
    expect(tableCells("|$5|$x$|")).toEqual(["$5", "$x$"]);
    expect(tableCells("| $\\|x\\|$ | norm |")).toEqual(["$|x|$", "norm"]);
    // A star that is a product sign doesn't end italics.
    const product = renderToStaticMarkup(<MathText text={"*Total: $5 * 2 = $10* and *was $5* now *only $6*"} />);
    expect(product).toContain("<em>Total: $5 * 2 = $10</em> and <em>was $5</em> now <em>only $6</em>");
    const html = renderToStaticMarkup(<MathText text={"**Sale: $5** and **only $6**, or **$x^*$ each**"} />);
    expect(html.match(/<strong>/g)).toHaveLength(3);
    expect(html).toContain("<strong>Sale: $5</strong> and <strong>only $6</strong>");
    expect(html.match(/class="math-inline"/g)).toHaveLength(1);
  });

  it("undoes a model's double escaping of commands, but keeps real line breaks", () => {
    expect(unescapeTex("\\\\lim_{x\\\\to a} f(x)")).toBe("\\lim_{x\\to a} f(x)");
    expect(unescapeTex("\\frac{1}{2}")).toBe("\\frac{1}{2}");
    expect(unescapeTex("a \\\\ b")).toBe("a \\\\ b");
    // Row breaks in real TeX stay: the formula has single-backslash commands.
    expect(unescapeTex("\\begin{aligned} x&=1\\\\y&=2\\end{aligned}")).toBe("\\begin{aligned} x&=1\\\\y&=2\\end{aligned}");
    expect(unescapeTex("\\begin{pmatrix} a & b \\\\c & d\\end{pmatrix}")).toContain("\\\\c");
  });

  it("a draw block is a drawing asked of the gateway, never shown as code (LR4)", () => {
    const html = renderToStaticMarkup(<MathText text={"How many?\n\n```draw\nten-frame 7\n```\n\nWrite it."} />);
    expect(html).not.toContain("ten-frame");
    expect(html).not.toContain("<pre>");
    expect(html).toContain("How many?");
    // Other fenced code is still code.
    expect(renderToStaticMarkup(<MathText text={"```python\nprint(1)\n```"} />)).toContain("<pre>");
  });

  it("a formula on its own line doesn't carry the sentence's punctuation (#123)", () => {
    // The full stop after a matrix read as a dot-product operator at the end.
    expect(displayTex("\\begin{bmatrix}17\\\\39\\end{bmatrix}.")).toBe("\\begin{bmatrix}17\\\\39\\end{bmatrix}");
    expect(displayTex("a_1b_1 + a_2b_2 + a_3b_3.")).toBe("a_1b_1 + a_2b_2 + a_3b_3");
    expect(displayTex("x = 1.5 \\,,")).toBe("x = 1.5 \\,");
    expect(displayTex("\\end{cases} ,")).toBe("\\end{cases}");
    // A spacing command at the end is not punctuation, a row break stays whole, and an ellipsis keeps its dots.
    for (const tex of ["x = 1 \\,", "\\int f(x)\\,dx\\;", "\\left\\{ x \\right.\\,", "1, 2, 3, ...", "x \\Bigr.", "\\text{etc.}"]) expect(displayTex(tex)).toBe(tex);
    expect(displayTex("a \\\\ .")).toBe("a \\\\");
    expect(displayTex("x_1, x_2, ...,")).toBe("x_1, x_2, ...");
    // A dot that belongs to the formula stays.
    expect(displayTex("\\left\\{ x \\right.")).toBe("\\left\\{ x \\right.");
    expect(displayTex("a \\cdot b")).toBe("a \\cdot b");
    expect(displayTex("1, 2, \\ldots")).toBe("1, 2, \\ldots");
    const html = renderToStaticMarkup(<MathText text={"Then:\n\n$$\\begin{bmatrix}1\\\\2\\end{bmatrix}.$$\n\nDone."} />);
    expect(html).toContain("math-display");
    expect(html).not.toContain('<span class="mord">.</span>');
    // Inside a sentence, a formula is left as written.
    expect(renderToStaticMarkup(<MathText text={"So $x = 1.$ here"} />)).toContain("1.");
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
    const md = ["1. **What did she change?** The caffeine concentration.", "   This is the **independent variable**.", "2. **Null hypothesis**: *There is no difference in heart rate.*", "3. Replication: 10 per group."].join("\n");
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

  it("never mistakes maths for formatting", () => {
    const r = (md: string) => renderToStaticMarkup(<MathText text={md} />);
    // A minus sign at the start of a line stays a minus sign.
    expect(r("2x - 3x = 6\n- 3x = 6\n- x = 2")).not.toContain("<li>");
    expect(r("2x - 3x = 6\n- 3x = 6\n- x = 2")).toContain("- 3x = 6");
    expect(r("The answer is\n- 5")).toContain("- 5");
    // Products written with stars keep their stars.
    for (const m of ["2*x*y", "f*g*h", "area = 2*3 and 4*5 = 20"]) {
      expect(r(m)).not.toContain("<em>");
      expect(r(m)).toContain(m);
    }
    // A wrapped sentence that starts with a number isn't a list.
    expect(r("We get x =\n2. Then substitute.")).toContain("2. Then substitute.");
    expect(r("Rome fell in\n476. Then came…")).not.toContain("<ol");
    // An absolute value over a rule isn't a table; a table doesn't swallow the note after it.
    expect(r("|x| < 3\n---\nNext part")).not.toContain("<table");
    const after = r("| a | b |\n|---|---|\n| 1 | 2 |\nNote: |x| is abs");
    expect((after.match(/<tr>/g) ?? []).length).toBe(2);
    expect(after).toContain("Note: |x| is abs");
    // A price isn't a formula; a row wider than the header keeps its cells.
    expect(tableCells("| cost $5 | 2 |")).toEqual(["cost $5", "2"]);
    expect((r("| a | b |\n|---|---|\n| 1 | 2 | 3 |").match(/<td>/g) ?? []).length).toBe(3);
    // A paragraph after a list is its own paragraph; a list that starts at 3 says so.
    expect(r("1. one\n2. two\nSo the answer is 3.")).toContain("<p>So the answer is 3.</p>");
    expect(r("3. third\n4. fourth")).toContain('start="3"');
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
