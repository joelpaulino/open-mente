import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigSchema } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import type { ConceptView, Goal } from "../state/store.ts";
import { Verifier } from "../verify/verifier.ts";
import { asksForCode, generateLesson, LessonSchema, moreChecks } from "./lesson.ts";

let verifier: Verifier;
beforeAll(() => {
  verifier = new Verifier();
});
afterAll(async () => {
  await verifier.close();
});

const lesson = {
  title: "Functions",
  intro: "Functions package steps under a name.",
  sections: [{ heading: "Defining one", body: "Use def, parameters and return." }],
  workedExamples: [
    { problem: "Double a number.", steps: "Return n * 2.", code: "def double(n):\n    return n * 2", tests: "assert double(2) == 4\nassert double(0) == 0" },
    { problem: "Add one (wrong).", steps: "Return n + 2.", code: "def inc(n):\n    return n + 2", tests: "assert inc(1) == 2" },

  ],
  keyIdeas: ["def names a function"],
  cards: [{ front: "What keyword defines a function?", back: "def" }],
  checkQuestions: [{ question: "Why use functions?", rubric: ["reuse"] }],
};

let reply: unknown = lesson;
let quizReply: unknown = { answers: [] };
const quizzes: string[] = [];
const streamer: Streamer = {
  streamSimple: (_m, c) =>
    (async function* (): AsyncGenerator<StreamEvent> {
      // The independent answer check of multiple-choice questions (MC2) is its own call.
      const quiz = (c.systemPrompt ?? "").includes("taking a quiz");
      if (quiz) quizzes.push(String(c.messages[0]!.content));
      else seen = `${c.systemPrompt ?? ""}\n${String(c.messages[0]!.content)}`;
      if (quiz && quizReply === null) throw new Error("no grader");
      yield { type: "text_delta", delta: "```json\n" + JSON.stringify(quiz ? quizReply : reply) + "\n```" };
      yield { type: "done", reason: "stop" };
    })(),
};

describe("works of art a lesson is about (D89)", () => {
  it("are named per section for the app to look up: at most three, unusable ones left out, none by default", () => {
    const sections = [
      { heading: "Light from the left", body: "Look at how the light falls across the wall.", artworks: [{ artist: "Johannes Vermeer", title: "“The Milkmaid”", caption: " Light from the left\nmodels the figure. " }, { artist: "Johannes Vermeer", title: "The Milkmaid" }, { title: 7 }, { artist: null, title: "Parthenon" }, { title: "Girl with a Pearl Earring" }, { title: "The Night Watch" }] },
      { heading: "Why it matters", body: "Light is how a painter models form.", artworks: "none" },
      { heading: "In short", body: "Light, form and attention." },
    ];
    const parsed = LessonSchema.parse({ ...lesson, sections });
    expect(parsed.sections[0]!.artworks).toEqual([{ artist: "Johannes Vermeer", title: "The Milkmaid", caption: "Light from the left models the figure." }, { artist: null, title: "Parthenon" }, { artist: null, title: "Girl with a Pearl Earring" }]);
    expect(parsed.sections[1]!.artworks).toEqual([]);
    expect(parsed.sections[2]!.artworks).toBeUndefined();
    // Each work once in a lesson, six at most.
    const many = (n: number) => Array.from({ length: 3 }, (_, k) => ({ title: `Work ${n}-${k}` }));
    const full = LessonSchema.parse({ ...lesson, sections: [{ ...sections[0]!, artworks: [{ title: "Parthenon" }, { title: "parthenon" }] }, { ...sections[1]!, artworks: [{ title: "Parthenon" }, ...many(1)] }, { ...sections[2]!, artworks: many(2) }, { heading: "More", body: "More works to look at.", artworks: many(3) }] });
    expect(full.sections.map((s) => s.artworks!.map((w) => w.title))).toEqual([["Parthenon"], ["Work 1-0", "Work 1-1"], ["Work 2-0", "Work 2-1", "Work 2-2"], []]);
  });
});

