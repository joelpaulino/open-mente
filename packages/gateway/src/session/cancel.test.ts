import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context, Model, SimpleStreamOptions } from "@openclaw/ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import { CancelledError, type StreamEvent, type Streamer } from "../models/runtime.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { SessionPreparer } from "./prepare.ts";

const LESSON = {
  title: "Photosynthesis",
  intro: "How plants turn light into sugar.",
  sections: [{ heading: "Idea", body: "Light energy drives sugar synthesis." }],
  keyIdeas: ["Light reactions make ATP and NADPH"],
  cards: [{ front: "Where does photosynthesis happen?", back: "Chloroplasts" }],
  checkQuestions: [{ question: "Why do plants need light?", rubric: ["Energy for the light reactions"] }],
};

let lessonsWritten = 0;
/** "hang" mode: the model never answers until the request is aborted. */
let hang = false;
const streamer: Streamer = {
  streamSimple: (_m: Model, _ctx: Context, opts?: SimpleStreamOptions) =>
    (async function* (): AsyncGenerator<StreamEvent> {
      if (hang) {
        await new Promise<void>((resolve) => {
          if (opts?.signal?.aborted) resolve();
          opts?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        throw new Error("aborted");
      }
      lessonsWritten++;
      yield { type: "text_delta", delta: JSON.stringify({ ...LESSON, title: `Photosynthesis v${lessonsWritten}` }) };
      yield { type: "done", reason: "stop" };
    })(),
};

let home: string;
let store: Store;
let preparer: SessionPreparer;
let server: Server;
let base: string;
let goalId: string;
let slug: string;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "om-cancel-"));
  // Two models in the chain: a cancelled call must not fall back to the second one.
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/a", fallbacks: ["ollama/b"] } }), home);
  store = new Store(statePath(home));
  store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 30 }] });
  const goal = store.createGoal({ kind: "competence", statement: "Biology basics", weeklyHours: 1, targetLevel: "working", mode: "relaxed", language: "en" });
  goalId = goal.id;
  slug = goal.slug;
  // A non-practice pack keeps this test to the lesson step (no SymPy needed).
  store.addConcept(goal.id, { title: "Photosynthesis", pack: "general", masteryCriteria: "Explain the light and dark reactions" });
  preparer = new SessionPreparer({ store, streamer, home });
  server = createGateway({ home, store, streamer, preparer });
  base = `http://127.0.0.1:${await listen(server, 0)}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  store.close();
  await rm(home, { recursive: true, force: true });
});

const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("cancelling and regenerating sessions", () => {
  it("cancel stops an in-flight preparation without failing over, and discards the half-made session", async () => {
    hang = true;
    // Capture the outcome now so the rejection is handled the moment it happens.
    const outcome = preparer.prepare(goalId).then(() => null, (e: unknown) => e);
    await new Promise((r) => setTimeout(r, 50));
    expect(preparer.isPreparing(goalId)).toBe(true);

    const res = await (await post(`/api/goals/${slug}/session/cancel`)).json();
    expect(res).toEqual({ cancelled: true });
    expect(await outcome).toBeInstanceOf(CancelledError);
    expect(preparer.isPreparing(goalId)).toBe(false);
    const last = store.db.get<{ status: string; error: string }>("SELECT status, error FROM sessions ORDER BY created_at DESC LIMIT 1")!;
    expect(last).toEqual({ status: "discarded", error: "Cancelled." });
    expect(lessonsWritten).toBe(0); // the fallback model was never asked
    expect((await (await post(`/api/goals/${slug}/session/cancel`)).json()).cancelled).toBe(false);
  });

  it("streams a 'cancelled' event to a client that was waiting on the preparation", async () => {
    hang = true;
    const pending = post(`/api/goals/${slug}/session/prepare`).then((r) => r.text());
    await new Promise((r) => setTimeout(r, 50));
    await post(`/api/goals/${slug}/session/cancel`);
    const sse = await pending;
    expect(sse).toContain("event: cancelled");
    expect(sse).not.toContain("event: error");
  });

  it("try again: preparing after a cancel works", async () => {
    hang = false;
    const sse = await (await post(`/api/goals/${slug}/session/prepare`)).text();
    expect(sse).toContain("event: done");
    expect(store.currentSession(goalId)!.status).toBe("ready");
  });

  it("regenerate replaces a ready session with a new one", async () => {
    const before = store.currentSession(goalId)!;
    // Without regenerate, the same fresh session comes back.
    const same = JSON.parse(/event: done\ndata: (.*)\n/.exec(await (await post(`/api/goals/${slug}/session/prepare`)).text())![1]!);
    expect(same.session.id).toBe(before.id);

    const sse = await (await post(`/api/goals/${slug}/session/prepare`, { regenerate: true })).text();
    const { session } = JSON.parse(/event: done\ndata: (.*)\n/.exec(sse)![1]!);
    expect(session.id).not.toBe(before.id);
    expect(session.lesson.title).not.toBe((before.assets as { lesson: { title: string } }).lesson.title);
    expect(store.session(before.id).status).toBe("discarded");
  });

  it("regenerate also replaces a session already in progress", async () => {
    const current = store.currentSession(goalId)!;
    await post(`/api/sessions/${current.id}/start`);
    expect(store.session(current.id).status).toBe("active");
    await (await post(`/api/goals/${slug}/session/prepare`, { regenerate: true })).text();
    expect(store.session(current.id).status).toBe("discarded");
    expect(store.currentSession(goalId)!.status).toBe("ready");
  });
});
