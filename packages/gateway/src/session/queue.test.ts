import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context, Model, SimpleStreamOptions } from "@openclaw/ai";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { SessionPreparer } from "./prepare.ts";
import { LessonQueue } from "./queue.ts";

const LESSON = {
  title: "Lesson",
  intro: "An introduction.",
  sections: [{ heading: "Idea", body: "The idea, explained." }],
  keyIdeas: ["The key idea"],
  cards: [{ front: "What is the key idea?", back: "The key idea" }],
  checkQuestions: [{ question: "Why does it work this way?", rubric: ["Because of the idea"] }],
};

let written: string[] = [];
/** "hang": the model doesn't answer until the request is aborted. "fail": it answers with nothing usable. */
let mode: "answer" | "hang" | "fail" = "answer";
const streamer: Streamer = {
  streamSimple: (_m: Model, ctx: Context, opts?: SimpleStreamOptions) =>
    (async function* (): AsyncGenerator<StreamEvent> {
      if (mode === "hang") {
        await new Promise<void>((resolve) => {
          if (opts?.signal?.aborted) resolve();
          opts?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        throw new Error("aborted");
      }
      if (mode === "fail") throw new Error("The model is out of service.");
      const asked = JSON.stringify(ctx.messages);
      const title = ["Photosynthesis", "Respiration", "Osmosis"].find((t) => asked.includes(t)) ?? "?";
      written.push(title);
      yield { type: "text_delta", delta: JSON.stringify({ ...LESSON, title }) };
      yield { type: "done", reason: "stop" };
    })(),
};

let home: string;
let store: Store;
let preparer: SessionPreparer;
let queue: LessonQueue;
let server: Server;
let base: string;
let slug: string;
let goalId: string;
const concept: Record<string, string> = {};

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "om-queue-"));
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/a" } }), home);
  store = new Store(statePath(home));
  store.saveProfile({ name: "Ada", language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 30 }] });
  const goal = store.createGoal({ kind: "competence", statement: "Biology basics", weeklyHours: 1, targetLevel: "working", mode: "relaxed", language: "en" });
  goalId = goal.id;
  slug = goal.slug;
  // A non-practice pack keeps these tests to the lesson (no SymPy needed).
  for (const title of ["Photosynthesis", "Respiration", "Osmosis"]) concept[title] = store.addConcept(goal.id, { title, pack: "general", masteryCriteria: `Explain ${title}` });
  preparer = new SessionPreparer({ store, streamer, home });
  queue = new LessonQueue(store, preparer);
  queue.start();
  server = createGateway({ home, store, streamer, preparer, lessonQueue: queue });
  base = `http://127.0.0.1:${await listen(server, 0)}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  store.close();
  await rm(home, { recursive: true, force: true });
});
beforeEach(async () => {
  mode = "answer";
  queue.hold(false);
  await queue.settled();
  for (const q of store.lessonQueue()) store.dequeueLesson(q.id);
  written = [];
});

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as { items: { id: string; conceptTitle: string; state: string; stage: string | null; message: string | null; sessionId: string | null }[]; held: boolean } };
};
const add = (title: string) => call("POST", "/api/lesson-queue", { goal: slug, conceptId: concept[title] });
const list = async () => (await call("GET", "/api/lesson-queue")).body;
const until = async (ok: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 10));
};

describe("the lesson queue", () => {
  it("builds the lessons asked for one after another, each kept apart until it is started", async () => {
    await add("Photosynthesis");
    await add("Respiration");
    // The same lesson asked for twice is one lesson.
    await add("Photosynthesis");
    await queue.settled();
    const { items } = await list();
    expect(items.map((i) => [i.conceptTitle, i.state, i.message])).toEqual([
      ["Photosynthesis", "ready", null],
      ["Respiration", "ready", null],
    ]);
    expect(written).toEqual(["Photosynthesis", "Respiration"]);
    // Neither is the goal's current lesson, and neither was thrown away by the other.
    const shown = (await (await fetch(`${base}/api/goals/${slug}/session`)).json()) as { session: unknown };
    expect(shown.session).toBeNull();
    for (const i of items) expect(store.session(i.sessionId!).status).toBe("ready");
  });

  it("hands a queued lesson over when it is studied, without writing it again; the others stay", async () => {
    await add("Photosynthesis");
    await add("Respiration");
    await queue.settled();
    const before = written.length;
    const sse = await (await fetch(`${base}/api/goals/${slug}/session/prepare`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ conceptId: concept.Respiration }) })).text();
    const done = JSON.parse(/event: done\ndata: (.*)\n/.exec(sse)![1]!) as { session: { id: string; lesson: { title: string } } };
    expect(done.session.lesson.title).toBe("Respiration");
    expect(written.length).toBe(before);
    expect((await list()).items.map((i) => i.conceptTitle)).toEqual(["Photosynthesis"]);
    expect(store.currentSession(goalId)?.id).toBe(done.session.id);
  });

  it("is held while models are changed: the lesson being built is built again afterwards", async () => {
    mode = "hang";
    await add("Osmosis");
    await until(async () => (await list()).items[0]?.state === "building");
    const held = (await call("POST", "/api/lesson-queue/hold", { held: true })).body;
    expect(held.held).toBe(true);
    await queue.settled();
    expect((await list()).items.map((i) => i.state)).toEqual(["waiting"]);
    mode = "answer";
    // Nothing starts while it is held.
    await add("Photosynthesis");
    await new Promise((r) => setTimeout(r, 50));
    expect((await list()).items.map((i) => i.state)).toEqual(["waiting", "waiting"]);
    await call("POST", "/api/lesson-queue/hold", { held: false });
    await until(async () => (await list()).items.every((i) => i.state === "ready"));
    expect(written).toEqual(["Osmosis", "Photosynthesis"]);
  });

  it("takes a lesson out, stopping it if it is being built; says why one failed, and builds it again on retry", async () => {
    mode = "hang";
    await add("Osmosis");
    await until(async () => (await list()).items[0]?.state === "building");
    const id = (await list()).items[0]!.id;
    expect((await call("DELETE", `/api/lesson-queue/${id}`)).body.items).toEqual([]);
    await queue.settled();
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sessions WHERE shelved = 1 AND status = 'ready'")!.n).toBe(store.lessonQueue().length);

    mode = "fail";
    await add("Respiration");
    await queue.settled();
    const failed = (await list()).items[0]!;
    expect(failed.state).toBe("failed");
    expect(failed.message).toBeTruthy();
    mode = "answer";
    await call("POST", `/api/lesson-queue/${failed.id}/retry`, {});
    await queue.settled();
    expect((await list()).items.map((i) => i.state)).toEqual(["ready"]);
  });

  it("goes on for a learner who isn't the one shown, and picks up after the app is closed", async () => {
    await add("Osmosis");
    await queue.settled();
    // Another learner is shown: the first learner's lesson is still built.
    store.addLearner({ name: "Ben", language: "en", timezone: "UTC", slots: [] });
    expect(store.currentLearner()?.name).toBe("Ben");
    await add("Respiration");
    await queue.settled();
    expect((await list()).items.map((i) => i.state)).toEqual(["ready", "ready"]);
    // A lesson left "building" when the app stopped is built again when it starts.
    await add("Photosynthesis");
    await queue.settled();
    const last = store.lessonQueue().find((q) => q.conceptTitle === "Photosynthesis")!;
    store.updateQueueItem(last.id, { state: "building", sessionId: null });
    const again = new LessonQueue(store, preparer);
    again.start();
    await again.settled();
    expect(store.queueItem(last.id).state).toBe("ready");
  });

  it("moves a lesson, and refuses one that can't be studied", async () => {
    mode = "hang";
    queue.hold(true);
    await add("Photosynthesis");
    await add("Respiration");
    const second = (await list()).items[1]!.id;
    expect((await call("POST", `/api/lesson-queue/${second}/move`, { by: -1 })).body.items.map((i) => i.conceptTitle)).toEqual(["Respiration", "Photosynthesis"]);
    expect((await call("POST", "/api/lesson-queue", { goal: slug, conceptId: "nope" })).status).toBe(404);
    expect((await call("POST", "/api/lesson-queue/nope/retry", {})).status).toBe(404);
  });
});
