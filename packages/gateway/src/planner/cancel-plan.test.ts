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

describe("cancelling roadmap building", () => {
  it("closing the request aborts the planner's model call, skips the fallback, and saves nothing", async () => {
    const goal = store.createGoal({ kind: "competence", statement: "Learn statistics", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
    const req = request({ host: "127.0.0.1", port, method: "POST", path: `/api/goals/${goal.slug}/plan`, headers: { "content-type": "application/json", host: `127.0.0.1:${port}` } });
    req.on("error", () => {});
    req.end("{}");
    await new Promise((r) => setTimeout(r, 100));
    expect(modelCalls).toBe(1);

    req.destroy(); // what the browser does when the learner presses Cancel
    await new Promise((r) => setTimeout(r, 100));
    expect(aborted).toBe(1);
    expect(modelCalls).toBe(1); // the fallback model was never asked
    expect(store.currentPlan(goal.id)).toBeUndefined();
    expect(store.journal(goal.id).some((j) => j.kind === "plan")).toBe(false);
  });
});
