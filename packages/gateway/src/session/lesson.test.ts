import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfigSchema } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import type { ConceptView, Goal } from "../state/store.ts";
import { Verifier } from "../verify/verifier.ts";
import { generateLesson } from "./lesson.ts";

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

const streamer: Streamer = {
  streamSimple: () =>
    (async function* (): AsyncGenerator<StreamEvent> {
      yield { type: "text_delta", delta: "```json\n" + JSON.stringify(lesson) + "\n```" };
      yield { type: "done", reason: "stop" };
    })(),
};

describe("programming lessons (S2)", () => {
  it("run each worked example's code against its tests: failing ones are dropped, passing ones marked", { timeout: 180_000 }, async () => {
    const { lesson: out } = await generateLesson(
      { streamer, config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), verifier, resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) },
      { statement: "Learn Python", targetLevel: "working", targetNote: null, language: "en" } as Goal,
      { title: "Functions", pack: "programming", masteryCriteria: "Write functions", prereqs: [] } as unknown as ConceptView,
      { minutes: 20, remediation: [], prereqTitles: [] },
    );
    expect(out.workedExamples.map((e) => [e.problem, e.verified])).toEqual([["Double a number.", true]]);
  });
});
