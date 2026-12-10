import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { createGateway, listen } from "../server.ts";
import { friendlyModelError } from "./setup.ts";

let home: string;
let server: Server;
let base: string;
let port: number;

const fakeStreamer: Streamer = {
  streamSimple: (model, _ctx, opts) =>
    (async function* (): AsyncGenerator<StreamEvent> {
      if (opts?.apiKey === "bad") {
        yield { type: "error", reason: "error", error: { errorMessage: "401 invalid x-api-key" } };
        return;
      }
      if (model.id === "thinks-forever") {
        yield { type: "thinking_start" };
        yield { type: "thinking_delta", delta: "hmm" };
        yield { type: "done", reason: "length" };
        return;
      }
      if (model.id === "thinks-then-answers") {
        yield { type: "thinking_start" };
        yield { type: "text_delta", delta: "Ready." };
        yield { type: "done", reason: "stop" };
        return;
      }
      yield { type: "text_delta", delta: `Hi from ${model.provider}/${model.id}.` };
      yield { type: "done", reason: "stop", message: { usage: { input: 10, output: 5 } } };
    })(),
};

const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith("http://127.0.0.1:11434/api/tags")) return Response.json({ models: [{ name: "qwen3:8b" }] });
  // oMLX with its key check on (on its default port, or one the person chose): lists models only for its key.
  if (/^http:\/\/127\.0\.0\.1:(8000|8123)\/v1\/models/.test(url)) {
    const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
    return auth === "Bearer om-key" ? Response.json({ data: [{ id: "Qwen3-8B-4bit" }] }) : Response.json({}, { status: 401 });
  }
  if (url.startsWith("https://api.anthropic.com/v1/models")) return Response.json({ data: [{ id: "claude-x", display_name: "Claude X" }] });
  throw new TypeError("fetch failed");
}) as typeof fetch;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-setup-"));
  server = createGateway({ home, streamer: fakeStreamer, fetch: fakeFetch, env: {} });
  port = await listen(server, 0);
  base = `http://127.0.0.1:${port}`;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  await rm(home, { recursive: true, force: true });
});

const post = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Raw request so we can forge Host/Origin headers (fetch won't let us). */
function rawGet(path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    })
      .on("error", reject)
      .end();
  });
}

