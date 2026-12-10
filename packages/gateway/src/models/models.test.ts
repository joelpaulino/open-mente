import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError, ConfigSchema, configPath, loadConfig, saveConfig } from "../config.ts";
import { resolveApiKey, storeApiKey } from "./credentials.ts";
import { detectExistingAccess } from "./detect.ts";
import { DiscoveryError, listModels } from "./discovery.ts";
import { resolveProvider } from "./providers.ts";
import { parseModelRef } from "./refs.ts";
import { chainFor, ModelCallError, streamWithFallback, type ModelTarget, type StreamEvent, type Streamer } from "./runtime.ts";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-home-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("parseModelRef", () => {
  it("splits on the first slash", () => {
    expect(parseModelRef("anthropic/claude-x")).toEqual({ provider: "anthropic", model: "claude-x" });
    expect(parseModelRef("openrouter/moonshotai/kimi-k2")).toEqual({ provider: "openrouter", model: "moonshotai/kimi-k2" });
    expect(parseModelRef("ollama/qwen3-vl:30b")).toEqual({ provider: "ollama", model: "qwen3-vl:30b" });
  });
  it("rejects malformed refs", () => {
    for (const bad of ["", "anthropic", "/model", "anthropic/", "Bad Provider/x", "a/ padded "]) {
      expect(parseModelRef(bad)).toBeNull();
    }
  });
});

describe("config", () => {
  it("defaults when missing, round-trips, and keeps a backup", async () => {
    const empty = await loadConfig(home);
    expect(empty.models.fallbacks).toEqual([]);
    expect(empty.models.primary).toBeUndefined();

    await saveConfig({ ...empty, models: { ...empty.models, primary: "ollama/qwen3:8b" } }, home);
    await saveConfig({ ...empty, models: { ...empty.models, primary: "anthropic/claude-x" } }, home);
    expect((await loadConfig(home)).models.primary).toBe("anthropic/claude-x");
    expect(await readFile(`${configPath(home)}.bak`, "utf8")).toContain("ollama/qwen3:8b");
    expect((await stat(configPath(home))).mode & 0o777).toBe(0o600);
  });

  it("accepts JSON5 with comments", async () => {
    await mkdir(home, { recursive: true });
    await writeFile(configPath(home), `{ // hi\n models: { primary: "ollama/x", }, }`);
    expect((await loadConfig(home)).models.primary).toBe("ollama/x");
  });

  it("rejects unknown keys and bad refs with a readable error", async () => {
    await writeFile(configPath(home), `{ models: { primray: "ollama/x" } }`);
    await expect(loadConfig(home)).rejects.toBeInstanceOf(ConfigError);
    await writeFile(configPath(home), `{ models: { primary: "no-slash" } }`);
    await expect(loadConfig(home)).rejects.toThrow(/provider\/model/);
  });
});

