import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { computeMastery } from "../state/mastery.ts";
import { Store } from "../state/store.ts";
import { Verifier } from "../verify/verifier.ts";
import { answerText, gradeChoice, keyCheckOnlyChoices, shuffleChoice, verifyChoice, type ChoiceItem } from "./choice.ts";
import { MathItemSchema } from "./math/items.ts";
import { mathPack } from "./math/pack.ts";
import { programmingPack, ProgrammingItemSchema } from "./programming/pack.ts";
import { practicePack } from "./registry.ts";
import type { PackContext } from "./types.ts";
import { writingPack, WritingItemSchema } from "./writing/pack.ts";

// The checker takes a while to start when the whole suite runs at once.
vi.setConfig({ testTimeout: 180_000 });

let verifier: Verifier;
let ctx: PackContext;
beforeAll(() => {
  verifier = new Verifier();
  ctx = { verifier } as unknown as PackContext;
});
afterAll(async () => {
  await verifier.close();
});

const rest = { solution: "Because.", hints: [], difficulty: 1 };
const FRACTION = {
  type: "choice",
  prompt: "Simplify $6/8$.",
  options: ["$3/4$", "$4/3$", "$1/4$", "$3/8$"],
  values: ["3/4", "4/3", "1/4", "3/8"],
  correct: 0,
  mistakes: [null, "This turns the fraction upside down.", "This subtracts instead of dividing.", "This halves only the top."],
  check: "Rational(6, 8)",
  ...rest,
};
const mathChoice = (over: Record<string, unknown> = {}) => MathItemSchema.parse({ ...FRACTION, ...over });
const reasonOf = (r: { item: unknown } | { reason: string }) => ("reason" in r ? r.reason : null);

