import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { mathUserPrompt } from "../packs/math/prompt.ts";
import { gradeOpenAnswer, tutorSystemPrompt } from "../session/grading.ts";
import { DRAWINGS_HELP } from "../draw/drawings.ts";
import { generateLesson } from "../session/lesson.ts";
import { statePath } from "../state/db.ts";
import { Store, type ConceptView, type Goal } from "../state/store.ts";
import { audienceLines, BANDS, bandOf, readingLevel, tooHard, youngChecksLine } from "./band.ts";

const EASY = "We have a pizza. We cut it in two. Each part is one half. Two halves make one whole. Now cut each half in two. We get four parts. Each part is one quarter. Four quarters make one whole. You can eat one part.";
const HARD =
  "Equivalent fractions represent identical proportional quantities notwithstanding their differing numerators and denominators, a relationship established by multiplying or dividing both components by an identical nonzero integer. Consequently, the transformation preserves the underlying rational magnitude while altering its symbolic representation, which facilitates subsequent arithmetic manipulation involving dissimilar denominators. Understanding this invariance constitutes a foundational prerequisite for proportional reasoning.";

describe("age bands (D100)", () => {
  it("maps a grade to its band; no grade, no band", () => {
    expect([bandOf("K")!.id, bandOf("2")!.id, bandOf("3")!.id, bandOf("5")!.id, bandOf("6")!.id, bandOf("8")!.id, bandOf("9")!.id, bandOf("12")!.id]).toEqual(["k2", "k2", "35", "35", "68", "68", "912", "912"]);
    expect(bandOf(null)).toBeNull();
    expect(BANDS.k2.choiceOptions).toBe(3);
  });

  it("tells writers who they write for, only when there is a grade", () => {
    expect(audienceLines({ audienceGrade: null })).toEqual([]);
    expect(audienceLines({})).toEqual([]);
    const [line] = audienceLines({ audienceGrade: "4" });
    expect(line).toContain("a student in grade 4 (about 9–10 years old)");
    expect(line).toContain("Short, plain sentences.");
    expect(line).toContain("A multiple-choice question has 4 options.");
    expect(audienceLines({ audienceGrade: "K" })[0]).toContain("kindergarten (about 5–6 years old)");
    expect(audienceLines({ audienceGrade: "1" })[0]).toContain("has 3 options");
  });

  it("measures how hard a text reads: English by its reading grade, any language by its sentences", () => {
    const easy = readingLevel(EASY, "en")!;
    const hard = readingLevel(HARD, "en")!;
    expect(easy.grade).toBeLessThan(3);
    expect(hard.grade).toBeGreaterThan(14);
    expect(tooHard(easy, BANDS["35"])).toBe(false);
    expect(tooHard(hard, BANDS["35"])).toBe(true);
    expect(tooHard(hard, BANDS["912"])).toBe(true);
    // Formulas, code and markup aren't prose: they don't make a text read harder.
    const marked = readingLevel(`${EASY}\n\n$$\\frac{1}{2} + \\frac{1}{4} = \\frac{3}{4}$$\n\n- **One half** is $\\frac{1}{2}$.\n\n\`\`\`python\nprint(1/2)\n\`\`\``, "en")!;
    expect(marked.grade).toBeLessThan(3.5);
    // Another language: no reading grade, sentence length only.
    const spanish = readingLevel("Tenemos una pizza. La cortamos en dos. Cada parte es una mitad. Dos mitades hacen un entero. Ahora cortamos cada mitad en dos. Hay cuatro partes. Cada parte es un cuarto.", "es")!;
    expect(spanish.grade).toBeNull();
    expect(tooHard(spanish, BANDS.k2)).toBe(false);
    expect(tooHard({ grade: null, sentenceWords: 30, words: 300 }, BANDS["35"])).toBe(true);
    // Numerals are short words, not free ones: a text full of them isn't measured as easier than it reads.
    const counting = "Count three cats and four dogs. Three and four make seven. Now take two away from seven. Five are left to play. Seven is more than five. Two is less than four.";
    const digits = counting.replace(/three/gi, "3").replace(/four/gi, "4").replace(/seven/gi, "7").replace(/two/gi, "2").replace(/five/gi, "5");
    expect(Math.abs(readingLevel(digits, "en")!.grade! - readingLevel(counting, "en")!.grade!)).toBeLessThan(1.5);
    // A full stop inside a closing quote ends a sentence.
    expect(readingLevel('She said "stop." Then he said "go." We all ran home fast. The dog ran too. It was a fun day for us. We ate a big lunch after. Then we took a long nap.', "en")!.sentenceWords).toBeLessThan(7);
    // Written without spaces between words: not measured, rather than measured wrongly.
    expect(readingLevel("我们有一个比萨。我们把它切成两半。每一半是二分之一。两个一半合成一个整体。现在把每一半再切成两半。我们得到四块。每一块是四分之一。", "zh")).toBeNull();
    // Too little to measure.
    expect(readingLevel("Two halves make a whole.", "en")).toBeNull();
  });
});

