import { describe, expect, it } from "vitest";
import { formulaPiece, insertAt } from "./WorkedAnswer.tsx";

describe("putting a formula or a symbol into a worked answer", () => {
  it("goes where the caret was, or replaces what was selected", () => {
    expect(insertAt("so x = ", "$\\frac{1}{2}$", 7, 7)).toEqual({ text: "so x = $\\frac{1}{2}$", caret: 20 });
    expect(insertAt("a to b", "→", 2, 4)).toEqual({ text: "a → b", caret: 3 });
    // A caret past the end (the text changed since) is the end.
    expect(insertAt("ab", "×", 9, 9)).toEqual({ text: "ab×", caret: 3 });
  });

  it("keeps a formula apart from the text on either side, and from the next formula", () => {
    expect(formulaPiece("x^2", "", "")).toBe("$x^2$ ");
    expect(formulaPiece("x^2", "so ", " is")).toBe("$x^2$");
    expect(formulaPiece("b", "$a$", "")).toBe(" $b$ ");
    expect(formulaPiece("3 + 4 =", "so", "7")).toBe(" $3 + 4 =$ ");
  });

  it("leaves out a slot left empty in the editor, and an empty formula altogether", () => {
    expect(formulaPiece("\\frac{1}{\\placeholder{}}", "", "")).toBe("$\\frac{1}{}$ ");
    expect(formulaPiece("\\placeholder{}", "x", "y")).toBe("");
    expect(formulaPiece("  ", "", "")).toBe("");
  });

  it("writes the editor's cancels-to as the page draws it (T2)", () => {
    // How the editor writes back a struck term with an arrow and a value raised.
    const struck = (x: string) => `\\enclose{updiagonalarrow updiagonalstrike}[shadow="none",solid currentColor]{${x}}`;
    expect(formulaPiece(`vt+${struck("at^2")}^0`, "", "")).toBe("$vt+\\cancelto{0}{at^2}$ ");
    expect(formulaPiece(`${struck("x")}^{-1}`, "", "")).toBe("$\\cancelto{-1}{x}$ ");
    // A subscript on the struck term (written before the value) stays on the term.
    expect(formulaPiece(`${struck("x")}_{1}^{0}`, "", "")).toBe("$\\cancelto{0}{x_{1}}$ ");
    expect(formulaPiece(`${struck("x")}_1`, "", "")).toBe("$\\cancel{x_{1}}$ ");
    // With no value given, a plain cancel.
    expect(formulaPiece(`${struck("x")}^{\\placeholder{}}`, "", "")).toBe("$\\cancel{x}$ ");
    expect(formulaPiece("\\cancel{x}+\\bcancel{y}", "", "")).toBe("$\\cancel{x}+\\bcancel{y}$ ");
  });
});
