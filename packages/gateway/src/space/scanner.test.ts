import { describe, expect, it } from "vitest";
import { SentenceScanner } from "./scanner.ts";

const REPLY = '```json\n{"sentences": [{"text": "A {brace} and a \\"quote\\" inside.", "passage": 1, "quote": "words } here"}, {"text": "Second.", "passage": null, "quote": null}], "goals": [{"title": "Learn X", "why": "y"}]}\n```';

/** Feed the reply in pieces of `size` characters; returns what was found after each piece. */
function feed(size: number): string[][] {
  const scanner = new SentenceScanner();
  const out: string[][] = [];
  for (let i = 0; i < REPLY.length; i += size) out.push(scanner.feed(REPLY.slice(i, i + size)));
  return out;
}

describe("SentenceScanner", () => {
  it("finds each sentence object as soon as it closes, however the reply is cut up", () => {
    for (const size of [1, 2, 3, 7, 16, 50, 1000]) {
      const found = feed(size).flat();
      expect(found.map((f) => JSON.parse(f).text)).toEqual(['A {brace} and a "quote" inside.', "Second."]);
    }
  });

  it("gives the first sentence before the rest of the reply has arrived", () => {
    const steps = feed(1);
    const first = steps.findIndex((s) => s.length > 0);
    const second = steps.findIndex((s, i) => i > first && s.length > 0);
    expect(first).toBeLessThan(second);
    expect(second).toBeLessThan(steps.length - 40); // the goals and the closing fence come later
  });

  it("stops at the end of the sentences: objects in what follows (goals) aren't sentences", () => {
    expect(feed(5).flat()).toHaveLength(2);
  });

  it("finds nothing in a reply that has no sentences array", () => {
    const scanner = new SentenceScanner();
    expect(scanner.feed('{"answer": [{"text": "x"}]}')).toEqual([]);
    expect(scanner.feed("Just prose, no JSON.")).toEqual([]);
  });
});