describe("setup API", () => {
  it("starts unconfigured", async () => {
    const state = await (await fetch(`${base}/api/setup/state`)).json();
    expect(state).toMatchObject({ configured: false, primary: null });
    expect(state.providers.map((p: { id: string }) => p.id)).toContain("ollama");
  });

  it("detects a running local server", async () => {
    const { detected } = await (await fetch(`${base}/api/setup/detect`)).json();
    expect(detected).toEqual([
      expect.objectContaining({ provider: "ollama", models: [{ id: "qwen3:8b", label: "qwen3:8b" }] }),
      { provider: "omlx", found: "oMLX is running on this computer and asks for its API key" },
    ]);
  });

  it("lists oMLX's models with its key, pasted or saved", async () => {
    const without = await post("/api/setup/models", { provider: "omlx" });
    expect(without.status).toBe(401);
    expect((await without.json()).message).toBe("oMLX on this computer asks for an API key. Enter the one you set in its settings.");
    const pasted = await post("/api/setup/models", { provider: "omlx", apiKey: "om-key" });
    expect((await pasted.json()).models).toEqual([{ id: "Qwen3-8B-4bit", label: "Qwen3-8B-4bit" }]);

    const omlx = async () => (await (await fetch(`${base}/api/setup/state`)).json()).providers.find((p: { id: string }) => p.id === "omlx");
    expect(await omlx()).toMatchObject({ kind: "local", keyOptional: true, hasKey: false });
    await post("/api/setup/save", { provider: "omlx", model: "Qwen3-8B-4bit", apiKey: "om-key" });
    expect(await omlx()).toMatchObject({ hasKey: true });
    // Saved: found again without pasting it, and offered among the models to choose from.
    expect((await (await post("/api/setup/models", { provider: "omlx" })).json()).models).toHaveLength(1);
    const { available } = await (await fetch(`${base}/api/setup/roles`)).json();
    expect(available.map((m: { ref: string }) => m.ref)).toContain("omlx/Qwen3-8B-4bit");
  });

  it("keeps how long Ollama keeps a model loaded, without cancelling what's being made", async () => {
    let changed = 0;
    await new Promise((r) => server.close(r));
    server = createGateway({ home, streamer: fakeStreamer, fetch: fakeFetch, env: {}, onModelsChanged: () => changed++ });
    base = `http://127.0.0.1:${await listen(server, 0)}`;
    const ollama = async () => (await (await fetch(`${base}/api/setup/state`)).json()).providers.find((p: { id: string }) => p.id === "ollama");
    expect(await ollama()).toMatchObject({ keepAlive: "" });
    expect((await (await fetch(`${base}/api/setup/state`)).json()).providers.find((p: { id: string }) => p.id === "lmstudio").keepAlive).toBeUndefined();
    await post("/api/setup/save", { provider: "ollama", model: "qwen3:8b" });
    expect(changed).toBe(1);
    // Not as Ollama reads it, or past what its clock holds (it would turn every request away): refused.
    for (const bad of ["5 minutes", "3000000h", "99999999999"]) expect((await post("/api/setup/save", { provider: "ollama", model: "qwen3:8b", keepAlive: bad })).status).toBe(400);
    await post("/api/setup/save", { provider: "ollama", model: "qwen3:8b", keepAlive: "24h" });
    expect(await ollama()).toMatchObject({ keepAlive: "24h" });
    expect(await readFile(join(home, "openmente.json5"), "utf8")).toContain('"keepAlive": "24h"');
    // Leaving it out keeps it; empty clears it. Neither changes which models make things.
    await post("/api/setup/save", { provider: "ollama", model: "qwen3:8b" });
    expect(await ollama()).toMatchObject({ keepAlive: "24h" });
    await post("/api/setup/save", { provider: "ollama", model: "qwen3:8b", keepAlive: "" });
    expect(await ollama()).toMatchObject({ keepAlive: "" });
    expect(changed).toBe(1);
  });

  it("keeps the port the person set for oMLX", async () => {
    const omlxBase = "http://127.0.0.1:8123/v1";
    await post("/api/setup/save", { provider: "omlx", model: "Qwen3-8B-4bit", apiKey: "om-key", baseUrl: omlxBase });
    const { providers } = await (await fetch(`${base}/api/setup/state`)).json();
    expect(providers.find((p: { id: string }) => p.id === "omlx")).toMatchObject({ baseUrl: omlxBase, hasKey: true });
    // Its saved address and key are used without sending them again.
    expect((await (await post("/api/setup/models", { provider: "omlx" })).json()).models).toHaveLength(1);
    const { detected } = await (await fetch(`${base}/api/setup/detect`)).json();
    expect(detected.map((d: { provider: string }) => d.provider)).toContain("omlx");
    // Back to its default port.
    const back = await (await post("/api/setup/save", { provider: "omlx", model: "Qwen3-8B-4bit", baseUrl: "http://127.0.0.1:8000/v1" })).json();
    expect(back.providers.find((p: { id: string }) => p.id === "omlx").baseUrl).toBe("http://127.0.0.1:8000/v1");
  });

  it("lists models, requiring a key for API providers", async () => {
    expect((await post("/api/setup/models", { provider: "anthropic" })).status).toBe(400);
    const res = await post("/api/setup/models", { provider: "anthropic", apiKey: "sk-1" });
    expect((await res.json()).models).toEqual([{ id: "claude-x", label: "Claude X" }]);
    expect((await post("/api/setup/models", { provider: "lmstudio" })).status).toBe(502);
  });

  it("streams a test completion as server-sent events", async () => {
    const res = await post("/api/setup/test", { provider: "ollama", model: "qwen3:8b" });
    const body = await res.text();
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(body).toContain('event: delta\ndata: {"text":"Hi from ollama/qwen3:8b."}');
    expect(body).toContain("event: done");
  });

  it("reports model errors in the stream", async () => {
    const body = await (await post("/api/setup/test", { provider: "anthropic", model: "claude-x", apiKey: "bad" })).text();
    expect(body).toContain("event: error");
    expect(body).toContain("Anthropic (Claude) rejected that API key.");
  });

  it("reports thinking, and explains when thinking used the whole budget", async () => {
    const ok = await (await post("/api/setup/test", { provider: "ollama", model: "thinks-then-answers" })).text();
    expect(ok.indexOf("event: thinking")).toBeLessThan(ok.indexOf("event: delta"));
    expect(ok).toContain("event: done");
    const cut = await (await post("/api/setup/test", { provider: "ollama", model: "thinks-forever" })).text();
    expect(cut).toContain("whole budget thinking");
  });

  it("rejects Claude subscription tokens on test and save", async () => {
    const test = await post("/api/setup/test", { provider: "anthropic", model: "claude-x", apiKey: "sk-ant-oat01-abc" });
    expect(test.status).toBe(400);
    expect((await test.json()).error).toBe("subscription_token");
    const save = await post("/api/setup/save", { provider: "anthropic", model: "claude-x", apiKey: "sk-ant-oat01-abc" });
    expect(save.status).toBe(400);
  });

  it("saves the primary model and stores the key outside the config", async () => {
    const res = await post("/api/setup/save", { provider: "anthropic", model: "claude-x", apiKey: "sk-secret", fallbacks: ["ollama/qwen3:8b"] });
    expect(await res.json()).toMatchObject({ configured: true, primary: "anthropic/claude-x", fallbacks: ["ollama/qwen3:8b"] });
    const config = await readFile(join(home, "openmente.json5"), "utf8");
    expect(config).toContain('"source": "store"');
    expect(config).not.toContain("sk-secret");
    expect(await readFile(join(home, "credentials.json"), "utf8")).toContain("sk-secret");
  });

  it("says when the models changed, so what was being created with the old ones is cancelled (D107)", async () => {
    let changed = 0;
    await new Promise((r) => server.close(r));
    server = createGateway({ home, streamer: fakeStreamer, fetch: fakeFetch, env: {}, onModelsChanged: () => changed++ });
    base = `http://127.0.0.1:${await listen(server, 0)}`;
    await post("/api/setup/save", { provider: "ollama", model: "qwen3:8b" });
    expect(changed).toBe(1);
    // The same models saved again change nothing.
    await post("/api/setup/save", { provider: "ollama", model: "qwen3:8b" });
    expect(changed).toBe(1);
    await post("/api/setup/save", { provider: "ollama", model: "llama3:8b" });
    expect(changed).toBe(2);
    // A model given a role changes the models too.
    await fetch(`${base}/api/setup/roles`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ drill: "ollama/qwen3:8b" }) });
    expect(changed).toBe(3);
  });

  it("validates input", async () => {
    expect((await post("/api/setup/save", { provider: "anthropic" })).status).toBe(400);
    expect((await post("/api/setup/models", { provider: "x", baseUrl: "file:///etc/passwd" })).status).toBe(400);
    expect((await post("/api/setup/models", { provider: "nope" })).status).toBe(400);
  });
});