describe("multiple choice: shared rules (D102)", () => {
  const item: ChoiceItem = { type: "choice", prompt: "?", options: ["a", "b", "c", "d"], correct: 1, mistakes: ["A-mistake", null, "C-mistake", "D-mistake"] };

  it("shuffles the options and keeps the key and each mistake with its option", () => {
    const seen = new Set<number>();
    for (let n = 0; n < 60; n++) {
      const s = shuffleChoice(item);
      expect([...s.options].sort()).toEqual(["a", "b", "c", "d"]);
      expect(s.options[s.correct]).toBe("b");
      s.options.forEach((o, i) => expect(s.mistakes![i]).toBe(o === "b" ? null : `${o.toUpperCase()}-mistake`));
      seen.add(s.correct);
    }
    // The key lands in every position, not where the model put it.
    expect(seen.size).toBe(4);
  });

  it("drops mistakes that don't line up with the options", () => {
    expect(shuffleChoice({ ...item, mistakes: ["only one"] }).mistakes).toBeNull();
  });

  it('refuses "all of the above", which a shuffle would break', () => {
    expect(verifyChoice({ ...item, options: ["a", "b", "c", "All of the above"] })).toMatch(/order/);
    expect(verifyChoice({ ...item, options: ["a", "b", "c", "None of these."] })).toMatch(/order/);
    for (const o of ["All of the above are correct", "none of the above is true", "Both of the above", "All of them", "Both A and B", "A and C only", "(A), (B) and (D)"]) {
      expect(verifyChoice({ ...item, options: ["a", "b", "c", o] }), o).toMatch(/order/);
    }
    expect(verifyChoice({ ...item, options: ["All mammals", "None of the planets", "Neither above nor below", "Both sides lost"] })).toBeNull();
    expect(verifyChoice({ ...item, options: ["A", "B", "C", "A and B are parallel"] })).toBeNull();
  });

  it("drops only the multiple-choice questions when the answer-key check can't run", async () => {
    const failing = { streamer: () => { throw new Error("no model"); }, config: { models: {} } } as unknown as PackContext;
    const reasons = await keyCheckOnlyChoices([{ type: "numeric" }, item, { ...item, proved: true }], failing, (it) => "proved" in it);
    expect(reasons[0]).toBeNull();
    expect(reasons[1]).toMatch(/couldn't run the answer-key check/);
    expect(reasons[2]).toBeNull();
  });

  it("reads a pick as its option for the diagnosis", () => {
    expect(answerText(item, "2")).toBe("c");
    expect(answerText(item, "9")).toBe("9");
    expect(answerText({ type: "numeric" }, "2")).toBe("2");
  });

  it("says which mistake a wrong pick is", () => {
    expect(gradeChoice(item, "2").feedback).toBe("Not quite. C-mistake. The answer is: b");
    expect(gradeChoice({ ...item, mistakes: null }, "2").feedback).toBe("Not quite. The answer is: b");
    expect(gradeChoice(item, "1")).toMatchObject({ correct: true, score: 1, grader: "deterministic" });
  });
});

describe("math multiple choice", () => {
  it("proves the key and every wrong option with the math checker, then shuffles the values with the options", async () => {
    const r = await mathPack.verify(mathChoice(), ctx);
    if (!("item" in r) || r.item.type !== "choice") throw new Error(reasonOf(r) ?? "not a choice");
    expect(r.item.options[r.item.correct]).toBe("$3/4$");
    r.item.options.forEach((o, i) => expect(`$${r.item.type === "choice" ? r.item.values![i] : ""}$`).toBe(o));
  });

  it("drops a wrong key, a second correct option, and an option that can't be read", async () => {
    expect(reasonOf(await mathPack.verify(mathChoice({ correct: 1 }), ctx))).toMatch(/!=/);
    expect(reasonOf(await mathPack.verify(mathChoice({ options: ["$3/4$", "$4/3$", "$0.75$", "$3/8$"], values: ["3/4", "4/3", "0.75", "3/8"] }), ctx))).toBe("option 3 is also correct");
    expect(reasonOf(await mathPack.verify(mathChoice({ values: ["3/4", "4/3", "one quarter ((", "3/8"] }), ctx))).toMatch(/^option 3: /);
    expect(reasonOf(await mathPack.verify(mathChoice({ values: ["3/4", "4/3"] }), ctx))).toMatch(/line up/);
    expect(reasonOf(await mathPack.verify(mathChoice({ check: "3/4" }), ctx))).toMatch(/restates/);
    expect(reasonOf(await mathPack.verify(mathChoice({ check: null }), ctx))).toMatch(/both be given/);
    expect(reasonOf(await mathPack.verify(mathChoice({ values: null }), ctx))).toMatch(/both be given/);
  });

  it("proves formulas in their variables", async () => {
    const item = mathChoice({
      prompt: "Differentiate $x^2$.",
      options: ["$2x$", "$x$", "$x^3/3$", "$2$"],
      values: ["2*x", "x", "x^3/3", "2"],
      variables: ["x"],
      check: "diff(x**2, x)",
    });
    expect(reasonOf(await mathPack.verify(item, ctx))).toBeNull();
    expect(reasonOf(await mathPack.verify({ ...item, values: ["2*x", "x + x", "x^3/3", "2"] } as typeof item, ctx))).toBe("option 2 is also correct");
  });

  it("keeps a question about statements for the independent answer check", async () => {
    const r = await mathPack.verify(mathChoice({ prompt: "Which set is a subspace of R²?", options: ["A line through the origin", "A line missing the origin", "A circle", "A half-plane"], values: null, check: null }), ctx);
    expect(reasonOf(r)).toBeNull();
    expect(mathPack.verifyBatch).toBeDefined();
  });

  it("shows the options, never the key, and reveals it after", () => {
    const item = mathChoice();
    expect(mathPack.publicView(item)).toEqual({ type: "choice", prompt: item.prompt, hints: [], difficulty: 1, options: FRACTION.options });
    expect(mathPack.revealView(item)).toEqual({ correctIndex: 0 });
    expect(mathPack.expectedText(item)).toBe("$3/4$");
  });
});

describe("programming multiple choice", () => {
  const ALIAS = { type: "choice", prompt: "What does this program print?", code: "xs = [1, 2, 3]\nys = xs\nys.append(4)\nprint(len(xs))", options: ["4", "3", "An error", "None"], correct: 0, ...rest };
  const parse = (over: Record<string, unknown> = {}) => ProgrammingItemSchema.parse({ ...ALIAS, ...over });

  it("runs the program: the key is what it prints, and the code is shown under the prompt", async () => {
    const r = await programmingPack.verify(parse(), ctx);
    if (!("item" in r) || r.item.type !== "choice") throw new Error(reasonOf(r) ?? "not a choice");
    expect(r.item.options[r.item.correct]).toBe("4");
    expect(r.item.prompt).toBe("What does this program print?\n\n```python\n" + ALIAS.code + "\n```");
  });

  it("drops a key the program doesn't print, a program that fails, and one that prints nothing", async () => {
    expect(reasonOf(await programmingPack.verify(parse({ correct: 1 }), ctx))).toMatch(/isn't what the program prints \(4\)/);
    expect(reasonOf(await programmingPack.verify(parse({ code: "print(undefined_name)" }), ctx))).toMatch(/doesn't run/);
    expect(reasonOf(await programmingPack.verify(parse({ code: "x = 1 + 1" }), ctx))).toMatch(/prints nothing/);
    // What is stored must read back: a program that would push the prompt past its limit is refused.
    const long = `${"# pad\n".repeat(660)}print(4)`;
    expect(reasonOf(await programmingPack.verify(parse({ code: long }), ctx))).toMatch(/too long/);
    expect(reasonOf(await programmingPack.verify(parse({ code: 'print("```")', options: ["```", "3", "x", "None"] }), ctx))).toMatch(/code block/);
    const kept = await programmingPack.verify(parse(), ctx);
    expect("item" in kept && ProgrammingItemSchema.safeParse(kept.item).success).toBe(true);
    expect(reasonOf(await programmingPack.verify(parse({ options: ["4", "4 ", "3", "None"] }), ctx))).toMatch(/two options|duplicate/);
  });

  it("still writes and grades functions, and grades a choice by its key", async () => {
    expect(programmingPack.types).toEqual(["code", "choice"]);
    expect(await programmingPack.grade(parse(), "0", ctx)).toMatchObject({ correct: true });
    expect(await programmingPack.grade(parse(), "1", ctx)).toMatchObject({ correct: false, score: 0 });
  });
});

describe("writing multiple choice", () => {
  const item = WritingItemSchema.parse({ type: "choice", prompt: "Which is the strongest thesis?", options: ["A fact.", "A question?", "A claim someone could dispute.", "A topic."], correct: 2, mistakes: ["This states a fact, not a claim.", "x", null, "y"], ...rest });

  it("needs no rubric, is graded by its key, and has no second opinion", async () => {
    const r = await writingPack.verify(item, ctx);
    if (!("item" in r) || r.item.type !== "choice") throw new Error("not a choice");
    expect(r.item.options[r.item.correct]).toBe("A claim someone could dispute.");
    expect(await writingPack.grade(item, "0", ctx)).toMatchObject({ correct: false, grader: "deterministic", feedback: "Not quite. This states a fact, not a claim. The answer is: A claim someone could dispute." });
    expect(writingPack.appealable?.(item)).toBe(false);
    expect(writingPack.publicView(item)).not.toHaveProperty("rubric");
    expect(writingPack.precheck?.(item, "2")).toBeNull();
  });
});

describe("a multiple-choice answer counts half (D102)", () => {
  const now = new Date("2026-12-06T12:00:00Z");
  const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();

  it("backs the estimate with half the weight, and pushes earlier answers back half as far", () => {
    const worked = computeMastery([{ score: 1, grader: "deterministic", ts: at(1) }], now);
    const chosen = computeMastery([{ score: 1, grader: "deterministic", ts: at(1), weight: 0.5 }], now);
    expect(chosen.estimate).toBe(1);
    expect(chosen.confidence).toBeLessThan(worked.confidence);
    // A wrong worked answer, then a right one: the right choice outweighs it less than a right worked answer does.
    const wrong = { score: 0, grader: "deterministic" as const, ts: at(10) };
    const thenWorked = computeMastery([wrong, { score: 1, grader: "deterministic", ts: at(1) }], now).estimate!;
    const thenChosen = computeMastery([wrong, { score: 1, grader: "deterministic", ts: at(1), weight: 0.5 }], now).estimate!;
    expect(thenChosen).toBeLessThan(thenWorked);
    expect(thenChosen).toBeGreaterThan(0);
  });

  it("is recorded with the answer, for every pack's multiple choice", async () => {
    const dir = await mkdtemp(join(tmpdir(), "om-choice-"));
    const store = new Store(join(dir, "state", "openmente.sqlite"), () => now);
    try {
      store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: 2, start: "19:00", minutes: 60 }] });
      const g = store.createGoal({ kind: "competence", statement: "Fractions", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
      const c = store.addConcept(g.id, { title: "Simplifying", pack: "math", masteryCriteria: "Simplify fractions" });
      const choice = store.addItem(c, "math", "choice", mathChoice(), 1, null);
      const numeric = store.addItem(c, "math", "numeric", { type: "numeric", prompt: "Compute 1+1.", answer: "2", check: "1+1", ...rest }, 1, null);
      store.recordAttempt(choice, { kind: "answer", response: "0", score: 1, correct: true, feedback: "Correct." });
      store.recordAttempt(numeric, { kind: "answer", response: "2", score: 1, correct: true, feedback: "Correct." });
      const rows = store.db.all<{ artifact_ref: string; weight: number }>("SELECT artifact_ref, weight FROM evidence ORDER BY id");
      expect(rows).toEqual([{ artifact_ref: `item:${choice}`, weight: 0.5 }, { artifact_ref: `item:${numeric}`, weight: 1 }]);
    } finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("is in every pack that has it, and not in skill or art", () => {
    const has = (id: string) => practicePack(id)!.types.includes("choice");
    expect(["math", "science", "programming", "history", "writing"].every(has)).toBe(true);
    expect(["skill", "visual-art"].some(has)).toBe(false);
  });
});
