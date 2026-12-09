import { convertLatexToAsciiMath } from "mathlive";
import { describe, expect, it } from "vitest";
import { latexToAnswer } from "./mathAnswer.ts";

const conv = (latex: string) => latexToAnswer(latex, (l) => convertLatexToAsciiMath(l));

describe("editor LaTeX → checker text", () => {
  it("keeps what the checker already reads", () => {
    expect(conv("\\frac{3}{4}")).toBe("(3)/(4)");
    expect(conv("2x\\cos(x^2)")).toBe("2x cos (x^2)");
    expect(conv("2\\sqrt{2}")).toBe("2sqrt(2)");
    expect(conv("\\frac{\\pi}{2}")).toBe("(pi)/(2)");
    expect(conv("e^{2x}")).toBe("e^(2x)");
    expect(conv("3\\cdot 4")).toBe("3 * 4");
    expect(conv("")).toBe("");
  });

  it("rewrites what it wouldn't read", () => {
    expect(conv("\\sqrt[3]{x+1}")).toBe("(x+1)^(1/(3))");
    expect(conv("|x-1|")).toBe("Abs(x-1)");
    expect(conv("\\operatorname{arctan}(x)")).toBe("arctan (x)");
    expect(conv("\\begin{pmatrix}1&2\\\\3&\\frac{1}{2}\\end{pmatrix}")).toBe("[[1,2],[3,(1)/(2)]]");
    expect(conv("\\begin{bmatrix}x\\\\y\\end{bmatrix}")).toBe("[[x],[y]]");
  });

  it("reads what learners write in the editor the way it looks", () => {
    // Mixed numbers are sums; a digit before a fraction with a letter, or after a power, stays a product.
    expect(conv("2\\frac{1}{3}")).toBe("(2+(1)/(3))");
    expect(conv("-2\\frac{1}{3}")).toBe("-(2+(1)/(3))");
    expect(conv("2\\frac{x}{3}")).toBe("2(x)/(3)");
    expect(conv("x^2\\frac{1}{3}")).not.toContain("+");
    // Function powers, inverses and log bases.
    expect(conv("\\sin^2 x")).toBe("(sin(x))^(2)");
    expect(conv("\\cos^{2}(x+1)")).toBe("(cos(x+1))^(2)");
    expect(conv("\\sin^{-1}(x)")).toBe("asin(x)");
    expect(conv("\\log_2(8)")).toBe("log(8, 2)");
    expect(conv("\\log_{2}8")).toBe("log(8, 2)");
    // Degrees compare as the number; ± can't pass as a single value.
    expect(conv("90^\\circ")).toBe("90");
    expect(conv("\\pm2")).not.toBe("+-2");
    expect(conv("\\pm2")).toContain("±");
  });

  it("reads cancelled terms for their value (T2)", () => {
    // A slash, backslash or cross through a term marks it; the term is still there, in brackets.
    expect(conv("\\frac{\\cancel{x}y}{\\cancel{x}}")).toBe("((x)y)/((x))");
    expect(conv("2\\bcancel{x+1}")).toBe("2(x+1)");
    expect(conv("\\xcancel{3}-3")).toBe("(3)-3");
    // An arrow to a value is the value: the term goes to 0.
    expect(conv("v t+\\cancelto{0}{a t^2}")).toBe("v t+(0)");
    expect(conv("\\cancel{\\bcancel{x}}")).toBe("((x))");
  });
});
