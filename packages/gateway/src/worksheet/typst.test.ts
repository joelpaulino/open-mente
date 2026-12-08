import { beforeAll, describe, expect, it } from "vitest";
import { cleanSvg, drawAll, loadMath, SHEET_FORMULAS, type DrawMath } from "./math.ts";
import { compileTypst, worksheetPdf } from "./pdf.ts";
import { markdownToTypst, sheetToTypst, typstString, type Sheet } from "./typst.ts";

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

/** A stand-in for the renderer: every formula "drawn" as a fixed picture, so the layout around it can be read. */
const fake: DrawMath = (tex) => ({ svg: `<svg data-tex=${JSON.stringify(tex)}/>`, height: 1.2, depth: 0.3 });

let draw: DrawMath;
beforeAll(async () => {
  draw = await loadMath();
}, 60_000);

/** What is left of Typst source once every string value is taken out: the only part the compiler reads as markup or code. */
const outsideStrings = (source: string): string => source.replace(/"(?:[^"\\]|\\.)*"/g, '""');

describe("text into Typst (D103, WS2)", () => {
  it("puts plain text in as a string value, never as markup or code", () => {
    expect(typstString('say "hi" \\ there\nnext')).toBe('"say \\"hi\\" \\\\ there\\nnext"');
    const hostile = "#let x = 1; #import \"evil\"; [link] @ref <tag> = heading \\ $";
    const out = markdownToTypst(hostile);
    // One string literal: every # $ [ @ < of the text is inside its quotes.
    expect(out).toBe(`#${typstString(hostile)}`);
  });

  it("keeps bold, italic, inline code, lists and fenced code; a formula is a picture set on the line", () => {
    expect(markdownToTypst("A **new term** and *stress* and `code`.")).toBe('#"A "#strong[#"new term"]#" and "#emph[#"stress"]#" and "#raw("code")#"."');
    expect(markdownToTypst("- one\n- two")).toBe('#list([#"one"], [#"two"])');
    // Bold may hold italics: a single star inside it is not its end.
    expect(markdownToTypst("**Step 3 (to see *why*):**")).toBe('#strong[#"Step 3 (to see "#emph[#"why"]#"):"]');
    expect(markdownToTypst("**Step *one***")).toBe('#strong[#"Step "#emph[#"one"]]');
    expect(markdownToTypst("a**2 + 2*a*b + b**2")).toBe('#"a**2 + 2*a*b + b**2"');
    // Prices are text, not a formula between two dollar signs; "\$" is a dollar sign.
    expect(markdownToTypst("Grapes cost $2.40 per pound and you pay with a \\$20 bill. Solve $x$.", { draw: fake })).toBe(`#"Grapes cost $2.40 per pound and you pay with a $20 bill. Solve "#box(baseline: 0.3em, image(bytes(${typstString('<svg data-tex="x"/>')}), format: "svg", height: 1.2em))#"."`);
    expect(markdownToTypst("1. first\n2. second")).toBe('#enum([#"first"], [#"second"])');
    expect(markdownToTypst("Run it:\n\n```python\nprint(1)\n```")).toBe('#"Run it:"\n\n#raw(block: true, lang: "python", "print(1)")');
    // In a line: a box on the baseline. On its own: centred. A fraction in a line is drawn at full size.
    expect(markdownToTypst("Is $x > 0$?", { draw: fake })).toBe(`#"Is "#box(baseline: 0.3em, image(bytes(${typstString('<svg data-tex="x > 0"/>')}), format: "svg", height: 1.2em))#"?"`);
    expect(markdownToTypst("$$x^2 + 1$$", { draw: fake })).toBe(`#align(center, image(bytes(${typstString('<svg data-tex="x^2 + 1"/>')}), format: "svg", height: 1.2em))`);
    expect(markdownToTypst("Half is $\\frac{1}{2}$.", { draw: fake })).toContain(typstString('<svg data-tex="\\\\displaystyle \\\\frac{1}{2}"/>'));
    // Not drawn (no renderer, or one that couldn't draw it): shown as typed.
    expect(markdownToTypst("Half is $\\frac{1}{2}$.")).toBe('#"Half is "#raw("\\\\frac{1}{2}")#"."');
    expect(markdownToTypst("Half is $\\frac{1}{2}$.", { draw: () => null })).toBe('#"Half is "#raw("\\\\frac{1}{2}")#"."');
  });

  it("reads underscores and stars as the app does: identifiers keep theirs, a product is not italics", () => {
    for (const text of ["snake_case_name and other_name", "a_1 and b_2", "5 * x_1 + 3 * x_2", "a*b*c", "2 * 3 * 4", "__init__"]) {
      expect(markdownToTypst(text), text).toBe(`#${typstString(text)}`);
    }
  });

  it("lays out each kind of problem with room to answer, and never puts an answer on the question pages", () => {
    const src = sheetToTypst(SHEET, { draw: fake });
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

describe("drawing formulas (math.ts)", () => {
  it("draws school mathematics, including what a converter to Typst math couldn't", () => {
    for (const tex of [
      "\\frac{3}{5}", "x^2 + \\sqrt{y}", "\\sqrt[3]{x}", "3 \\times 4 \\div 2", "90^\\circ", "\\mathrm{H_2O}", "\\text{speed in m/s}", "5\\% \\text{ of } \\$20",
      "f(x) = \\begin{cases} x + 2 & x < 1 \\\\ 5 - x & x \\ge 1 \\end{cases}", "\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}", "\\lim_{x \\to 1^+} f(x)", "\\sum_{i=1}^n i", "\\int_0^1 x\\,dx",
      // Refused or broken by the first design:
      "\\boxed{42}", "\\begin{array}{r} 12 \\\\ +\\,7 \\\\ \\hline 19 \\end{array}", "a\\!b", "\\begin{matrix} a & b \\end{matrix}", "\\enclose{longdiv}{12}", "\\big( x \\big)", "\\textbf{Answer}", "a \\\\ b",
    ]) {
      const drawn = draw(tex, false);
      expect(drawn, tex).not.toBeNull();
      expect(drawn!.svg.startsWith("<svg"), tex).toBe(true);
      expect(drawn!.height, tex).toBeGreaterThan(0);
      expect(drawn!.depth, tex).toBeGreaterThanOrEqual(0);
      // Shapes only: nothing that points outside the drawing or carries markup.
      expect(drawn!.svg, tex).not.toMatch(/<(image|foreignObject|script|a|use|style)\b|href\s*=/i);
    }
  });

  it("draws the rule under a column sum (its thickness is a web page's style sheet's, written onto it here)", () => {
    const sum = draw("\\begin{array}{r} 12 \\\\ +\\,7 \\\\ \\hline 19 \\end{array}", true)!;
    expect(sum.svg).toMatch(/<line[^>]*stroke-width="70"/);
    expect(sum.svg).not.toContain("mjx-solid");
  });

  it("gives up at once on what it can't read or what would take long: no drawing, never a hang", () => {
    const chain = (cmd: string, n: number) => `${cmd.repeat(n)} x`;
    const nested = (n: number) => "\\sqrt{".repeat(n) + "x" + "}".repeat(n);
    const t = Date.now();
    for (const tex of ["\\frac{1}{", "\\unknownmacro{3}", chain("\\hat", 40), chain("\\hat", 99), chain("\\mathrm", 30), chain("\\bar", 60), nested(300), "\\def\\a{\\a\\a}\\a", "x".repeat(5000), "", "   "]) {
      expect(draw(tex, false), tex.slice(0, 30)).toBeNull();
    }
    // Deep but honest nesting is drawn, quickly.
    expect(draw(nested(8), false)).not.toBeNull();
    expect(draw("\\hat{\\hat{x}}", false)).not.toBeNull();
    // And one it gave up on doesn't spoil the next.
    expect(draw("\\frac{1}{2}", false)).not.toBeNull();
    expect(Date.now() - t).toBeLessThan(3000);
  });
});

describe("what a model wrote can't become code (reviews of #181)", () => {
  // Formulas and texts that, in the first two designs, read files, ran code or broke out of the formula into markup.
  const ATTACKS = [
    'What is $\\text{x" std.read("package.json") "y}$?',
    'What is $\\operatorname{x") std.read("package.json") op("y}$?',
    'What is $\\text{x" std.eval("read(\\"/etc/hosts\\")") "y}$?',
    'What is $\\text{x" \\\\\\\\\\#read("package.json") "y}$?',
    "Find $a \\\\$ of the $\\text{#range(100000).map(i => range(100000).map(j => j).len()).len()}$ thing $b \\\\$ ok",
    "Find $a \\\\$ of the $\\text{#import `@preview/example:0.1.0`.text: add; #add(1,1)}$ thing $b \\\\$ ok",
    "Find $a \\\\$ of the $\\text{#read(`/etc/hosts`.text)}$ thing $b \\\\$ ok",
    "$$a \\\\$$ then $$\\text{#panic(1)}$$ then $$b \\\\$$",
    "$\\read(\\text{/etc/passwd})$ and $\\std.read(x)$ and $\\image(\\text{/etc/passwd})$",
    "Only a backslash: $\\$ and $\\\\$ and $ \\ $ end",
  ];

  it("whatever it holds, the document reads it only as string values: no formula, markup or code of its making", () => {
    for (const text of ATTACKS) {
      for (const d of [draw, undefined]) {
        const out = markdownToTypst(text, { draw: d });
        const live = outsideStrings(out);
        // No math is ever opened, and outside the strings there is only what the app itself writes.
        expect(live, text).not.toContain("$");
        expect(live, text).toMatch(/^(?:#""|#raw\(""\)|#(?:box|align)\([a-z0-9:., ()-]*image\(bytes\(""\), format: "", height: [\d.]+em\)\)|\s)*$/);
      }
    }
  });

  it("a sheet made of them comes out quickly and its code never runs", async () => {
    const items = ATTACKS.map((text) => ({ type: "numeric", prompt: text, options: [text], events: [text], passage: text, key: text }));
    const t = Date.now();
    const { pdf } = await worksheetPdf({ ...SHEET, title: ATTACKS[4]!, items });
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    // The loop in them would never end, and the page-filling one would add pages: neither happened.
    expect(Date.now() - t).toBeLessThan(10_000);
    const plain = await worksheetPdf({ ...SHEET, title: "x", items: items.map((i) => ({ ...i, prompt: "A prompt of ordinary words.", options: ["one"], events: ["one"], passage: "words", key: "words" })) });
    expect(pdf.length).toBeLessThan(plain.pdf.length * 6);
  });

  it("and behind that, the compiler is shut in an empty folder", async () => {
    // (Documents of the app's own writing, to try the wall itself.)
    await expect(compileTypst('#read("package.json")')).rejects.toThrow();
    await expect(compileTypst('#read("/etc/hosts")')).rejects.toThrow();
    await expect(compileTypst('#read("../package.json")')).rejects.toThrow();
    expect((await compileTypst("ok")).subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("the worksheet's PDF", () => {
  it("is typeset by the compiler: a PDF comes out for every band and every kind of problem", async () => {
    for (const band of ["k2", "35", "68", "912", null] as const) {
      const { pdf, plainMath } = await worksheetPdf({ ...SHEET, band });
      expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
      expect(pdf.length).toBeGreaterThan(5000);
      expect(plainMath).toBe(false);
    }
  });

  it("comes out whatever the text holds: other scripts, markup characters, formulas that can't be read", async () => {
    const odd: Sheet = {
      ...SHEET,
      language: "es",
      items: [
        { type: "numeric", prompt: "¿Cuánto es? 日本語 한국어 हिन्दी العربية #let x = 1 [a] @b <c> \\ $", key: "$" },
        { type: "numeric", prompt: "Unbalanced: $\\frac{1}{$ and unknown: $\\notacommand{3}$ and empty: $$ $$ and text in a formula: $\\text{日本語 x}$.", key: "$\\sqrt{$" },
        { type: "choice", prompt: "Pick.", options: ["#strong", "`", "**"], key: "9" },
      ],
    };
    const { pdf, plainMath } = await worksheetPdf(odd);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(plainMath).toBe(false);
  });
});

describe("the renderer itself is given untrusted formulas (third review of #181)", () => {
  /** Every element and attribute name in a drawing. */
  const names = (svg: string) => ({
    elements: [...new Set([...svg.matchAll(/<([A-Za-z:][\w:.-]*)/g)].map((m) => m[1]!))].sort(),
    attributes: [...new Set([...svg.matchAll(/\s([A-Za-z:][\w:.-]*)="/g)].map((m) => m[1]!))].sort(),
  });
  const ALLOWED_ELEMENTS = ["ellipse", "g", "line", "path", "rect", "svg", "text"];

  it("refuses the constructs that misbehaved, at once: markup of the formula's own, lasting definitions, unbounded loops", () => {
    const t = Date.now();
    for (const tex of [
      // Writes attributes of its choosing into the drawing (an extra shape, a style sheet, a filter).
      "\\mmlToken{mi}[style='a:b\"></g><rect x=\"0\" y=\"-442\" width=\"572\" height=\"453\" fill=\"red\"/><g id=\"b']{x}",
      "\\mmlToken{mi}[fontfamily='x\"><rect/><g a=\"']{x}",
      "\\mmlToken{mi}[id=\"<\"]{x}",
      // Changes how every later formula draws, until the gateway restarts.
      "\\DeclareMathOperator{\\frac}{PWNED}\\DeclareMathOperator{\\sin}{EVIL}x",
      "\\DeclareMathOperator*{\\frac}{PWNED}x",
      // (A command's name ends where its letters do: these are \label, \tag and \ref with one character after them.)
      "x = 1 \\label1",
      "x + y = 5 \\tag1",
      "x \\ref1",
      // Time that quadruples with every two levels.
      "\\xrightarrow{".repeat(20) + "x" + "}".repeat(20),
      // Draws its argument twice: nested, the work doubles at each level (and the memory with it).
      "\\pmb{".repeat(30) + "x" + "}".repeat(30),
      "\\pmb{x}",
      // Loops as many times as the number it is given.
      "\\begin{alignat}{99999999}x\\end{alignat}",
      "\\begin{alignedat}{3000000}x\\end{alignedat}",
    ]) {
      expect(draw(tex, false), tex.slice(0, 40)).toBeNull();
    }
    expect(Date.now() - t).toBeLessThan(500);
    // What a worksheet has no use for is left out and the formula drawn: equation numbers and labels.
    const plainSvg = draw("x + y = 5", true)!.svg;
    expect(draw("x + y = 5 \\tag{1}", true)?.svg).toBe(plainSvg);
    expect(draw("x + y = 5 \\label{eq:a} \\nonumber", true)?.svg).toBe(plainSvg);
    // An arrow with words over it is drawn (a reaction, a function), a few to a formula.
    expect(draw("\\mathrm{CaCO_3} \\xrightarrow{\\Delta} \\mathrm{CaO} + \\mathrm{CO_2}", false)).not.toBeNull();
    expect(draw("x \\xrightarrow{f} y \\xrightarrow{g} z", false)).not.toBeNull();
    expect(draw("a \\xrightarrow{1} b \\xrightarrow{2} c \\xrightarrow{3} d \\xrightarrow{4} e", false)).toBeNull();
    // Ordinary numbers in braces are no reason to refuse a formula.
    for (const tex of ["2 * {125} = 250", "\\begin{cases} {100} - x & x < 1 \\\\ 0 & x \\ge 1 \\end{cases}", "\\begin{matrix}{120} & 3 \\end{matrix}"]) expect(draw(tex, false), tex).not.toBeNull();
    // And nothing of them is left behind: the formulas they tried to redefine draw as they always did.
    const frac = draw("\\frac{1}{2} + \\sin x", false)!;
    expect(frac).not.toBeNull();
    expect(names(frac.svg).elements.every((e) => ALLOWED_ELEMENTS.includes(e))).toBe(true);
    expect(frac.svg).not.toContain("<text");
  });

  it("writes the drawing out itself: only a drawing's elements and attributes, every value escaped", () => {
    for (const tex of ["\\frac{3}{5}", "\\begin{array}{r} 12 \\\\ +\\,7 \\\\ \\hline 19 \\end{array}", "\\boxed{42}", "\\enclose{longdiv}{12}", "\\cancel{x}", "\\sqrt[3]{x}", "\\text{日本語 \\& <b> \"q\" 'a'}", "\\overline{AB}", "f(x) = \\begin{cases} 1 & x < 1 \\\\ 0 & x \\ge 1 \\end{cases}"]) {
      const drawn = draw(tex, false);
      expect(drawn, tex).not.toBeNull();
      const { svg } = drawn!;
      const found = names(svg);
      expect(found.elements.filter((e) => !ALLOWED_ELEMENTS.includes(e)), tex).toEqual([]);
      // No style, class, id, link, filter, event or data attribute survives.
      expect(found.attributes.filter((a) => /^(style|class|id|href|xlink:href|filter|mask|clip-path|font-family|on\w+|data-.*)$/.test(a)), tex).toEqual([]);
      expect(svg, tex).not.toMatch(/url\(|<!|<\?|&(?!(amp|lt|gt|quot|apos);)/);
    }
    // Text that isn't a formula's own shapes is escaped, and only a little of it is taken.
    expect(draw("\\text{日<b> \\& \"q\"}", false)!.svg).not.toMatch(/<b>|& |"q"/);
    expect(draw(`\\text{${"字".repeat(200)}}`, false)).toBeNull();
    expect(draw(`\\text{${"字".repeat(20)}}`, false)).not.toBeNull();
  });

  it("a tree that carries what it shouldn't comes out without it", () => {
    type N = { kind: string; attributes?: Record<string, string>; children?: N[]; value?: string };
    const tree = {
      kind: (n: unknown) => (n as N).kind,
      childNodes: (n: unknown) => (n as N).children ?? [],
      allAttributes: (n: unknown) => Object.entries((n as N).attributes ?? {}).map(([name, value]) => ({ name, value })),
      value: (n: unknown) => (n as N).value ?? "",
    };
    const el = (kind: string, attributes: Record<string, string> = {}, children: N[] = []): N => ({ kind, attributes, children });
    const root = el("mjx-container", {}, [
      el("svg", { xmlns: "http://www.w3.org/2000/svg", width: "2ex", height: "3ex", viewBox: "0 -800 900 1200", style: "vertical-align: -0.5ex; background: url(file:///etc/hosts)", onload: "x()" }, [
        el("g", { stroke: "currentColor", fill: "url(#f)", transform: "scale(1,-1)", filter: "url(#f)", id: "a" }, [
          el("path", { d: "M0 0L10 10Z", style: 'a:b"><rect/>' }),
          el("path", { d: 'M0 0"/><image href="file:///etc/hosts"/>' }),
          el("filter", { id: "f" }, [el("feTurbulence")]),
          el("svg:style", {}, [{ kind: "#text", value: "path{fill:red}" }]),
          el("image", { href: "file:///etc/hosts" }),
          el("a", { href: "https://example.com" }, [el("rect", { x: "0", y: "0", width: "10", height: "10" })]),
          el("text", { "font-family": 'x"><rect/>', "font-size": "884px" }, [{ kind: "#text", value: '</text><image href="x"/> & "' }]),
        ]),
      ]),
    ]);
    const clean = cleanSvg(tree, root)!;
    expect(clean).toMatchObject({ height: 3, below: -0.5 });
    expect(clean.svg).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="2ex" height="3ex" viewBox="0 -800 900 1200"><g stroke="currentColor" transform="scale(1,-1)"><path d="M0 0L10 10Z"></path><path></path><text font-size="884px">&lt;/text&gt;&lt;image href=&quot;x&quot;/&gt; &amp; &quot;</text></g></svg>',
    );
    // An error box where the formula should be: no drawing.
    expect(cleanSvg(tree, el("mjx-container", {}, [el("svg", { xmlns: "http://www.w3.org/2000/svg", height: "3ex", viewBox: "0 0 1 1" }, [el("g", { "data-mml-node": "merror" })])]))).toBeNull();
    expect(cleanSvg(tree, el("mjx-container", {}, []))).toBeNull();
    // Its size must be on the drawing itself, not on one nested inside it.
    expect(cleanSvg(tree, el("mjx-container", {}, [el("svg", { xmlns: "http://www.w3.org/2000/svg", height: "3ex" }, [el("svg", { viewBox: "0 0 1 1" })])]))).toBeNull();
    // Nested deeper than a formula's drawing ever is: refused (the compiler's reader fails hard on very deep ones).
    let deep: N = el("path", { d: "M0 0" });
    for (let i = 0; i < 400; i++) deep = el("g", {}, [deep]);
    expect(cleanSvg(tree, el("mjx-container", {}, [el("svg", { xmlns: "http://www.w3.org/2000/svg", height: "3ex", viewBox: "0 0 1 1" }, [deep])]))).toBeNull();
    // The only things taken from a style or a data attribute: a stroke's thickness, and that a table's frame is an outline.
    const styled = cleanSvg(tree, el("mjx-container", {}, [el("svg", { xmlns: "http://www.w3.org/2000/svg", height: "3ex", viewBox: "0 0 1 1" }, [el("path", { d: "M0 0L1 1", style: "stroke-width: 67; fill: url(#x)" }), el("rect", { "data-frame": "true", x: "0", y: "0", width: "9", height: "9", class: "mjx-solid" }), { kind: "#text", value: "a￾b￿\uD800c" }])]))!;
    expect(styled.svg).toBe('<svg xmlns="http://www.w3.org/2000/svg" height="3ex" viewBox="0 0 1 1"><path d="M0 0L1 1" stroke-width="67"></path><rect fill="none" x="0" y="0" width="9" height="9" stroke-width="70"></rect>abc</svg>');
  });

  it("keeps what a school drawing needs: the long-division sign, a framed table as an outline, text the compiler can read", async () => {
    expect(draw("5\\enclose{longdiv}{125}", false)!.svg).toMatch(/<path[^>]*stroke-width="\d+/);
    const table = draw("\\begin{array}{|c|c|} \\hline 1 & 2 \\\\ \\hline 3 & 4 \\\\ \\hline \\end{array}", false)!.svg;
    expect(table).toMatch(/<rect[^>]*fill="none"/);
    // Characters a document can't hold are left out of a formula's text, so the sheet is still typeset with its formulas drawn.
    const { pdf, plainMath } = await worksheetPdf({ ...SHEET, items: [{ type: "numeric", prompt: "Odd: $\\text{a￾b￿}$ and fine: $\\frac{1}{2}$.", key: "1" }] });
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(plainMath).toBe(false);
  });

  it("draws a sheet's formulas in a worker that is stopped when its time is up, and made anew each time", async () => {
    const drawn = await drawAll([{ tex: "\\frac{1}{2}", display: false }, { tex: "\\frac{1}{", display: false }, { tex: "x^2", display: true }, { tex: "\\frac{1}{2}", display: false }]);
    expect(drawn.map((d) => !!d)).toEqual([true, false, true, true]);
    expect(drawn[0]!.svg.startsWith("<svg")).toBe(true);
    // Out of time before anything was drawn: the sheet still comes out, with its formulas as typed.
    const t = Date.now();
    const none = await drawAll([{ tex: "\\frac{1}{2}", display: false }], 1);
    expect(none).toEqual([null]);
    expect(Date.now() - t).toBeLessThan(3000);
    const { pdf, plainMath } = await worksheetPdf(SHEET, (asked) => drawAll(asked, 1));
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(plainMath).toBe(false);
    // The gateway watches its own memory while the worker draws: past the growth it allows, the drawing is stopped.
    // (Loading the renderer alone grows it by more than a megabyte, so this limit stops it before anything is drawn.)
    const many = Array.from({ length: 200 }, (_, i) => ({ tex: `\\frac{${i}}{${i + 1}} + \\sqrt{x_{${i}}}`, display: false }));
    const stopped = await drawAll(many, 60_000, 1024 * 1024);
    expect(stopped.filter(Boolean).length).toBeLessThan(many.length);
    // No more than a sheet's worth is drawn.
    expect((await drawAll(Array.from({ length: SHEET_FORMULAS + 5 }, (_, i) => ({ tex: `x_{${i}}`, display: false })))).filter(Boolean)).toHaveLength(SHEET_FORMULAS);
  }, 120_000);
});
