import { describe, expect, it } from "vitest";
import { bare, locate } from "./marks.ts";

/** An index over plain text: what `textIndex` builds from the page, without the page. */
const index = (text: string) => ({ text: bare(text), at: [] });

describe("finding a saved passage again (NB6)", () => {
  it("matches by letters and digits, whatever the spacing, punctuation or case", () => {
    expect(bare("The  Chain-Rule, 2nd form: $f'(g(x))$")).toBe("thechainrule2ndformfgx");
    const page = index("Intro. The chain rule says: differentiate the outside, then the inside.");
    expect(locate(page, "the chain rule says differentiate")).toEqual([5, 34]);
    expect(locate(page, "the product rule")).toBeNull();
    // Too short to mean anything.
    expect(locate(page, "a.")).toBeNull();
    // A quote and the page are read the same way, character by character (capital sigma, dotted capital I).
    expect(locate(index("Η ΟΔΟΣ είναι εδώ"), "ΟΔΟΣ")).toEqual([1, 5]);
    expect(locate(index("In İstanbul today"), "İstanbul today")).toEqual([2, 14]);
  });

  it("picks the occurrence whose surroundings fit where it was highlighted", () => {
    const page = index("First the limit exists. Later we show the limit exists only from the left. Finally the limit exists everywhere.");
    const q = "the limit exists";
    const first = locate(page, q)!;
    const second = locate(page, q, { before: bare("Later we show"), after: bare("only from the left") })!;
    const third = locate(page, q, { before: bare("Finally"), after: bare("everywhere") })!;
    expect(first[0]).toBe(bare("First").length);
    expect(second[0]).toBe(bare("First the limit exists. Later we show").length);
    expect(third[0]).toBe(bare("First the limit exists. Later we show the limit exists only from the left. Finally").length);
    // Surroundings that are gone (the text was edited around it): still found, the first one.
    expect(locate(page, q, { before: "zzz", after: "qqq" })).toEqual(first);
  });
});