describe("credentials", () => {
  const anthropic = resolveProvider("anthropic")!;

  it("stores keys in a 0600 file and resolves them through a store ref", async () => {
    await storeApiKey("anthropic", "sk-test", home);
    expect((await stat(join(home, "credentials.json"))).mode & 0o777).toBe(0o600);
    const config = ConfigSchema.parse({ auth: { anthropic: { apiKey: { source: "store" } } } });
    expect(await resolveApiKey(anthropic, config, home)).toBe("sk-test");
  });

  it("falls back to the provider's env var, and local providers need no key", async () => {
    const config = ConfigSchema.parse({});
    process.env.ANTHROPIC_API_KEY = "sk-env";
    try {
      expect(await resolveApiKey(anthropic, config, home)).toBe("sk-env");
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
    expect(await resolveApiKey(anthropic, config, home)).toBeUndefined();
    expect(await resolveApiKey(resolveProvider("ollama")!, config, home)).toBe("local");
  });
});

describe("resolveProvider", () => {
  it("applies overrides and supports custom OpenAI-compatible providers", () => {
    expect(resolveProvider("ollama", { ollama: { baseUrl: "http://10.0.0.5:11434/v1" } })?.baseUrl).toBe("http://10.0.0.5:11434/v1");
    const custom = resolveProvider("my-vllm", { "my-vllm": { baseUrl: "http://localhost:8000/v1" } });
    expect(custom).toMatchObject({ api: "openai-completions", listing: "openai" });
    expect(resolveProvider("nope")).toBeUndefined();
  });
});

function fakeFetch(routes: Record<string, { status?: number; body: unknown } | "down">): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    const route = key ? routes[key] : undefined;
    if (!route || route === "down") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

describe("listModels", () => {
  it("parses each listing format and drops non-chat models", async () => {
    const f = fakeFetch({
      "https://api.anthropic.com/v1/models": { body: { data: [{ id: "claude-b", display_name: "Claude B" }] } },
      "https://api.openai.com/v1/models": { body: { data: [{ id: "gpt-x" }, { id: "text-embedding-3" }, { id: "tts-1" }] } },
      "https://generativelanguage.googleapis.com/v1beta/models": {
        body: { models: [{ name: "models/gemini-x", displayName: "Gemini X", supportedGenerationMethods: ["generateContent"] }, { name: "models/embed", supportedGenerationMethods: ["embedContent"] }] },
      },
      "http://127.0.0.1:11434/api/tags": { body: { models: [{ name: "qwen3:8b" }] } },
    });
    expect(await listModels(resolveProvider("anthropic")!, "k", f)).toEqual([{ id: "claude-b", label: "Claude B" }]);
    // Anthropic keeps API order (newest first) and puts the recommended model first.
    const ordered = fakeFetch({
      "https://api.anthropic.com/v1/models": {
        body: { data: [{ id: "claude-new", display_name: "New" }, { id: "claude-opus-5-5", display_name: "Claude Opus 5.5" }, { id: "claude-a", display_name: "A" }], has_more: false },
      },
    });
    expect(await listModels(resolveProvider("anthropic")!, "k", ordered)).toEqual([
      { id: "claude-opus-5-5", label: "Claude Opus 5.5", recommended: true },
      { id: "claude-new", label: "New" },
      { id: "claude-a", label: "A" },
    ]);
    expect((await listModels(resolveProvider("openai")!, "k", f)).map((m) => m.id)).toEqual(["gpt-x"]);
    expect(await listModels(resolveProvider("google")!, "k", f)).toEqual([{ id: "gemini-x", label: "Gemini X" }]);
    expect(await listModels(resolveProvider("ollama")!, undefined, f)).toEqual([{ id: "qwen3:8b", label: "qwen3:8b" }]);
  });

  it("classifies rejected keys and unreachable servers", async () => {
    const f = fakeFetch({ "https://api.anthropic.com": { status: 401, body: {} }, "http://127.0.0.1:1234": "down" });
    await expect(listModels(resolveProvider("anthropic")!, "bad", f)).rejects.toMatchObject({ kind: "auth" });
    const err = await listModels(resolveProvider("lmstudio")!, undefined, f).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DiscoveryError);
    expect((err as DiscoveryError).message).toMatch(/running/);
  });

  it("sends a key to oMLX, which may ask for one, but never to LM Studio", async () => {
    const seen: Record<string, string | undefined> = {};
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      seen[new URL(String(input)).port] = (init?.headers as Record<string, string>).authorization;
      return Response.json({ data: [{ id: "m" }] });
    }) as typeof fetch;
    await listModels(resolveProvider("omlx")!, "om-key", f);
    await listModels(resolveProvider("lmstudio")!, "lm-key", f);
    expect(seen).toEqual({ "8000": "Bearer om-key", "1234": undefined });
  });
});

describe("detectExistingAccess", () => {
  it("finds env keys and running local servers, without failing on absent ones", async () => {
    const f = fakeFetch({ "http://127.0.0.1:11434/api/tags": { body: { models: [{ name: "llama3" }] } }, "http://127.0.0.1:1234": "down" });
    const found = await detectExistingAccess({ OPENAI_API_KEY: "x" }, f);
    expect(found.map((d) => d.provider)).toEqual(["openai", "ollama"]);
    expect(found[1]?.models).toEqual([{ id: "llama3", label: "llama3" }]);
  });
});

