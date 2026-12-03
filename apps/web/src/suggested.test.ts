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
    ].join("\n");
    expect(suggestedGoals(reply)).toEqual({
      rest: "Two things would help here. You can start either as a goal below.\n\nGOAL: No | Too short to be a goal.\nGOAL:",
      goals: [
        { title: "Learn the chain rule", why: "Every later step differentiates a composition." },
        { title: "Understand limits informally", why: "" },
      ],
    });
    expect(suggestedGoals("The goal: finish the proof.")).toEqual({ rest: "The goal: finish the proof.", goals: [] });
  });
});