describe("a goal's grade", () => {
  let home: string;
  let store: Store;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "om-band-"));
    store = new Store(statePath(home));
  });
  afterEach(async () => {
    store.close();
    await rm(home, { recursive: true, force: true });
  });
  const input = { kind: "competence" as const, statement: "Fractions", weeklyHours: 2, targetLevel: "working" as const, mode: "relaxed" as const, language: "en" };

  it("is its own, else its learner's; the roadmaps made from it keep it", () => {
    store.saveProfile({ name: "Maya", language: "en", timezone: "UTC", slots: [], grade: "4" });
    const hers = store.createGoal(input);
    expect([hers.grade, hers.audienceGrade]).toEqual([null, "4"]);
    const ahead = store.createGoal({ ...input, statement: "Ratios", grade: "6" });
    expect([ahead.grade, ahead.audienceGrade]).toEqual(["6", "6"]);
    const topic = store.addConcept(ahead.id, { title: "Unit rates", pack: "math", masteryCriteria: "Find a unit rate" });
    expect(store.createSubgoal(topic, null).audienceGrade).toBe("6");
    // The learner moves up a grade: goals without their own follow.
    store.saveProfile({ name: "Maya", language: "en", timezone: "UTC", slots: [], grade: "5" });
    expect(store.getGoal(hers.id).audienceGrade).toBe("5");
    expect(store.listGoals().map((g) => g.audienceGrade)).toEqual(["5", "6", "6"]);
    // A change to a goal's grade reaches the roadmaps made from it, unless one has a grade of its own.
    const sub = store.listGoals().find((g) => g.statement === "Unit rates")!;
    expect(store.updateGoal(ahead.id, { grade: "7" }).audienceGrade).toBe("7");
    expect(store.getGoal(sub.id).audienceGrade).toBe("7");
    store.updateGoal(sub.id, { grade: "8" });
    store.updateGoal(ahead.id, { grade: "6" });
    expect(store.getGoal(sub.id).audienceGrade).toBe("8");
    store.updateGoal(sub.id, { grade: "6" });
    // It can be set and cleared on the goal.
    expect(store.updateGoal(hers.id, { grade: "3" }).audienceGrade).toBe("3");
    expect(store.updateGoal(hers.id, { grade: null }).audienceGrade).toBe("5");
    // No grade anywhere: nothing is said, as before.
    store.saveProfile({ name: "Maya", language: "en", timezone: "UTC", slots: [], grade: null });
    expect(store.getGoal(hers.id).audienceGrade).toBeNull();
  });

  it("reaches the problem writers and the tutor", () => {
    store.saveProfile({ name: "Maya", language: "en", timezone: "UTC", slots: [], grade: "2" });
    const goal = store.createGoal(input);
    const concept = { title: "Halves", masteryCriteria: "Name a half", openMisconceptions: [] } as unknown as ConceptView;
    expect(mathUserPrompt({ goal, concept, count: 3, difficulty: 1, types: ["numeric"], avoid: [] })).toContain("Who it is for: a student in grade 2");
    expect(tutorSystemPrompt(goal, "Halves", null)).toContain("Who it is for: a student in grade 2");
    expect(tutorSystemPrompt({ ...goal, audienceGrade: null }, "Halves", null)).not.toContain("Who it is for");
    // The worksheet skill (WS5) is the tutor's only where it is given: math and science lessons.
    expect(tutorSystemPrompt(goal, "Halves", null, null, { worksheet: true })).toContain("WORKSHEET: <5, 10, 15 or 20>");
    expect(tutorSystemPrompt(goal, "Halves", null)).not.toContain("WORKSHEET");
    // Every tutor can graph functions: it is told how, and told not to plot them point by point.
    expect(tutorSystemPrompt(goal, "Halves", null)).toContain("```graph");
    // A lesson's tutor keeps to the course, and offers what's far from it as a goal of its own.
    expect(tutorSystemPrompt(goal, "Halves", null)).toContain("Stay on this goal's subject.");
    expect(tutorSystemPrompt(goal, "Halves", null)).toContain("offer it as a GOAL line");
  });
});