describe("friendlyModelError", () => {
  it("maps common provider failures to plain language", () => {
    expect(friendlyModelError('401 {"type":"error","error":{"type":"authentication_error"}}', "Anthropic")).toBe("Anthropic rejected that API key.");
    expect(friendlyModelError("Your credit balance is too low", "Anthropic")).toMatch(/out of credits/);
    expect(friendlyModelError("529 overloaded_error", "Anthropic")).toMatch(/busy/);
    expect(friendlyModelError("404 not_found_error: model: claude-nope", "Anthropic")).toMatch(/doesn't recognize/);
    expect(friendlyModelError("something else", "Anthropic")).toBe("something else");
  });
});

describe("local request guard", () => {
  it("blocks DNS-rebinding hosts and cross-site origins", async () => {
    expect(await rawGet("/api/setup/state", { host: `127.0.0.1:${port}` })).toBe(200);
    expect(await rawGet("/api/setup/state", { host: `localhost:${port}`, origin: "http://localhost:5173" })).toBe(200);
    expect(await rawGet("/api/setup/state", { host: `evil.example:${port}` })).toBe(403);
    expect(await rawGet("/api/setup/state", { host: `127.0.0.1:${port}`, origin: "https://evil.example" })).toBe(403);
  });

  it("requires JSON for state-changing requests", async () => {
    const res = await fetch(`${base}/api/setup/save`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    expect(res.status).toBe(415);
  });
});
