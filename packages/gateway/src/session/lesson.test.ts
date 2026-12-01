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

let reply: unknown = lesson;
const streamer: Streamer = {
  streamSimple: () =>
    (async function* (): AsyncGenerator<StreamEvent> {
      yield { type: "text_delta", delta: "```json\n" + JSON.stringify(reply) + "\n```" };
      yield { type: "done", reason: "stop" };
    })(),
};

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

function make() {
  return generateLesson(
      { streamer, config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), verifier, resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) },
      { statement: "Learn Python", targetLevel: "working", targetNote: null, language: "en" } as Goal,
      { title: "Functions", pack: "programming", masteryCriteria: "Write functions", prereqs: [] } as unknown as ConceptView,
      { minutes: 20, remediation: [], prereqTitles: [] },
    );
}
