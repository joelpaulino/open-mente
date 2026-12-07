import { describe, expect, it } from "vitest";
import { namedWorks, offeredWorksheet, replyParts, suggestedGoals } from "./suggested.ts";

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

describe("works of art a tutor names in a reply (D89)", () => {
  it("takes the ARTWORK lines out of the text, as artist and title", () => {
    const { rest, works } = namedWorks("Compare the two triangles.\n\nARTWORK: Peter Paul Rubens | The Descent from the Cross\n- **ARTWORK:** Raphael | \"Madonna of the Meadow\".\nARTWORK: The Parthenon");
    expect(rest).toBe("Compare the two triangles.");
    expect(works).toEqual([
      { artist: "Peter Paul Rubens", title: "The Descent from the Cross" },
      { artist: "Raphael", title: "Madonna of the Meadow" },
      { artist: null, title: "The Parthenon" },
    ]);
  });

  it("shows at most three, once each, and leaves code and half-written lines alone", () => {
    const many = namedWorks(["ARTWORK: A | One", "ARTWORK: a | one", "ARTWORK: B | Two", "ARTWORK: C | Three", "ARTWORK: D | Four"].join("\n"));
    expect(many.works.map((w) => w.title)).toEqual(["One", "Two", "Three"]);
    // A fourth isn't shown at all, as a picture or as text.
    expect(many.rest).toBe("");
    expect(namedWorks("ARTWORK: <Raphael> | <Madonna of the Meadow>").works).toEqual([{ artist: "Raphael", title: "Madonna of the Meadow" }]);
    expect(namedWorks("```\nARTWORK: X | Y\n```").works).toEqual([]);
    // While the reply is still arriving, a line that names nothing yet isn't shown as text.
    expect(namedWorks("See below.\nARTWORK: R", true)).toEqual({ rest: "See below.", works: [] });
    expect(namedWorks("See below.\nARTWORK", true).rest).toBe("See below.");
  });

  it("reads a reply's goals and works together", () => {
    const parts = replyParts("Look at it first.\nARTWORK: Claude Monet | Water Lilies\nGOAL: Learn to describe colour | It comes before interpretation.");
    expect(parts.rest).toBe("Look at it first.");
    expect(parts.works).toEqual([{ artist: "Claude Monet", title: "Water Lilies" }]);
    expect(parts.goals.map((g) => g.title)).toEqual(["Learn to describe colour"]);
  });

  it("reads a worksheet the tutor offered out of its reply (WS5)", () => {
    expect(offeredWorksheet("Here you go: press the button below.\nWORKSHEET: 10 | Adding fractions practice")).toEqual({ rest: "Here you go: press the button below.", sheet: { count: 10, title: "Adding fractions practice" } });
    // The number is brought to one a worksheet can have; bold and a list marker still count; a title is optional.
    expect(offeredWorksheet("- **WORKSHEET:** 12 problems | Review.").sheet).toEqual({ count: 10, title: "Review" });
    expect(offeredWorksheet("WORKSHEET: 40").sheet).toEqual({ count: 20, title: "" });
    // No number, or inside a code block: text. Only the first is offered.
    expect(offeredWorksheet("WORKSHEET: soon").sheet).toBeNull();
    // A sentence or a heading that starts with the word and holds a number is text, and stays.
    for (const prose of ["WORKSHEET: 10 problems are ready below.", "**WORKSHEET: Fractions (10 problems)**", "WORKSHEET: Chapter 3 review"]) expect(offeredWorksheet(prose)).toEqual({ rest: prose, sheet: null });
    expect(offeredWorksheet("WORKSHEET: 10 | <Title> \"x\"").sheet).toEqual({ count: 10, title: "Title x" });
    expect(offeredWorksheet("```\nWORKSHEET: 5 | x\n```").sheet).toBeNull();
    expect(offeredWorksheet("WORKSHEET: 5 | a\nWORKSHEET: 20 | b")).toEqual({ rest: "", sheet: { count: 5, title: "a" } });
    // A line still being written isn't shown half-made.
    expect(offeredWorksheet("Sure.\nWORKSHE", true).rest).toBe("Sure.\nWORKSHE");
    expect(offeredWorksheet("Sure.\nWORKSHEET", true).rest).toBe("Sure.");
    expect(replyParts("Sure.\nWORKSHEET: 5 | Quick check\nGOAL: Learn mixed numbers | Next.").sheet).toEqual({ count: 5, title: "Quick check" });
  });
});
