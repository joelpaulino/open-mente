import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { statePath } from "../../state/db.ts";
import { Store } from "../../state/store.ts";
import { hasProgramming, mathPack, shownInPractice } from "./pack.ts";

let home: string;
let store: Store;
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "om-class-"));
  store = new Store(statePath(home));
  store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [] });
});
afterAll(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

const goal = (statement: string) => store.createGoal({ kind: "competence", statement, weeklyHours: 2, targetLevel: "working", mode: "relaxed", language: "en" });

describe("programming problems in mathematics are decided per concept (CK9)", () => {
  // Joel's case: a quant goal whose roadmap has Python concepts, and a calculus part with some of its own.
  const chainRule = { title: "Chain rule, implicit and logarithmic differentiation", masteryCriteria: "Differentiates composite and implicit functions." };
  const integration = { title: "Numerical integration in Python", masteryCriteria: "Implements the trapezoid and Simpson rules in NumPy and compares their errors." };

  it("a pure-math concept gets none, whatever else its class and the goals it is part of teach", () => {
    const quant = goal("I want to become a Junior Quantitative Analyst");
    store.setSource(quant.id, "syllabus", "Programme", "Weekly labs: implement each method in Python.");
    store.addConcept(quant.id, { title: "Backtesting strategies", pack: "programming", masteryCriteria: "Builds a vectorized backtest." });
    const calculus = goal("Calculus (single- and multivariable)");
    store.addConcept(calculus.id, { title: integration.title, pack: "math", masteryCriteria: integration.masteryCriteria });
    expect(hasProgramming(chainRule)).toBe(false);
    expect(mathPack.typesFor!(calculus, chainRule as never)).toEqual(["numeric", "expression", "choice"]);
  });

  it("a concept about programming gets them", () => {
    expect(hasProgramming(integration)).toBe(true);
    expect(mathPack.typesFor!(goal("Calculus"), integration as never)).toContain("code");
  });

  it("comes off worksheets made before: back to practice, which doesn't show it either", () => {
    const g = goal("Calculus with a worksheet");
    const pure = store.addConcept(g.id, { title: chainRule.title, pack: "math", masteryCriteria: chainRule.masteryCriteria });
    const python = store.addConcept(g.id, { title: integration.title, pack: "math", masteryCriteria: integration.masteryCriteria });
    const item = (concept: string, type: string) => store.addItem(concept, "math", type, { prompt: `${type} on ${concept}` }, 1, "test");
    const keep = [item(pure, "numeric"), item(python, "code")];
    const code = item(pure, "code");
    const sheet = store.createWorksheet(g.id, "Friday", [...keep, code], 3);
    expect(store.pruneWorksheets(shownInPractice)).toBe(1);
    expect(store.worksheet(sheet.id).itemIds).toEqual(keep);
    // Fewer asked for, not fewer that passed the checker.
    expect(store.worksheet(sheet.id).asked).toBe(2);
    expect(store.worksheetItemIds(pure).has(code)).toBe(false);
    expect(store.pruneWorksheets(shownInPractice)).toBe(0);
  });

  it("leaves a worksheet alone once it is started or saved as a PDF: its numbering is the paper's", () => {
    const g = goal("Calculus, printed");
    const pure = store.addConcept(g.id, { title: chainRule.title, pack: "math", masteryCriteria: chainRule.masteryCriteria });
    const item = (type: string) => store.addItem(pure, "math", type, { prompt: `${type} ${Math.random()}` }, 1, "test");
    const started = store.createWorksheet(g.id, "Started", [item("numeric"), item("code")], 2);
    store.recordAttempt(started.itemIds[0]!, { kind: "answer", response: "4", correct: true, score: 1, feedback: null });
    const printed = store.createWorksheet(g.id, "Printed", [item("numeric"), item("code")], 2);
    expect(store.pruneWorksheets(shownInPractice, (w) => w.code !== printed.code)).toBe(0);
    expect(store.worksheet(started.id).itemIds).toHaveLength(2);
    expect(store.worksheet(printed.id).itemIds).toHaveLength(2);
  });

  it("isn't read into a calculus concept's own wording, but is into code (review)", () => {
    for (const m of ["Writes the derivative of composite functions in Leibniz notation.", "Writes inverse functions in terms of x.", "Writes polynomial functions in factored form.", "Implements the chain rule for functions in several variables.", "Writes linear functions in slope-intercept form.", "Writes the equation of a line in point-slope form.", "Sketches Julia sets."])
      expect(hasProgramming({ title: "Chain rule", masteryCriteria: m }), m).toBe(false);
    for (const m of ["Writes functions in Python that differentiate numerically.", "Implements Newton's method in code.", "Writes a script that plots the error.", "Checks the result with NumPy.", "Uses scipy.optimize.minimize to confirm the optimum."])
      expect(hasProgramming({ title: "Optimisation", masteryCriteria: m }), m).toBe(true);
  });

  it("isn't read into linear programming, an IB program or Morse code", () => {
    for (const title of ["Linear programming and the simplex method", "Dynamic programming", "Coding theory", "Morse code and modular arithmetic", "IB program: functions"])
      expect(hasProgramming({ title, masteryCriteria: "Solves problems." }), title).toBe(false);
  });
});