describe("figures of the learner's course document in a lesson (D97)", () => {
  it("are offered by code and placed by code: only ones that were offered, each once, two a section at most", { timeout: 180_000 }, async () => {
    reply = {
      ...lesson,
      workedExamples: [],
      sections: [
        { heading: "Defining one", body: "Use def, parameters and return, as the figure above shows.", figures: ["F2", "f1", "F9", "F3", "not a code"] },
        { heading: "Calling one", body: "Call it by name with its arguments.", figures: ["F1", "F3"] },
        { heading: "In short", body: "Define once, call anywhere." },
      ],
    };
    const offered = [1, 2, 3].map((n) => ({ code: `F${n}`, id: `fig-${n}`, caption: `Figure ${n}: a diagram`, page: 10 + n, width: 400, height: 300 }));
    const { lesson: made } = await generateLesson(
      { streamer, config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), verifier, resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) },
      { statement: "Learn Python", targetLevel: "working", targetNote: null, language: "en" } as Goal,
      { title: "Functions", pack: "general", masteryCriteria: "Write functions", prereqs: [] } as unknown as ConceptView,
      { minutes: 20, remediation: [], prereqTitles: [], sources: "The learner's course document…\nF1: page 11", figures: offered },
    );
    expect(seen).toContain("F1: page 11");
    expect(made.sections.map((s) => s.figures)).toEqual([
      [{ id: "fig-2", caption: "Figure 2: a diagram", page: 12 }, { id: "fig-1", caption: "Figure 1: a diagram", page: 11 }],
      [{ id: "fig-3", caption: "Figure 3: a diagram", page: 13 }],
      undefined,
    ]);
    reply = lesson;
  });
});

describe("programming lessons (S2)", () => {
  it("drop examples that loop forever, have broken tests, exit, or have no tests", { timeout: 180_000 }, async () => {
    reply = {
      ...lesson,
      workedExamples: [
        { problem: "Loop forever.", steps: "Never ends.", code: "def spin():\n    while True:\n        pass\nspin()", tests: "assert True" },
        { problem: "Broken tests.", steps: "Tests don't parse.", code: "x = 1", tests: "assert x ==" },
        { problem: "Exits.", steps: "Calls sys.exit.", code: "import sys\nsys.exit(0)", tests: "assert True" },
        { problem: "No tests.", steps: "Code only.", code: "print(1)" },
      ],
    };
    const { lesson: out } = await make();
    expect(out.workedExamples).toEqual([]);
    reply = lesson;
  });

  it("run each worked example's code against its tests: failing ones are dropped, passing ones marked", { timeout: 180_000 }, async () => {
    const { lesson: out } = await make();
    expect(out.workedExamples.map((e) => [e.problem, e.verified])).toEqual([["Double a number.", true]]);
  });
});

let seen = "";
function make(pack = "programming") {
  return generateLesson(
      { streamer, config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), verifier, resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) },
      { statement: "Learn Python", targetLevel: "working", targetNote: null, language: "en" } as Goal,
      { title: "Functions", pack, masteryCriteria: "Write functions", prereqs: [] } as unknown as ConceptView,
      { minutes: 20, remediation: [], prereqTitles: [] },
    );
}

