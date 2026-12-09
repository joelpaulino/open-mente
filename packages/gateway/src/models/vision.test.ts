import { beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema } from "../config.ts";
import { OpenRouterPrices } from "../usage/prices.ts";
import { forgetVision, seesImages, visionChain } from "./vision.ts";

const config = ConfigSchema.parse({ models: { primary: "ollama/llama3.1:8b", fallbacks: ["ollama/qwen3-vl:8b"], roles: { grader: "anthropic/claude-haiku-5-5" } } });

/** Ollama's /api/show, LM Studio's model list and OpenRouter's, as each answers. */
const asked: string[] = [];
const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  asked.push(u);
  if (u.endsWith("/api/show")) {
    const { model } = JSON.parse(String(init?.body)) as { model: string };
    return Response.json(model.includes("-vl") ? { capabilities: ["completion", "vision"] } : { capabilities: ["completion", "tools"] });
  }
  if (u.includes("openrouter.ai")) return Response.json({ data: [{ id: "openai/gpt-5", architecture: { input_modalities: ["text", "image"] } }, { id: "deepseek/deepseek-r1", architecture: { input_modalities: ["text"] } }] });
  if (u.includes("/api/v0/models/")) return Response.json({ type: u.endsWith("vision-model") ? "vlm" : "llm" });
  return new Response("", { status: 404 });
}) as typeof fetch;

beforeEach(() => {
  forgetVision();
  asked.length = 0;
});

describe("whether a model can be given a picture (PH9)", () => {
  it("asks each provider what it knows, and keeps the answer", async () => {
    const openrouter = new OpenRouterPrices(fakeFetch);
    const deps = { openrouter, fetch: fakeFetch };
    expect(await seesImages("anthropic/claude-haiku-5-5", config, deps)).toBe(true);
    expect(await seesImages("google/gemini-2.5-flash", config, deps)).toBe(true);
    expect(await seesImages("ollama/qwen3-vl:8b", config, deps)).toBe(true);
    expect(await seesImages("ollama/llama3.1:8b", config, deps)).toBe(false);
    expect(await seesImages("openrouter/openai/gpt-5", config, deps)).toBe(true);
    expect(await seesImages("openrouter/deepseek/deepseek-r1", config, deps)).toBe(false);
    expect(await seesImages("openai/gpt-5", config, deps)).toBe(true);
    expect(await seesImages("lmstudio/vision-model", config, deps)).toBe(true);
    expect(await seesImages("lmstudio/text-model", config, deps)).toBe(false);
    // Nothing known: it can't.
    expect(await seesImages("mistral/mistral-large", config, deps)).toBe(false);
    // Kept: asked again, nothing is fetched.
    const before = asked.length;
    expect(await seesImages("ollama/qwen3-vl:8b", config, deps)).toBe(true);
    expect(asked.length).toBe(before);
    // Without OpenRouter's list, an OpenAI model isn't known to see.
    forgetVision();
    expect(await seesImages("openai/gpt-5", config, {})).toBe(false);
  });

  it("gives a role's models that can see, in the order they're tried", async () => {
    const deps = { fetch: fakeFetch };
    expect(await visionChain(config, "grader", deps)).toEqual(["anthropic/claude-haiku-5-5", "ollama/qwen3-vl:8b"]);
    expect(await visionChain(config, "tutor", deps)).toEqual(["ollama/qwen3-vl:8b"]);
    expect(await visionChain(ConfigSchema.parse({ models: { primary: "ollama/llama3.1:8b" } }), "tutor", deps)).toEqual([]);
  });

  it("can't, when the model's server doesn't answer", async () => {
    const down = (async () => {
      throw new Error("connection refused");
    }) as typeof fetch;
    expect(await seesImages("ollama/qwen3-vl:8b", config, { fetch: down })).toBe(false);
  });
});
