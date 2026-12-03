import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import type { Goal } from "../state/store.ts";
import { gradeOpenAnswer } from "./grading.ts";

/** A grader that keeps what it was asked. */
function grader() {
  const seen: string[] = [];
  const streamer: Streamer = {
    streamSimple: (_m, c) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        seen.push(String(c.messages[0]!.content));
        yield { type: "text_delta", delta: '```json\n{"score": 0.5, "feedback": "Check the last step.", "misconception": null}\n```' };
        yield { type: "done", reason: "stop" };
      })(),
  };
  return { deps: { streamer, config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) }, seen };
}
const goal = { language: "en" } as Goal;

describe("grading a check question", () => {
  it("grades a problem on its working and on reaching the proven answer, without giving it away", async () => {
    const g = grader();
    await gradeOpenAnswer(g.deps, goal, { kind: "problem", question: "Integrate $2x$ from 0 to 3.", rubric: ["antiderivative x^2", "9"], answer: "9", verified: true }, "x^2 from 0 to 3 = 8", []);
    expect(g.seen[0]).toContain("This is a problem the learner works out.");
    expect(g.seen[0]).toContain("The correct final answer (computed independently and checked): 9.");
    expect(g.seen[0]).toContain("Don't reveal it in the feedback");
  });

  it("grades an explain question as before, against its rubric", async () => {
    const g = grader();
    await gradeOpenAnswer(g.deps, goal, { question: "Why does the power rule work?", rubric: ["limit of the difference quotient"] }, "Because of limits.", []);
    expect(g.seen[0]).not.toContain("This is a problem");
    expect(g.seen[0]).toContain("- limit of the difference quotient");
  });
});
