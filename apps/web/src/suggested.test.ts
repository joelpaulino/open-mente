import { describe, expect, it } from "vitest";
import { suggestedGoals } from "./suggested.ts";

describe("goals a tutor suggests in a reply", () => {
  it("takes the GOAL lines out of the text and leaves the rest to read", () => {
    const reply = [
      "Two things would help here. You can start either as a goal below.",
      "",
      "GOAL: Learn the chain rule | Every later step differentiates a composition.",
      "- **GOAL:** Understand limits informally.",
      "GOAL: learn the chain rule | A repeat.",
      "GOAL: No | Too short to be a goal.",
      "GOAL:",
      "1. **GOAL**: 学习极限 | 后面每一步都要用到。\r",
      "```",
      "GOAL: Not a goal, this is code | really",
      "```",
    ].join("\n");
    expect(suggestedGoals(reply)).toEqual({
      rest: "Two things would help here. You can start either as a goal below.\n\nGOAL: No | Too short to be a goal.\nGOAL:\n```\nGOAL: Not a goal, this is code | really\n```",
      goals: [
        { title: "Learn the chain rule", why: "Every later step differentiates a composition." },
        { title: "Understand limits informally", why: "" },
        { title: "学习极限", why: "后面每一步都要用到。" },
      ],
    });
    // While the reply streams, a line that is turning into a goal isn't shown half-written.
    expect(suggestedGoals("Start here.\nGOAL: Le", true)).toEqual({ rest: "Start here.", goals: [] });
    expect(suggestedGoals("Start here.\nGO", true).rest).toBe("Start here.\nGO");
    expect(suggestedGoals("The goal: finish the proof.")).toEqual({ rest: "The goal: finish the proof.", goals: [] });
  });
});
