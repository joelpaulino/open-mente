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
import { whyNotStudyable } from "../api/session.ts";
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
// No rest between lessons here; one test sets it.
const queueOpts = () => ({ studyable: (g: string, c: string) => whyNotStudyable(store, g, c), gapMs: 0 });

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "om-queue-"));
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/a" } }), home);
  store = new Store(statePath(home));
  store.saveProfile({ name: "Ada", language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 30 }] });
  const goal = store.createGoal({ kind: "competence", statement: "Biology basics", weeklyHours: 1, targetLevel: "working", mode: "relaxed", language: "en" });
  goalId = goal.id;
  slug = goal.slug;
  // A non-practice pack keeps these tests to the lesson (no SymPy needed).
  for (const title of ["Photosynthesis", "Respiration", "Osmosis", "Diffusion", "Mitosis", "Meiosis"]) concept[title] = store.addConcept(goal.id, { title, pack: "general", masteryCriteria: `Explain ${title}` });
  preparer = new SessionPreparer({ store, streamer, home });
  queue = new LessonQueue(store, preparer, queueOpts());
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
  // Each test starts with no lesson under way or ready for the goal.
  store.db.run("UPDATE sessions SET status = 'discarded' WHERE goal_id = ? AND status IN ('ready','active','preparing','failed')", goalId);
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

  it("is held while models are changed: nothing new starts; changing them cancels the lesson being built, which is built again afterwards", async () => {
    mode = "hang";
    await add("Osmosis");
    await until(async () => (await list()).items[0]?.state === "building");
    const held = (await call("POST", "/api/lesson-queue/hold", { held: true })).body;
    expect(held.held).toBe(true);
    // Just opening the model settings throws nothing away.
    await new Promise((r) => setTimeout(r, 50));
    expect((await list()).items.map((i) => i.state)).toEqual(["building"]);
    await add("Photosynthesis");
    // The models change: the lesson being built is cancelled, and waits; when the change is done, it is built with them.
    // (The model answers from now on: only the lesson stopped and built again can finish.)
    mode = "answer";
    queue.modelsChanged();
    await until(async () => (await list()).items[0]?.state === "waiting");
    expect((await list()).items.map((i) => i.state)).toEqual(["waiting", "waiting"]);
    await call("POST", "/api/lesson-queue/hold", { held: false });
    await until(async () => (await list()).items.every((i) => i.state === "ready"));
    expect(written).toEqual(["Osmosis", "Photosynthesis"]);
    // Nothing starts while it is held.
    await call("POST", "/api/lesson-queue/hold", { held: true });
    await add("Respiration");
    await new Promise((r) => setTimeout(r, 50));
    expect((await list()).items.find((i) => i.conceptTitle === "Respiration")!.state).toBe("waiting");
    // Let go without changing them: it goes on.
    await call("POST", "/api/lesson-queue/hold", { held: false });
    await queue.settled();
    expect((await list()).items.map((i) => i.state)).toEqual(["ready", "ready", "ready"]);
  });

  it("fails a lesson whose concept can't be studied any more; throws away one whose concept is gone; hands the next one to Start", async () => {
    await call("POST", "/api/lesson-queue/hold", { held: true });
    await add("Osmosis");
    store.db.run("UPDATE concepts SET big = 1 WHERE id = ?", concept.Osmosis!);
    await call("POST", "/api/lesson-queue/hold", { held: false });
    await queue.settled();
    const [failed] = (await list()).items;
    expect(failed).toMatchObject({ state: "failed" });
    expect(failed!.message).toMatch(/big topic/);
    store.db.run("UPDATE concepts SET big = 0 WHERE id = ?", concept.Osmosis!);
    await call("DELETE", `/api/lesson-queue/${failed!.id}`);
    // The roadmap's next concept, queued and built: "Start session" (no concept chosen) opens it as built.
    const next = store.concepts(goalId).find((c) => c.status !== "mastered")!.title;
    await add(next);
    await queue.settled();
    const built = (await list()).items[0]!.sessionId!;
    const before = written.length;
    const started = await preparer.ensure(goalId);
    expect(started.id).toBe(built);
    expect(written.length).toBe(before);
    // A queued lesson whose place in the queue went with its concept is thrown away.
    await add("Osmosis");
    await queue.settled();
    const orphan = (await list()).items.find((i) => i.conceptTitle === "Osmosis")!.sessionId!;
    store.db.run("DELETE FROM lesson_queue WHERE session_id = ?", orphan);
    await list();
    expect(store.session(orphan).status).toBe("discarded");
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
    const again = new LessonQueue(store, preparer, queueOpts());
    again.start();
    await again.settled();
    expect(store.queueItem(last.id).state).toBe("ready");
  });

  it("keeps a queued lesson as built until it is started; refuses one already ready; lets go of one studied another way", async () => {
    await add("Osmosis");
    await queue.settled();
    const built = (await list()).items[0]!.sessionId!;
    // What the learner did meanwhile (a flashcard, an answer) doesn't make it out of date.
    store.db.run("UPDATE sessions SET inputs_hash = 'changed since' WHERE id = ?", built);
    expect(preparer.isFresh(store.session(built))).toBe(true);
    // A lesson on a concept that is ready already isn't queued again.
    await fetch(`${base}/api/goals/${slug}/session/prepare`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ conceptId: concept.Osmosis }) });
    const again = await add("Osmosis");
    expect(again.status).toBe(409);
    // Queued, then studied another way before it was started: the queued one is let go.
    await add("Respiration");
    await queue.settled();
    const queued = (await list()).items.find((i) => i.conceptTitle === "Respiration")!;
    store.db.run("UPDATE sessions SET prepared_at = '2000-01-01T00:00:00.000Z' WHERE id = ?", queued.sessionId);
    const other = store.createSession(goalId, "h", { focus: { conceptId: concept.Respiration } });
    store.updateSession(other, { status: "active", startedAt: true });
    expect((await list()).items.map((i) => i.conceptTitle)).not.toContain("Respiration");
    expect(store.session(queued.sessionId!).status).toBe("discarded");
    store.updateSession(other, { status: "done" });
  });

  it("starts the lesson asked for, focus and all; a handed-over lesson is judged like any other from then on", async () => {
    await call("POST", "/api/lesson-queue", { goal: slug, conceptId: concept.Osmosis, context: "only water potential" });
    await add("Osmosis");
    await queue.settled();
    const rows = (await list()).items;
    expect(rows).toHaveLength(2);
    const plain = rows.find((r) => !("context" in r) || !(r as { context?: string | null }).context)!;
    const started = await preparer.ensure(goalId, undefined, false, concept.Osmosis!, null);
    expect(started.id).toBe(plain.sessionId);
    // The lesson with the focus is still in the queue.
    expect((await list()).items).toHaveLength(1);
    // Off the shelf, it is the current lesson as of now; later changes can make it out of date like any other.
    expect((started.blueprint as { queued?: boolean }).queued).toBeUndefined();
    expect(preparer.isFresh(store.session(started.id))).toBe(true);
    store.db.run("UPDATE sessions SET inputs_hash = 'changed since' WHERE id = ?", started.id);
    expect(preparer.isFresh(store.session(started.id))).toBe(false);
  });

  it("sets a lesson aside when another is opened, and goes back to it as it was (PK1)", async () => {
    // A lesson under way on one concept; two more built by the queue.
    const first = await preparer.ensure(goalId, undefined, false, concept.Photosynthesis!, null);
    store.updateSession(first.id, { status: "active", startedAt: true, progress: { step: "check" } });
    await add("Respiration");
    await add("Osmosis");
    await queue.settled();
    // Opening one sets the lesson under way aside; opening the other sets that one aside, ready as it was built.
    const second = await preparer.ensure(goalId, undefined, false, concept.Respiration!, null);
    const third = await preparer.ensure(goalId, undefined, false, concept.Osmosis!, null);
    expect(store.currentSession(goalId)?.id).toBe(third.id);
    await list(); // tidies the queue: what was set aside stays
    const shelf = (id: string) => store.db.get<{ status: string; shelved: number }>("SELECT status, shelved FROM sessions WHERE id = ?", id);
    expect(shelf(first.id)).toEqual({ status: "active", shelved: 1 });
    expect(shelf(second.id)).toEqual({ status: "ready", shelved: 1 });
    const state = (await (await fetch(`${base}/api/goals/${slug}/session`)).json()) as { parked: { conceptId: string; status: string }[] };
    expect(state.parked).toEqual([
      { conceptId: concept.Photosynthesis, status: "active" },
      { conceptId: concept.Respiration, status: "ready" },
    ]);
    // Going back to each is that lesson, where the learner left it: nothing is written again.
    const back = await preparer.ensure(goalId, undefined, false, concept.Photosynthesis!, null);
    expect(back.id).toBe(first.id);
    expect(back.progress).toEqual({ step: "check" });
    expect((await preparer.ensure(goalId, undefined, false, concept.Respiration!, null)).id).toBe(second.id);
    expect(written).toEqual(["Photosynthesis", "Respiration", "Osmosis"]);
  });

  it("takes a lesson set aside as the next lesson when it is next; finds one with a focus; isn't queued again (PK1)", async () => {
    // Under way on the roadmap's next concept, then set aside for another, which is then finished.
    const first = await preparer.ensure(goalId, undefined, false, concept.Photosynthesis!, null);
    store.updateSession(first.id, { status: "active", startedAt: true });
    const other = await preparer.ensure(goalId, undefined, false, concept.Respiration!, null);
    store.updateSession(other.id, { status: "done", endedAt: true });
    expect(preparer.shelvedNext(goalId)?.id).toBe(first.id); // the scheduler prepares nothing
    expect((await preparer.ensure(goalId)).id).toBe(first.id);
    // A lesson with a focus, set aside before it was started: its row (no focus asked) opens it.
    const focused = await preparer.ensure(goalId, undefined, false, concept.Osmosis!, "only water potential");
    await preparer.ensure(goalId, undefined, false, concept.Respiration!, null);
    // The queue doesn't build it again.
    const queued = await add("Osmosis");
    expect(queued.status).toBe(409);
    expect(JSON.stringify(queued.body)).toContain("is ready already: Start it.");
    expect((await preparer.ensure(goalId, undefined, false, concept.Osmosis!, null)).id).toBe(focused.id);
    expect(written).toEqual(["Photosynthesis", "Respiration", "Osmosis", "Respiration"]);
  });

  it("removes a lesson set aside, and only that one (PK1)", async () => {
    const first = await preparer.ensure(goalId, undefined, false, concept.Photosynthesis!, null);
    store.updateSession(first.id, { status: "active", startedAt: true });
    const current = await preparer.ensure(goalId, undefined, false, concept.Respiration!, null);
    const removed = await call("POST", `/api/goals/${slug}/session/parked/remove`, { conceptId: concept.Photosynthesis });
    expect((removed.body as unknown as { removed: number }).removed).toBe(1);
    expect(store.session(first.id).status).toBe("discarded");
    expect(store.currentSession(goalId)?.id).toBe(current.id); // the lesson shown is left alone
    expect(preparer.parked(goalId)).toEqual([]);
    // Two set aside on one concept (one under way, one with a focus, not started): the one under way goes, alone.
    const underWay = await preparer.ensure(goalId, undefined, false, concept.Photosynthesis!, null);
    store.updateSession(underWay.id, { status: "active", startedAt: true });
    const focused = await preparer.ensure(goalId, undefined, false, concept.Photosynthesis!, "only the light reactions");
    await preparer.ensure(goalId, undefined, false, concept.Osmosis!, null);
    await call("POST", `/api/goals/${slug}/session/parked/remove`, { conceptId: concept.Photosynthesis });
    expect(store.session(underWay.id).status).toBe("discarded");
    expect(preparer.parked(goalId).map((p) => p.id)).toEqual([current.id, focused.id]); // Respiration, set aside on the way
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

  it("holds five lessons at most", async () => {
    queue.hold(true);
    for (const title of ["Photosynthesis", "Respiration", "Osmosis", "Diffusion", "Mitosis"]) expect((await add(title)).status).toBe(200);
    const sixth = await add("Meiosis");
    expect(sixth.status).toBe(409);
    expect(JSON.stringify(sixth.body)).toContain("The queue holds 5 lessons at most");
    // The same lesson asked for again is still the one in the queue, not a sixth.
    expect((await add("Osmosis")).status).toBe(200);
    expect((await list()).items).toHaveLength(5);
  });

  it("rests between one lesson and the next", async () => {
    queue.hold(true);
    store.enqueueLesson(goalId, concept["Photosynthesis"]!, null);
    store.enqueueLesson(goalId, concept["Respiration"]!, null);
    const resting = new LessonQueue(store, preparer, { ...queueOpts(), gapMs: 300 });
    resting.start();
    await resting.settled();
    expect(store.lessonQueue().map((q) => q.state)).toEqual(["ready", "waiting"]);
    await until(() => store.lessonQueue()[1]!.state !== "waiting");
    await resting.settled();
    expect(store.lessonQueue().map((q) => q.state)).toEqual(["ready", "ready"]);
  });
});
