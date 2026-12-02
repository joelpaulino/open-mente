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
});
