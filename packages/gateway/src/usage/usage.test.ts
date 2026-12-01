import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, loadConfig, saveConfig, type Config } from "../config.ts";
import { CancelledError, streamWithFallback, type ModelTarget, type StreamEvent, type Streamer } from "../models/runtime.ts";
import { resolveProvider } from "../models/providers.ts";
import { createGateway, listen } from "../server.ts";
import { rangeBounds } from "../api/usage.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { UsageLedger, usageTotals } from "./ledger.ts";
import { costOf, OpenRouterPrices, resolvePrice } from "./prices.ts";
import { setUsageRecorder, withUsage } from "./scope.ts";

const cfg = (raw: unknown = {}): Config => ConfigSchema.parse(raw);

describe("prices", () => {
  it("uses the built-in table, matching dated snapshots but not shorter ids", async () => {
    expect(await resolvePrice("anthropic", "claude-opus-5-5", cfg())).toMatchObject({ input: 4, output: 20, cacheRead: 0.2, source: "builtin" });
    expect(await resolvePrice("anthropic", "claude-haiku-4-5-20251001", cfg())).toMatchObject({ input: 1, output: 5 });
    expect(await resolvePrice("anthropic", "claude-opus-5", cfg())).toMatchObject({ input: 5 });
    expect(await resolvePrice("anthropic", "claude-opus-5-9", cfg())).toBeNull();
    expect(await resolvePrice("openai", "gpt-unknown", cfg())).toBeNull();
  });

  it("has OpenAI and Google prices too, with their own check dates", async () => {
    expect(await resolvePrice("openai", "gpt-5.4-mini", cfg())).toMatchObject({ input: 0.75, output: 4.5, cacheRead: 0.075, source: "builtin", asOf: "2026-12-01" });
    expect(await resolvePrice("openai", "gpt-4o-2024-08-06", cfg())).toMatchObject({ input: 2.5, output: 10 });
    expect(await resolvePrice("openai", "gpt-5-mini-2025-08-07", cfg())).toMatchObject({ input: 0.25 }); // not "gpt-5"
    expect(await resolvePrice("openai", "gpt-6.2-astra", cfg())).toMatchObject({ cacheWrite: 10 }); // 1.25x input write charge
    expect(await resolvePrice("openai", "gpt-5.4", cfg())).toMatchObject({ cacheWrite: 2.5 }); // no write charge
    expect(await resolvePrice("google", "gemini-3.1-pro-preview", cfg())).toMatchObject({ input: 2, output: 12, cacheRead: 0.2 });
    expect(await resolvePrice("anthropic", "claude-opus-5-5", cfg())).toMatchObject({ asOf: "2026-11-03" });
  });

  it("charges nothing for local models, and lets the learner override any price", async () => {
    expect(await resolvePrice("ollama", "qwen3-vl:8b", cfg())).toMatchObject({ input: 0, output: 0, source: "local" });
    const c = cfg({ usage: { prices: { "anthropic/claude-opus-5-5": { input: 3, output: 15 } } } });
    expect(await resolvePrice("anthropic", "claude-opus-5-5", c)).toMatchObject({ input: 3, output: 15, cacheRead: 0.3, source: "custom" });
  });

  it("reads OpenRouter prices live (per token → per million) and caches them", async () => {
    let fetches = 0;
    const or = new OpenRouterPrices((async () => {
      fetches++;
      return Response.json({ data: [{ id: "anthropic/claude-sonnet-5-5", pricing: { prompt: "0.000002", completion: "0.00001", input_cache_read: "0.0000001" } }] });
    }) as unknown as typeof fetch);
    expect(await resolvePrice("openrouter", "anthropic/claude-sonnet-5-5", cfg(), or)).toMatchObject({ input: 2, output: 10, cacheRead: 0.1, source: "openrouter" });
    await resolvePrice("openrouter", "anthropic/claude-sonnet-5-5", cfg(), or);
    expect(fetches).toBe(1);
  });

  it("computes cost from all token buckets", () => {
    expect(costOf({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }, { input: 1e6, output: 1e5, cacheRead: 1e6, cacheWrite: 0 })).toBeCloseTo(4 + 2 + 0.2);
  });
});