describe("a lesson written for a grade", () => {
  const lessonWith = (body: string) => ({
    title: "Halves and quarters",
    intro: body,
    sections: [{ heading: "Cutting a pizza", body }],
    workedExamples: [],
    keyIdeas: ["Two halves make a whole."],
    cards: [{ front: "How many halves make a whole?", back: "Two" }],
    checkQuestions: [{ question: "What is a half?", rubric: ["one of two equal parts"] }],
  });
  const prompts: string[] = [];
  let replies: unknown[] = [];
  const streamer: Streamer = {
    streamSimple: (_m, c) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        prompts.push(String(c.messages[0]!.content));
        yield { type: "text_delta", delta: "```json\n" + JSON.stringify(replies[Math.min(prompts.length - 1, replies.length - 1)]) + "\n```" };
        yield { type: "done", reason: "stop" };
      })(),
  };
  const deps = { streamer, config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) };
  const goal = (audienceGrade: Goal["audienceGrade"]) => ({ statement: "Fractions", targetLevel: "working", language: "en", audienceGrade }) as Goal;
  const concept = { title: "Halves and quarters", pack: "general", masteryCriteria: "Name halves and quarters", prereqs: [] } as unknown as ConceptView;
  const make = (g: Goal, minutes = 40) => generateLesson(deps, g, concept, { minutes, remediation: [], prereqTitles: [] });
  beforeEach(() => {
    prompts.length = 0;
  });

  it("is told the grade, kept short, measured, and kept when it reads at the grade", async () => {
    replies = [lessonWith(EASY)];
    const { lesson } = await make(goal("4"));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Who it is for: a student in grade 4");
    expect(prompts[0]).toContain("about 15 minutes"); // the band's lesson, not the study time's 40
    expect(lesson.reading).toMatchObject({ for: "4", rewritten: false });
    expect(lesson.reading!.grade).toBeLessThan(3);
  });

  it("asks a student in kindergarten to grade 2 for an answer, never for steps or an explanation (LR5)", async () => {
    const checks = [
      { kind: "problem", question: "What is 8 + 4?", rubric: ["12"] },
      { kind: "explain", question: "Why is making a ten a good way to add?", rubric: ["ten is easy to add to"] },
    ];
    replies = [{ ...lessonWith(EASY), checkQuestions: checks }];
    const young = await make(goal("1"));
    expect(prompts[0]).toContain("Check questions for this young student");
    expect(prompts[0]).toContain("or by picking an option");
    expect(young.lesson.checkQuestions.map((q) => q.kind)).toEqual(["problem"]);
    // When the writer wrote only explanations anyway, they are kept: a lesson has something to check.
    prompts.length = 0;
    replies = [{ ...lessonWith(EASY), checkQuestions: [checks[1]] }];
    expect((await make(goal("2"))).lesson.checkQuestions.map((q) => q.kind)).toEqual(["explain"]);
    // An older student is asked as before.
    prompts.length = 0;
    replies = [{ ...lessonWith(EASY), checkQuestions: checks }];
    const older = await make(goal("4"));
    expect(prompts[0]).not.toContain("young student");
    expect(older.lesson.checkQuestions.map((q) => q.kind)).toEqual(["problem", "explain"]);
    expect(youngChecksLine({ audienceGrade: "K" }, false)).not.toContain("picking");
    expect(youngChecksLine({ audienceGrade: "3" })).toBeNull();
    expect(youngChecksLine({ audienceGrade: null })).toBeNull();

    // Its answer is graded as an answer: no working is expected of a young child.
    prompts.length = 0;
    replies = [{ score: 1, feedback: "Yes!", misconceptions: [] }];
    await gradeOpenAnswer(deps, goal("1"), { question: "What is 8 + 4?", rubric: ["12"], kind: "problem", answer: "12", verified: true }, "12", []);
    expect(prompts[0]).toContain("for a young child, who is asked for the answer only");
    expect(prompts[0]).not.toContain("Grade the working");
    expect(prompts[0]).not.toContain("the step that went wrong");
    expect(prompts[0]).toContain("The correct answer (computed independently and checked): 12.");
    prompts.length = 0;
    await gradeOpenAnswer(deps, goal("6"), { question: "What is 8 + 4?", rubric: ["12"], kind: "problem", answer: "12", verified: true }, "12", []);
    expect(prompts[0]).toContain("Grade the working");
  });

  it("tells the writers how each drawing is laid out, so the words match the picture (LR5)", () => {
    expect(DRAWINGS_HELP).toContain("two rows of five, filled along the top row first");
    expect(DRAWINGS_HELP).toContain("show it before and after");
  });

  it("is asked for once more, simpler, when it reads above the grade; the second is kept either way", async () => {
    replies = [lessonWith(HARD), lessonWith(EASY)];
    const { lesson } = await make(goal("4"));
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toMatch(/A first version of this lesson read at about grade \d+: too hard for grade 4/);
    expect(lesson.intro).toBe(EASY);
    expect(lesson.reading).toMatchObject({ rewritten: true });
    expect(lesson.reading!.grade).toBeLessThan(3);
    // Still too hard the second time: kept, and what it measures is said.
    prompts.length = 0;
    replies = [lessonWith(HARD), lessonWith(HARD)];
    const again = await make(goal("4"));
    expect(prompts).toHaveLength(2);
    expect(again.lesson.reading).toMatchObject({ rewritten: true });
    expect(again.lesson.reading!.grade).toBeGreaterThan(14);
  });

  it("keeps the first lesson when the simpler one can't be written", async () => {
    replies = [lessonWith(HARD), "not a lesson", "still not a lesson"];
    const { lesson } = await make(goal("4"));
    expect(lesson.intro).toBe(HARD);
    expect(lesson.reading).toMatchObject({ rewritten: false });
    expect(lesson.reading!.grade).toBeGreaterThan(14);
  });

  it("without a grade is written as before: no audience line, the study time's length, nothing measured", async () => {
    replies = [lessonWith(HARD)];
    const { lesson } = await make(goal(null));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain("Who it is for");
    expect(prompts[0]).toContain("about 40 minutes");
    expect(lesson.reading).toBeUndefined();
  });
});
