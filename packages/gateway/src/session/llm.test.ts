import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ConfigSchema } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { resolveProvider } from "../models/providers.ts";
import { jsonCall } from "./llm.ts";

describe("a structured call cut off at its output limit", () => {
  it("is retried, and then says it was cut off rather than that its JSON doesn't parse", async () => {
    const prompts: string[] = [];
    const streamer: Streamer = {
      streamSimple: (_m, c) =>
        (async function* (): AsyncGenerator<StreamEvent> {
          prompts.push(String(c.messages[0]!.content));
          yield { type: "text_delta", delta: '```json\n{"title": "Never ends' };
          yield { type: "done", reason: "length" };
        })(),
    };
    const deps = { streamer, config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) };
    const call = jsonCall(deps, "tutor", "lesson", "Write a lesson.", "On limits.", z.object({ title: z.string() }), { maxTokens: 24_000 });
    await expect(call).rejects.toThrow("The model's reply couldn't be used: it was cut off at the 24,000-token limit before it ended");
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("Write it more briefly.");
  });

  it("is used when its JSON was complete and only what followed was cut off", async () => {
    const streamer: Streamer = {
      streamSimple: () =>
        (async function* (): AsyncGenerator<StreamEvent> {
          yield { type: "text_delta", delta: '```json\n{"title": "Limits"}\n```\nAnd one more thing' };
          yield { type: "done", reason: "length" };
        })(),
    };
    const deps = { streamer, config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) };
    const { value } = await jsonCall(deps, "tutor", "lesson", "Write a lesson.", "On limits.", z.object({ title: z.string() }), { maxTokens: 24_000 });
    expect(value.title).toBe("Limits");
  });
});

describe("a structured call's effort", () => {
  it("reaches the model on every attempt", async () => {
    const asked: (string | undefined)[] = [];
    const streamer: Streamer = {
      streamSimple: (_m, _c, options) =>
        (async function* (): AsyncGenerator<StreamEvent> {
          asked.push(options?.reasoning);
          yield { type: "text_delta", delta: "not json" };
          yield { type: "done", reason: "stop" };
        })(),
    };
    const deps = { streamer, config: ConfigSchema.parse({ models: { primary: "anthropic/claude-opus-5-5" } }), resolve: async () => ({ provider: resolveProvider("anthropic")!, modelId: "claude-opus-5-5", apiKey: "k" }) };
    await jsonCall(deps, "tutor", "lesson", "Write a lesson.", "On effort.", z.object({ title: z.string() }), { effort: "low" }).catch(() => {});
    expect(asked).toEqual(["low", "low"]);
  });
});
