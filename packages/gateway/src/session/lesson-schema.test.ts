import { describe, expect, it } from "vitest";
import { LessonSchema } from "./lesson.ts";

const lesson = (over: Record<string, unknown> = {}) => ({
  title: "Cell membranes",
  intro: "Why membranes matter for everything a cell does.",
  sections: [{ heading: "The bilayer", body: "Phospholipids arrange themselves tail to tail." }],
  keyIdeas: ["Membranes are selectively permeable"],
  commonMistakes: [],
  cards: [{ front: "What is the bilayer made of?", back: "Phospholipids" }],
  checkQuestions: [{ question: "Why can't ions cross unaided?", rubric: ["Mentions the hydrophobic core"] }],
  ...over,
});

describe("lesson schema", () => {
  it("trims lists and text that run over instead of rejecting a lesson that cost money to write", () => {
    const parsed = LessonSchema.parse(
      lesson({
        commonMistakes: Array.from({ length: 7 }, (_, i) => `Mistake number ${i + 1}`),
        keyIdeas: Array.from({ length: 9 }, (_, i) => `Idea ${i + 1} to remember`),
        cards: Array.from({ length: 12 }, (_, i) => ({ front: `Question ${i + 1}?`, back: "Answer" })),
        title: "A very long title ".repeat(20),
      }),
    );
    expect(parsed.commonMistakes).toHaveLength(5);
    expect(parsed.commonMistakes[0]).toBe("Mistake number 1");
    expect(parsed.keyIdeas).toHaveLength(6);
    expect(parsed.cards).toHaveLength(8);
    expect(parsed.title.length).toBeLessThanOrEqual(160);
    expect(parsed.title.endsWith("…")).toBe(true);
  });

  it("still sends back a lesson that's missing something essential", () => {
    expect(LessonSchema.safeParse(lesson({ sections: [] })).success).toBe(false);
    expect(LessonSchema.safeParse(lesson({ keyIdeas: [] })).success).toBe(false);
    expect(LessonSchema.safeParse(lesson({ checkQuestions: [] })).success).toBe(false);
  });
});