describe("check questions in math and the sciences are mostly problems to solve", () => {
  it("asks for problems, proves their answers, and drops one whose answer is wrong", { timeout: 180_000 }, async () => {
    reply = {
      ...lesson,
      workedExamples: [],
      checkQuestions: [
        { kind: "problem", question: "Differentiate $x^3$.", rubric: ["power rule", "3x^2"], answer: "3*x**2", check: "diff(x**3, x)", variables: ["x"] },
        { kind: "problem", question: "Integrate $2x$ from 0 to 3.", rubric: ["antiderivative", "9"], answer: "10", check: "integrate(2*x, (x, 0, 3))", variables: ["x"] },
        // An answer the checker can't read: asked, but with no answer to hold the learner to. Its malformed
        // "variables" (not a list) doesn't fail the lesson.
        { kind: "problem", question: "Solve $x^2 = 4$.", rubric: ["x = ±2"], answer: "x = ±2", check: "solve(x**2 - 4, x)", variables: "x" },
      ],
    };
    const { lesson: out } = await make("math");
    expect(seen).toContain('at least two of kind "problem"');
    // Math is LaTeX everywhere, a section's rule included, so every part of the lesson draws it alike.
    expect(seen).toContain("Mathematics is LaTeX in $...$ in every text of the lesson");
    expect(seen).toContain("This is a math concept");
    // The integral's stated answer (10) isn't what it computes to (9): that problem is left out.
    expect(out.checkQuestions.map((q) => [q.kind, q.question, q.answer, q.verified])).toEqual([
      ["problem", "Differentiate $x^3$.", "3*x**2", true],
      ["problem", "Solve $x^2 = 4$.", null, false],
    ]);
    // Science: checked as a quantity with its unit, within 1%.
    reply = {
      ...lesson,
      workedExamples: [],
      checkQuestions: [
        { kind: "problem", question: "How long does a stone take to fall 20 m?", rubric: ["t = sqrt(2h/g)", "2.02 s"], answer: "2.02 s", check: "sqrt(2*20*meter/(9.8*meter/second**2))" },
        { kind: "problem", question: "How fast is it going then?", rubric: ["v = g t", "19.8 m/s"], answer: "25 m/s", check: "9.8*meter/second**2 * sqrt(2*20*meter/(9.8*meter/second**2))" },
      ],
    };
    const { lesson: sci } = await make("science");
    expect(seen).toContain("If this concept is worked with numbers");
    expect(sci.checkQuestions.map((q) => [q.question, q.verified])).toEqual([["How long does a stone take to fall 20 m?", true]]);
    // Elsewhere nothing is asked of the kind: a question without one is an "explain" question.
    reply = lesson;
    const { lesson: other } = await make("programming");
    expect(seen).not.toContain("This is a math concept");
    expect(other.checkQuestions).toMatchObject([{ kind: "explain", question: "Why use functions?" }]);
  });
});