describe("failover", () => {
  const config = ConfigSchema.parse({ models: { primary: "a/one", fallbacks: ["b/two", "a/one"], roles: { grader: "c/three" } } });
  const target = (ref: string): Promise<ModelTarget> =>
    Promise.resolve({ provider: { ...resolveProvider("ollama")!, id: ref.split("/")[0]! }, modelId: ref.split("/")[1]!, apiKey: "k" });

  function streamer(script: Record<string, StreamEvent[]>): Streamer {
    return {
      streamSimple: (model) =>
        (async function* () {
          for (const e of script[`${model.provider}/${model.id}`] ?? []) yield e;
        })(),
    };
  }
  const fail = (msg: string): StreamEvent => ({ type: "error", reason: "error", error: { errorMessage: msg } });
  const text = (t: string): StreamEvent => ({ type: "text_delta", delta: t });

  it("builds role chains without duplicates", () => {
    expect(chainFor(config)).toEqual(["a/one", "b/two"]);
    expect(chainFor(config, "grader")).toEqual(["c/three", "a/one", "b/two"]);
  });

  it("falls back when a model fails before any output", async () => {
    const s = streamer({ "a/one": [fail("overloaded")], "b/two": [text("hi"), { type: "done", reason: "stop" }] });
    const out: string[] = [];
    const result = await streamWithFallback(s, chainFor(config), config, { messages: [] }, (d) => out.push(d), target);
    expect(result.ref).toBe("b/two");
    expect(result.failures.map((f) => f.ref)).toEqual(["a/one"]);
    expect(out.join("")).toBe("hi");
  });

  it("does not fall back after text has streamed", async () => {
    const s = streamer({ "a/one": [text("partial"), fail("cut off")], "b/two": [text("other")] });
    await expect(streamWithFallback(s, chainFor(config), config, { messages: [] }, () => {}, target)).rejects.toMatchObject({ ref: "a/one" });
  });

  it("asks the model for as much as the call asks for, not the 8,192 default", async () => {
    const asked: number[] = [];
    const s: Streamer = {
      streamSimple: (model) =>
        (async function* () {
          asked.push(model.maxTokens);
          yield { type: "done", reason: "stop" } as StreamEvent;
        })(),
    };
    await streamWithFallback(s, ["a/one"], config, { messages: [] }, () => {}, target, { maxTokens: 24_000 });
    await streamWithFallback(s, ["a/one"], config, { messages: [] }, () => {}, target);
    expect(asked).toEqual([24_000, 8192]);
  });

  it("asks Claude 5 models for low effort when the call does, and no other model", async () => {
    const asked: (string | undefined)[] = [];
    const s: Streamer = {
      streamSimple: (_model, _context, options) =>
        (async function* () {
          asked.push(options?.reasoning);
          yield { type: "done", reason: "stop" } as StreamEvent;
        })(),
    };
    const anthropic = (ref: string): Promise<ModelTarget> =>
      Promise.resolve({ provider: resolveProvider("anthropic")!, modelId: ref.split("/")[1]!, apiKey: "k" });
    const call = (ref: string, resolve: typeof target, effort?: "low") =>
      streamWithFallback(s, [ref], config, { messages: [] }, () => {}, resolve, effort ? { effort } : {});
    await call("anthropic/claude-opus-5-5", anthropic, "low");
    await call("anthropic/claude-opus-5-5", anthropic);
    // Opus 4.8 doesn't think unless asked: an effort would turn thinking on.
    await call("anthropic/claude-opus-4-8", anthropic, "low");
    await call("a/one", target, "low");
    expect(asked).toEqual(["low", undefined, undefined, undefined]);
  });

  it("sends Ollama its keep_alive with every request, seconds as a number, and no other provider one", async () => {
    const sent: unknown[] = [];
    const s: Streamer = {
      streamSimple: (model, _context, options) =>
        (async function* () {
          sent.push(options?.onPayload ? await options.onPayload({ model: model.id }, model) : "none");
          yield { type: "done", reason: "stop" } as StreamEvent;
        })(),
    };
    const run = async (id: string, keepAlive?: string) => {
      const provider = resolveProvider(id, keepAlive ? { [id]: { keepAlive } } : {})!;
      await streamWithFallback(s, [`${id}/m`], config, { messages: [] }, () => {}, () => Promise.resolve({ provider, modelId: "m", apiKey: "k" }));
    };
    await run("ollama", "24h");
    await run("ollama", "3600");
    await run("ollama", "-1");
    await run("ollama");
    await run("lmstudio", "24h");
    expect(sent).toEqual([{ model: "m", keep_alive: "24h" }, { model: "m", keep_alive: 3600 }, { model: "m", keep_alive: -1 }, "none", "none"]);
  });

  it("reports every failure when the whole chain fails", async () => {
    const s = streamer({ "a/one": [fail("x")], "b/two": [fail("y")] });
    const err = await streamWithFallback(s, chainFor(config), config, { messages: [] }, () => {}, target).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelCallError);
    expect((err as Error).message).toContain("a/one: x");
    expect((err as Error).message).toContain("b/two: y");
  });
});