describe("ledger", () => {
  let home: string;
  let store: Store;
  let ledger: UsageLedger;
  let config: Config;

  const target = (ref: string): ModelTarget => {
    const [provider, model] = ref.split("/") as [string, string];
    return { provider: resolveProvider(provider)!, modelId: model, apiKey: "k" };
  };
  /** Each model answers per `script`: "ok" streams text with usage, "fail" errors before any text. */
  const streamer = (script: Record<string, "ok" | "fail" | "hang">): Streamer => ({
    streamSimple: (model, _ctx, options) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        const mode = script[model.id];
        if (mode === "fail") {
          yield { type: "error", reason: "error", error: { errorMessage: "overloaded", usage: { input: 10, output: 0 } } };
          return;
        }
        if (mode === "hang") {
          await new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
        }
        yield { type: "text_delta", delta: "hi" };
        yield { type: "done", reason: "stop", message: { usage: { input: 1000, output: 200, cacheRead: 500, cacheWrite: 0 } } };
      })(),
  });

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "om-usage-"));
    store = new Store(statePath(home));
    config = cfg({ models: { primary: "anthropic/claude-opus-5-5", fallbacks: ["anthropic/claude-haiku-5-5"] } });
    ledger = new UsageLedger(store.db, { config: async () => config, now: () => new Date("2026-12-01T12:00:00Z") });
    setUsageRecorder(ledger.recorder);
  });
  afterEach(async () => {
    setUsageRecorder(null);
    store.close();
    await rm(home, { recursive: true, force: true });
  });

  const run = (s: Streamer, signal?: AbortSignal) =>
    streamWithFallback(s, ["anthropic/claude-opus-5-5", "anthropic/claude-haiku-5-5"], config, { messages: [] }, () => {}, async (r) => target(r), signal ? { signal } : {});

  it("records each call with its attribution, tokens and cost", async () => {
    await withUsage({ goalId: "g1", sessionId: "s1" }, () => withUsage({ purpose: "lesson", role: "tutor" }, () => run(streamer({ "claude-opus-5-5": "ok" }))));
    await ledger.flush();
    const [call] = ledger.calls();
    expect(call).toMatchObject({ purpose: "lesson", role: "tutor", goalId: "g1", sessionId: "s1", model: "anthropic/claude-opus-5-5", input: 1000, output: 200, cacheRead: 500, status: "ok", fallback: false, priceSource: "builtin" });
    expect(call!.costUsd).toBeCloseTo((1000 * 4 + 200 * 20 + 500 * 0.2) / 1e6);
    expect(usageTotals(store.db, { sessionId: "s1" })).toMatchObject({ calls: 1, tokens: 1700 });
  });

  it("counts failed attempts and marks the fallback that answered", async () => {
    await withUsage({ purpose: "grade" }, () => run(streamer({ "claude-opus-5-5": "fail", "claude-haiku-5-5": "ok" })));
    await ledger.flush();
    const calls = ledger.calls().reverse();
    expect(calls.map((c) => [c.model, c.status, c.fallback, c.input])).toEqual([
      ["anthropic/claude-opus-5-5", "error", false, 10],
      ["anthropic/claude-haiku-5-5", "ok", true, 1000],
    ]);
  });

  it("records cancelled calls", async () => {
    const abort = new AbortController();
    const p = run(streamer({ "claude-opus-5-5": "hang" }), abort.signal);
    setTimeout(() => abort.abort(), 10);
    await expect(p).rejects.toBeInstanceOf(CancelledError);
    await ledger.flush();
    expect(ledger.calls().map((c) => c.status)).toEqual(["cancelled"]);
  });

  it("keeps the price in force at call time when prices change later", async () => {
    await run(streamer({ "claude-opus-5-5": "ok" }));
    config = cfg({ ...config, usage: { prices: { "anthropic/claude-opus-5-5": { input: 100, output: 100 } } } });
    await run(streamer({ "claude-opus-5-5": "ok" }));
    await ledger.flush();
    const [later, earlier] = ledger.calls();
    expect(earlier!.priceSource).toBe("builtin");
    expect(later!.priceSource).toBe("custom");
    expect(later!.costUsd!).toBeGreaterThan(earlier!.costUsd! * 10);
  });

  it("summarizes by role, purpose, model and day; unknown prices are counted, not guessed", async () => {
    await withUsage({ purpose: "plan", role: "planner" }, () => run(streamer({ "claude-opus-5-5": "ok" })));
    await ledger.record({ provider: "openai", model: "gpt-x", input: 10, output: 10, cacheRead: 0, cacheWrite: 0, durationMs: 5, status: "ok", fallback: false, purpose: "tutor" });
    const s = ledger.summary("2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", "America/New_York");
    expect(s.totals).toMatchObject({ calls: 2, unpricedCalls: 1 });
    expect(s.byRole.find((g) => g.key === "planner")?.calls).toBe(1);
    expect(s.byModel.map((g) => g.key)).toEqual(["anthropic/claude-opus-5-5", "openai/gpt-x"]);
    expect(s.byDay.map((g) => g.key)).toEqual(["2026-12-01"]);
  });
});