describe("more check questions while checking (CK2)", () => {
  it("writes new ones, proves math problems, and leaves out one already asked", { timeout: 180_000 }, async () => {
    const asked = { ...lesson, workedExamples: [], checkQuestions: [{ kind: "problem" as const, question: "Differentiate $x^3$.", rubric: ["3x^2"], answer: "3*x**2", verified: true }] };
    reply = {
      checkQuestions: [
        { kind: "problem", question: "Differentiate $x^4$.", rubric: ["4x^3"], answer: "4*x**3", check: "diff(x**4, x)", variables: ["x"] },
        { kind: "problem", question: "Differentiate $x^3$.", rubric: ["3x^2"], answer: "3*x**2", check: "diff(x**3, x)", variables: ["x"] },
        { kind: "problem", question: "Differentiate $x^5$.", rubric: ["5x^4"], answer: "6*x**4", check: "diff(x**5, x)", variables: ["x"] },
      ],
    };
    const { checks } = await moreChecks(
      { streamer, config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), verifier, resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) },
      { statement: "Learn calculus", targetLevel: "working", language: "en" } as Goal,
      { title: "Power rule", pack: "math", masteryCriteria: "Differentiate powers", prereqs: [] } as unknown as ConceptView,
      asked as never,
      3,
    );
    expect(seen).toContain("Already asked:\n- Differentiate $x^3$.");
    expect(seen).toContain("write problems to solve by hand");
    // x^4 is new and proved; x^3 was asked already; x^5's stated answer is wrong, so it is left out.
    expect(checks.map((q) => [q.question, q.verified, q.extra])).toEqual([["Differentiate $x^4$.", true, true]]);
    reply = lesson;
  });

  it("asks for no program in a math class without programming, and leaves out one asked for anyway (CK7)", { timeout: 180_000 }, async () => {
    const asked = { ...lesson, workedExamples: [], checkQuestions: [] };
    reply = {
      checkQuestions: [
        { kind: "explain", question: "Write a Python function divide_fractions(a, b) that divides two fractions.", rubric: ["works"] },
        { kind: "explain", question: "Why do we flip the second fraction when dividing?", rubric: ["reciprocal"] },
      ],
    };
    const deps = { streamer, config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), verifier, resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) };
    const goal = { statement: "Grade 6 fractions", targetLevel: "working", language: "en" } as Goal;
    const fractions = { title: "Dividing fractions", pack: "math", masteryCriteria: "Divides fractions", prereqs: [] } as unknown as ConceptView;
    const { checks } = await moreChecks(deps, goal, fractions, asked as never, 2);
    expect(seen).toContain("Never ask the learner to write a program");
    expect(checks.map((q) => q.question)).toEqual(["Why do we flip the second fraction when dividing?"]);
    // A class that has programming in it may ask for one.
    const coded = await moreChecks(deps, goal, fractions, asked as never, 2, true);
    expect(seen).not.toContain("Never ask the learner to write a program");
    expect(coded.checks).toHaveLength(2);
    reply = lesson;
  });

  it("knows a program asked for from mathematics that says function or code (CK7)", () => {
    for (const code of ["Write a Python function divide_fractions(a, b) that divides two fractions.", "Write a program that lists the primes below 100.", "Implement the algorithm in code.", "def f(x):\n    return x", "Write code to compute the GCD.", "Implement Euclid's algorithm as a function gcd(a, b).", "Write a JavaScript function isPrime(n).", "Write pseudocode for binary search.", "```python\nprint(1)\n```"])
      expect(asksForCode(code), code).toBe(true);
    for (const maths of ["Write the function $f(x)=3x+2$ in slope-intercept form.", "Write a function that models the population after $t$ years.", "Write the inverse function of $f$.", "Write $f$ as a composition of two functions.", "Write the piecewise function for the taxi fare.", "Write the quadratic function with roots 2 and 3.", "Write the probability mass function of $X$.", "Write the Gray code for 5.", "Write the code words for A and B.", "Write the program of steps you would use to solve it.", "How much of the bar is shaded?\n```draw\nfraction-bar 3/4\n```", "Look at the graph:\n```graph\ny = x^2\n```"])
      expect(asksForCode(maths), maths).toBe(false);
  });
});

