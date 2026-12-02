import { mkdtemp, rm } from "node:fs/promises";
import { request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context, Model, SimpleStreamOptions } from "@openclaw/ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";

let modelCalls = 0;
let aborted = 0;
/** A planner model that never answers until its request is aborted. */
const streamer: Streamer = {
  streamSimple: (_m: Model, _c: Context, opts?: SimpleStreamOptions) =>
    (async function* (): AsyncGenerator<StreamEvent> {
      modelCalls++;
      await new Promise<void>((resolve) => opts?.signal?.addEventListener("abort", () => resolve(), { once: true }));
      aborted++;
      throw new Error("aborted");
    })(),
};

let home: string;
let store: Store;
let server: Server;
let port: number;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "om-plan-cancel-"));
  // A fallback model too: cancelling must not move on to it.
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/a", fallbacks: ["ollama/b"] } }), home);
  store = new Store(statePath(home));
  store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 60 }] });
  server = createGateway({ home, store, streamer });
  port = await listen(server, 0);
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  store.close();
  await rm(home, { recursive: true, force: true });
});

const json = { "content-type": "application/json" };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("roadmap building belongs to the gateway (D59)", () => {
  it("a closed request (a reload) doesn't stop it; the page can ask and listen again; Cancel stops it, skips the fallback and saves nothing", async () => {
    const goal = store.createGoal({ kind: "competence", statement: "Learn statistics", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
    const base = `http://127.0.0.1:${port}/api/goals/${goal.slug}`;
    const req = request({ host: "127.0.0.1", port, method: "POST", path: `/api/goals/${goal.slug}/plan`, headers: { ...json, host: `127.0.0.1:${port}` } });
    req.on("error", () => {});
    req.end("{}");
    await wait(100);
    expect(modelCalls).toBe(1);

    req.destroy(); // what the browser does on a reload
    await wait(100);
    expect(aborted).toBe(0);
    expect((await (await fetch(`${base}/plan`)).json()).build).toMatchObject({ building: true, last: null });

    // Back after the reload: the same build is joined, not a second one started.
    const again = await fetch(`${base}/plan`, { method: "POST", headers: json, body: "{}" });
    await wait(100);
    expect(modelCalls).toBe(1);

    expect(await (await fetch(`${base}/plan/cancel`, { method: "POST", headers: json, body: "{}" })).json()).toEqual({ cancelled: true });
    expect(await again.text()).toContain("event: cancelled");
    expect(aborted).toBe(1);
    expect(modelCalls).toBe(1); // the fallback model was never asked
    expect(store.currentPlan(goal.id)).toBeUndefined();
    expect(store.journal(goal.id).some((j) => j.kind === "plan")).toBe(false);
    expect((await (await fetch(`${base}/plan`)).json()).build).toEqual({ building: false, progress: null, last: { state: "cancelled" } });
    expect(await (await fetch(`${base}/plan/cancel`, { method: "POST", headers: json, body: "{}" })).json()).toEqual({ cancelled: false });
    // Listening again after it ended never starts a build.
    expect(await (await fetch(`${base}/plan`, { method: "POST", headers: json, body: JSON.stringify({ join: true }) })).text()).toContain("event: cancelled");
    expect(modelCalls).toBe(1);
  });

  it("a build nothing is known of (the gateway restarted) is reported, not started again; deleting a goal stops its build", async () => {
    const goal = store.createGoal({ kind: "competence", statement: "Learn topology", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
    const base = `http://127.0.0.1:${port}/api/goals/${goal.slug}`;
    const calls = modelCalls;
    const joined = await (await fetch(`${base}/plan`, { method: "POST", headers: json, body: JSON.stringify({ join: true }) })).text();
    expect(joined).toContain("event: error");
    expect(joined).toContain("interrupted");
    expect(modelCalls).toBe(calls);

    const stopped = aborted;
    const building = fetch(`${base}/plan`, { method: "POST", headers: json, body: "{}" });
    await wait(100);
    expect(modelCalls).toBe(calls + 1);
    expect((await fetch(base, { method: "DELETE", headers: json, body: "{}" })).status).toBe(200);
    expect(aborted).toBe(stopped + 1);
    expect(await (await building).text()).toContain("event: cancelled");
  });
});
