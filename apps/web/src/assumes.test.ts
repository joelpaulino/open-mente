import { describe, expect, it } from "vitest";
import { assumedBackground, backgroundGoal } from "./assumes.ts";

describe("what a space's material assumes", () => {
  it("keeps the planner's \"assumes: …\" lines as topics, and leaves its other notes out", () => {
    expect(
      assumedBackground([
        "assumes: basic neural networks.",
        "- Assumes:linear algebra; basic probability",
        // Without the colon it is a note of the planner's, not a subject.
        "Assumes 3 hours a week is realistic",
        "assumes: none",
        "assumes: no prior knowledge of sleep science",
        "assumes: nothing beyond school biology",
        "assumes: the learner reads English",
        "The references section was skipped.",
        "assumes:",
        "ASSUMES: Basic Neural Networks",
        `assumes: ${"x".repeat(200)}`,
        // A sentence, and the clauses a sentence breaks into, don't name goals.
        "assumes: you know roughly what the hippocampus is (a brain region involved in memory) and what slow-wave sleep is; these are not taught separately.",
        "assumes: basic familiarity with memory as something formed during learning and kept over time",
      ]),
    ).toEqual(["basic neural networks", "linear algebra", "basic probability"]);
    expect(assumedBackground([])).toEqual([]);
    expect(backgroundGoal("linear algebra")).toBe("Learn linear algebra");
  });
});
