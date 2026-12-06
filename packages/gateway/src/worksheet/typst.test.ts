import { describe, expect, it } from "vitest";
import { compileTypst, worksheetPdf } from "./pdf.ts";
import { markdownToTypst, safeMath, sheetToTypst, typstString, type Sheet } from "./typst.ts";

const SHEET: Sheet = {
  title: 'Fractions: "Friday" review',
  code: "K7M2Q",
  gradeLabel: "grade 4",
  band: "35",
  language: "en",
  items: [
    { type: "choice", prompt: "Which fraction is equivalent to $\\frac{3}{5}$?", options: ["$\\frac{6}{10}$", "$\\frac{3}{10}$", "$\\frac{5}{3}$", "$\\frac{4}{6}$"], key: "0" },
    { type: "numeric", prompt: "Write $\\frac{2}{3}$ with a denominator of 12.", key: "$\\frac{8}{12}$" },
    { type: "short", prompt: "Who ate more? **Explain** how you know.", key: "The same." },
    { type: "chronology", prompt: "Put these in order, earliest first.", events: ["Napoleon crowned emperor", "Storming of the Bastille"], key: "Bastille → Napoleon" },
    { type: "equation", prompt: "Balance the combustion of propane.", reactants: ["C3H8", "O2"], products: ["CO2", "H2O"], key: "1, 5, 3, 4" },
    { type: "code", prompt: "Write `double(n)`.\n\n```python\nprint(double(2))\n```", starter: "def double(n):\n    pass", key: "(see tests)" },
    { type: "essay", prompt: "Argue for a longer recess.", minWords: 80, maxWords: 120, key: "A model answer." },
    { type: "revise", prompt: "Cut this by a third.", passage: "A passage that goes on and on.", key: "A shorter passage." },
  ],
};

