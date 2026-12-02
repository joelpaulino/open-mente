import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../config.ts";
import { resolveProvider } from "../models/providers.ts";
import type { ModelTarget, StreamEvent, Streamer } from "../models/runtime.ts";
import type { ConceptView, Goal } from "../state/store.ts";
import { requiredDependents, suggestLowering } from "./lower.ts";

const says = (reply: string): Streamer => ({
  streamSimple: () =>
    (async function* (): AsyncGenerator<StreamEvent> {
      yield { type: "text_delta", delta: reply };
      yield { type: "done", reason: "stop" };
    })(),
});
const resolve = async (): Promise<ModelTarget> => ({ provider: resolveProvider("ollama")!, modelId: "test", apiKey: "local" });
const concept = (id: string, prereqs: string[] = []) => ({ id, title: id, prereqs, masteryCriteria: "", estimatedHours: 1, mastery: { estimate: null, evidenceCount: 0 } }) as unknown as ConceptView;

describe("suggestLowering", () => {
  it("keeps what a topic with its own roadmap builds on, so the suggestion can always be applied", async () => {
    const offered = [concept("limits"), concept("gradients", ["limits"]), concept("proofs")];
    // Not offered (it has its own roadmap), still required, and it needs "gradients".
    const topic = concept("loss gradients", ["gradients"]);
    const suggestion = await suggestLowering({
      streamer: says(JSON.stringify({ summary: "Stop early.", beyond: [{ n: 2, reason: "advanced" }, { n: 3, reason: "advanced" }] })),
      config: ConfigSchema.parse({ models: { primary: "ollama/test" } }),
      goal: { id: "g", statement: "Calculus", targetLevel: "expert", language: "en" } as unknown as Goal,
      concepts: offered,
      kept: [topic],
      target: "working",
      targetNote: null,
      resolve,
    });
    expect(suggestion.beyond.map((b) => b.conceptId)).toEqual(["proofs"]);
    expect(requiredDependents([...offered, topic], new Set(suggestion.beyond.map((b) => b.conceptId)))).toEqual([]);
  });
});