describe("ranges", () => {
  it("starts months and weeks at local midnight", () => {
    const now = new Date("2026-12-03T03:00:00Z"); // Wed Dec 2, 22:00 in New York
    expect(rangeBounds("month", now, "America/New_York").from).toBe("2026-12-01T05:00:00.000Z");
    expect(rangeBounds("week", now, "America/New_York").from).toBe("2026-11-30T05:00:00.000Z");
    expect(rangeBounds("month", now, "UTC").from).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("usage API", () => {
  let home: string;
  let store: Store;
  let server: Server;
  let base: string;
  let slug: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "om-usage-api-"));
    await saveConfig(cfg({ models: { primary: "anthropic/claude-opus-5-5", roles: { drill: "ollama/qwen3-vl:8b" } } }), home);
    store = new Store(statePath(home));
    const goal = store.createGoal({ kind: "competence", statement: "Linear algebra", weeklyHours: 2, targetLevel: "working", mode: "relaxed", language: "en" });
    slug = goal.slug;
    const ledger = new UsageLedger(store.db, { config: () => loadConfig(home) });
    await ledger.record({ provider: "anthropic", model: "claude-opus-5-5", input: 1e6, output: 0, cacheRead: 0, cacheWrite: 0, durationMs: 1, status: "ok", fallback: false, goalId: goal.id });
    server = createGateway({ home, store, ledger, streamer: { streamSimple: () => (async function* () {})() } });
    base = `http://127.0.0.1:${await listen(server, 0)}`;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    store.close();
    await rm(home, { recursive: true, force: true });
  });

  it("reports this month's usage and per-goal totals", async () => {
    const body = await (await fetch(`${base}/api/usage?range=month`)).json();
    expect(body.totals).toMatchObject({ calls: 1, costUsd: 4 });
    expect(body.recent).toHaveLength(1);
    expect(body.byGoal[0]).toMatchObject({ label: "Linear algebra", costUsd: 4 });
    const goal = await (await fetch(`${base}/api/goals/${slug}/usage`)).json();
    expect(goal.totals.costUsd).toBe(4);
    expect((await fetch(`${base}/api/goals/nope/usage`)).status).toBe(404);
  });

  it("lists prices for configured models and saves overrides", async () => {
    const list = async () => (await (await fetch(`${base}/api/usage/prices`)).json()).models as { ref: string; inUse: boolean; price: { source: string; input: number } | null }[];
    expect((await list()).map((m) => [m.ref, m.price?.source])).toEqual([
      ["anthropic/claude-opus-5-5", "builtin"],
      ["ollama/qwen3-vl:8b", "local"],
    ]);
    const put = (body: unknown) => fetch(`${base}/api/usage/prices`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await put({ ref: "anthropic/claude-opus-5-5", price: { input: 1, output: 2 } })).status).toBe(200);
    expect((await list())[0]!.price).toMatchObject({ source: "custom", input: 1 });
    await put({ ref: "anthropic/claude-opus-5-5", price: null });
    expect((await list())[0]!.price).toMatchObject({ source: "builtin" });
  });
});