describe("a multiple-choice check question (MC2, D102)", () => {
  // Options keep the order they were written in: the shuffle is tested in packs/choice.test.ts.
  beforeEach(() => void vi.spyOn(Math, "random").mockReturnValue(0.999));
  const choice = { kind: "choice", question: "Simplify $6/8$.", options: ["$3/4$", "$4/3$", "$1/4$", "$3/8$"], correct: 0, mistakes: [null, "Upside down.", "Subtracted.", "Halved the top only."], rubric: ["divide both by 2"] };
  const proved = { ...choice, values: ["3/4", "4/3", "1/4", "3/8"], check: "Rational(6, 8)" };
  const explain = { question: "Why use functions?", rubric: ["reuse"] };
  const kinds = (out: { checkQuestions: { kind?: string; question: string }[] }) => out.checkQuestions.map((q) => [q.kind, q.question]);

  it("is asked when its key is proved and an independent model picks it; in math the checker proves the values first", { timeout: 180_000 }, async () => {
    reply = { ...lesson, workedExamples: [], checkQuestions: [explain, proved] };
    quizReply = { answers: [0] };
    const { lesson: out } = await make("math");
    expect(seen).toContain('At most one check question may be of kind "choice"');
    expect(out.checkQuestions[1]).toMatchObject({ kind: "choice", options: choice.options, correct: 0, verified: true, answer: null });
    // The independent model is shown the options, never the key.
    expect(quizzes.at(-1)).toContain("0) $3/4$");
    expect(quizzes.at(-1)).not.toContain("correct");

    // A key the checker disproves, or a second right option: not asked, and nobody is quizzed on it.
    const asked = quizzes.length;
    reply = { ...lesson, workedExamples: [], checkQuestions: [explain, { ...proved, correct: 1 }] };
    expect(kinds((await make("math")).lesson)).toEqual([["explain", "Why use functions?"]]);
    expect(quizzes.length).toBe(asked);
  });

  it("is dropped when the independent model picks another option, or can't be asked", { timeout: 180_000 }, async () => {
    reply = { ...lesson, workedExamples: [], checkQuestions: [explain, choice] };
    quizReply = { answers: [2] };
    expect(kinds((await make("history")).lesson)).toEqual([["explain", "Why use functions?"]]);
    quizReply = null;
    expect(kinds((await make("history")).lesson)).toEqual([["explain", "Why use functions?"]]);
    quizReply = { answers: [0] };
    expect(kinds((await make("history")).lesson)).toEqual([["explain", "Why use functions?"], ["choice", "Simplify $6/8$."]]);
  });

  it("without usable options is left out, and never comes back as an open question", { timeout: 180_000 }, async () => {
    quizReply = { answers: [0] };
    reply = { ...lesson, workedExamples: [], checkQuestions: [{ ...choice, options: ["only", "two"] }, { ...choice, question: "Another?", options: "none" }, { ...choice, question: "A third?", options: ["a", "b", "c", "All of the above"] }] };
    expect((await make("history")).lesson.checkQuestions).toEqual([]);
  });

  it("isn't written when more questions are asked for while checking", { timeout: 180_000 }, async () => {
    reply = { checkQuestions: [{ ...explain, question: "Why name a function?" }, proved] };
    quizReply = { answers: [0] };
    const base = LessonSchema.parse({ ...lesson, workedExamples: [] });
    const more = await moreChecks(
      { streamer, config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), verifier, resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) },
      { statement: "Learn fractions", targetLevel: "working", language: "en" } as Goal,
      { title: "Simplifying", pack: "math", masteryCriteria: "Simplify fractions", prereqs: [] } as unknown as ConceptView,
      base as never,
      2,
    );
    expect(more.checks.map((q) => q.kind)).toEqual(["explain"]);
  });
});

describe("a lesson's named parts (LR3, D101)", () => {
  it("carries an activity to try first, and a rule and a margin note per section; each is optional and never fails the lesson", { timeout: 180_000 }, async () => {
    reply = {
      ...lesson,
      workedExamples: [],
      explore: ["Write a greeting three times.", "What would you change to greet someone else?", " "],
      sections: [
        { heading: "Defining one", body: "Use **def**, parameters and return.", rule: "A function is defined once and called many times.", note: "Indent the body." },
        { heading: "Calling one", body: "Write its name, then its arguments in brackets.", rule: null, note: "" },
        { heading: "Returning", body: "return hands a value back to the caller.", rule: 7, note: ["not", "text"] },
      ],
    };
    const { lesson: out } = await make();
    expect(seen).toContain('"explore": [');
    expect(seen).toContain("you write the content of each, never how it looks");
    expect(out.explore).toEqual(["Write a greeting three times.", "What would you change to greet someone else?"]);
    expect(out.sections.map((s) => [s.rule ?? null, s.note ?? null])).toEqual([["A function is defined once and called many times.", "Indent the body."], [null, null], [null, null]]);
    // Left out altogether, as in lessons written before: the lesson is as it was.
    reply = { ...lesson, workedExamples: [] };
    const plain = (await make()).lesson;
    expect(plain).not.toHaveProperty("explore");
    expect(Object.keys(plain.sections[0]!).sort()).toEqual(["body", "heading"]);
    // Not a list at all, or far too long: let go, or cut to length, never a failed lesson.
    reply = { ...lesson, workedExamples: [], explore: "Try a few cases.", sections: [{ heading: "Defining one", body: "Use def, parameters and return.", rule: "r".repeat(900), note: null }] };
    const odd = (await make()).lesson;
    expect(odd.explore).toEqual([]);
    expect(odd.sections[0]!.rule).toHaveLength(400);
    expect(odd.sections[0]!.note).toBeNull();
  });
});