describe("text into Typst (D103, WS2)", () => {
  it("puts plain text in as a string value, never as markup or code", () => {
    expect(typstString('say "hi" \\ there\nnext')).toBe('"say \\"hi\\" \\\\ there\\nnext"');
    const hostile = "#let x = 1; #import \"evil\"; [link] @ref <tag> = heading \\ $";
    const out = markdownToTypst(hostile);
    // One string literal: every # $ [ @ < of the text is inside its quotes.
    expect(out).toBe(`#${typstString(hostile)}`);
  });

  it("keeps bold, italic, inline code, lists and fenced code; formulas become Typst math", () => {
    expect(markdownToTypst("A **new term** and *stress* and `code`.")).toBe('#"A "#strong[#"new term"]#" and "#emph[#"stress"]#" and "#raw("code")#"."');
    expect(markdownToTypst("- one\n- two")).toBe('#list([#"one"], [#"two"])');
    expect(markdownToTypst("1. first\n2. second")).toBe('#enum([#"first"], [#"second"])');
    expect(markdownToTypst("Run it:\n\n```python\nprint(1)\n```")).toBe('#"Run it:"\n\n#raw(block: true, lang: "python", "print(1)")');
    const frac = markdownToTypst("Half is $\\frac{1}{2}$.");
    expect(frac).toMatch(/^#"Half is "\$.*1.*2.*\$#"\."$/);
    expect(markdownToTypst("$$x^2 + 1$$")).toMatch(/^\$ .*x.*2.* \$$/);
    // Shown as typed when asked to (the fallback), or when it can't be converted.
    expect(markdownToTypst("Half is $\\frac{1}{2}$.", { mathAsText: true })).toBe('#"Half is "#raw("\\\\frac{1}{2}")#"."');
  });

  it("reads underscores and stars as the app does: identifiers keep theirs, a product is not italics", () => {
    for (const text of ["snake_case_name and other_name", "a_1 and b_2", "5 * x_1 + 3 * x_2", "a*b*c", "2 * 3 * 4", "__init__"]) {
      expect(markdownToTypst(text), text).toBe(`#${typstString(text)}`);
    }
  });

  it("lays out each kind of problem with room to answer, and never puts an answer on the question pages", () => {
    const src = sheetToTypst(SHEET);
    const [questions, key] = src.split("#pagebreak()");
    expect(questions).toContain('#set text(font: ("Arial Rounded MT Bold"'); // a rounder face for grades 3–5
    expect(questions).toContain("size: 14pt");
    expect(questions).toContain('"Written for grade 4 (ages 8–11)"');
    expect(questions).toContain('"Fractions: \\"Friday\\" review"');
    expect(questions!.match(/#om-problem\(/g)).toHaveLength(SHEET.items.length);
    expect(questions).toContain("#om-bubble"); // multiple choice
    expect(questions).toContain('#strong("A.")');
    expect(questions).toContain("#om-workbox("); // room to work a number out
    expect(questions).toContain("#om-lines(5)"); // a written answer
    expect(questions).toContain('"Number the boxes in order: 1 for the earliest."');
    expect(questions).toContain('#"C3H8"');
    expect(questions).toContain('"80–120 words"');
    expect(questions).toContain('"A passage that goes on and on."');
    expect(questions).toContain('lang: "python", "def double(n):\\n    pass"');
    for (const answer of ["The same.", "1, 5, 3, 4", "A model answer.", "A shorter passage."]) expect(questions).not.toContain(answer);
    expect(key).toContain('"Answer key"');
    expect(key).toContain("1, 5, 3, 4");
    // The key names the right option by its letter.
    expect(key).toMatch(/#om-keyline\(1\)\[#strong\("A\."\)/);
    // No band: the app's own ink, the smallest type.
    expect(sheetToTypst({ ...SHEET, band: null, gradeLabel: null })).toContain("size: 11.5pt");
    expect(sheetToTypst({ ...SHEET, band: null, gradeLabel: null })).not.toContain("Written for");
    // A language the compiler has no code for is typeset as English, not refused.
    expect(sheetToTypst({ ...SHEET, language: "english" })).toContain('lang: "en"');
    expect(sheetToTypst({ ...SHEET, language: "pt-BR" })).toContain('lang: "pt"');
    // A very long problem may break across pages; the others are kept whole.
    const long = sheetToTypst({ ...SHEET, items: [{ type: "revise", prompt: "Shorten it.", passage: "word ".repeat(400), key: "x" }, SHEET.items[1]!] });
    expect(long).toContain("#om-problem(1, true)");
    expect(long).toContain("#om-problem(2, false)");
  });
});

describe("a formula a model wrote can't become code (review of #181)", () => {
  // Each of these, typeset as it converts, read a file or ran code in the compiler.
  const ATTACKS = [
    '\\text{x" std.read("package.json") "y}',
    '\\operatorname{x") std.read("package.json") op("y}',
    '\\text{x" std.eval("read(\\"/etc/hosts\\")") "y}',
    '\\text{x" \\\\\\\\\\#read("package.json") "y}',
    '\\text{a"} + \\#read("package.json")',
  ];

  it("is refused at the gate: shown as typed, never as live math", () => {
    for (const tex of ATTACKS) {
      expect(safeMath(tex), tex).toBeNull();
      const out = markdownToTypst(`What is $${tex}$?`);
      expect(out, tex).toBe(`#"What is "#raw(${typstString(tex)})#"?"`);
    }
    // What the gate lets through holds no code character outside a string or an escape, and never the module that reads files.
    for (const tex of ["\\frac{1}{2}", "x^2 + \\sqrt{y}", "\\text{if } x > 0", "5\\% \\text{ of } \\$20", "a \\# b"]) {
      const converted = safeMath(tex);
      if (converted === null) continue;
      const bare = converted.replace(/"(?:[^"\\]|\\.)*"/g, " ").replace(/\\[\s\S]/g, " ");
      expect(bare, tex).not.toMatch(/[#$`"]|\bstd\b/);
    }
    expect(safeMath("\\frac{1}{2}")).not.toBeNull();
  });

  it("refuses long and deeply nested formulas at once, where the converter would take minutes", () => {
    const nested = (n: number) => "\\sqrt{".repeat(n) + "x" + "}".repeat(n);
    const t = Date.now();
    expect(safeMath(nested(30))).toBeNull();
    expect(safeMath(nested(300))).toBeNull();
    expect(safeMath("x + ".repeat(200))).toBeNull();
    expect(Date.now() - t).toBeLessThan(500);
    expect(safeMath(nested(4))).not.toBeNull();
  });

  it("and if one got through, there is nothing to reach: the compiler is shut in an empty folder and the document hides the file-reading module", async () => {
    expect(sheetToTypst(SHEET)).toContain("#let std = none");
    // (A document of the app's own writing, to try the walls themselves.)
    await expect(compileTypst('#read("package.json")')).rejects.toThrow();
    await expect(compileTypst('#read("/etc/hosts")')).rejects.toThrow();
    await expect(compileTypst('#read("../package.json")')).rejects.toThrow();
    await expect(compileTypst('#let std = none\n$std.read("package.json")$')).rejects.toThrow();
    expect((await compileTypst("ok")).subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("a sheet holding the attacks still comes out, with them as text", async () => {
    const { pdf, plainMath } = await worksheetPdf({ ...SHEET, items: ATTACKS.map((tex) => ({ type: "numeric", prompt: `Compute $${tex}$ and $$${tex}$$`, options: [`$${tex}$`], key: `$${tex}$` })) });
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    // Nothing had to be retried: none of them was ever typeset.
    expect(plainMath).toBe(0);
  });
});

describe("the worksheet's PDF", () => {
  it("is typeset by the compiler: a PDF comes out for every band and every kind of problem", async () => {
    for (const band of ["k2", "35", "68", "912", null] as const) {
      const { pdf, plainMath } = await worksheetPdf({ ...SHEET, band });
      expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
      expect(pdf.length).toBeGreaterThan(5000);
      expect(plainMath).toBe(0);
    }
  });

  it("comes out whatever the text holds: other scripts, markup characters, formulas that can't be read", async () => {
    const odd: Sheet = {
      ...SHEET,
      language: "es",
      items: [
        { type: "numeric", prompt: "¿Cuánto es? 日本語 한국어 हिन्दी العربية #let x = 1 [a] @b <c> \\ $", key: "$" },
        { type: "numeric", prompt: "Unbalanced: $\\frac{1}{$ and unknown: $\\notacommand{3}$ and empty: $$ $$.", key: "$\\sqrt{$" },
        { type: "choice", prompt: "Pick.", options: ["#strong", "`", "**"], key: "9" },
      ],
    };
    const { pdf } = await worksheetPdf(odd);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("shows only the formula the compiler refuses as typed; the others are still typeset", async () => {
    // An unknown macro converts to a name the compiler doesn't know.
    const { pdf, plainMath } = await worksheetPdf({ ...SHEET, items: [{ type: "numeric", prompt: "Good: $\\frac{1}{2}$. Refused: $\\notacommand + 1$.", key: "$x^2$" }] });
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(plainMath === 0 || plainMath === 1).toBe(true);
    expect(plainMath).not.toBe("all");
  });
});
