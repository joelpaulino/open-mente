import { mkdtemp, rm, stat } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Model } from "@openclaw/ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, loadConfig, saveConfig } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { UsageLedger } from "../usage/ledger.ts";
import { goalDir } from "../workspace/write.ts";

let home: string;
let store: Store;
let server: Server;
let base: string;
let prompts: { system: string; user: string }[];
let replies: string[];
const json = { "content-type": "application/json" };
const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: "POST", headers: json, body: JSON.stringify(body) });
/** Ask, and read the streamed reply's events. */
const ask = async (question: string) => {
  const text = await (await post("/api/advisor", { question })).text();
  const events = [...text.matchAll(/event: (\w+)\ndata: (.*)\n\n/g)].map((m) => ({ event: m[1]!, data: JSON.parse(m[2]!) as { text?: string; message?: string } }));
  return { events, reply: events.filter((e) => e.event === "delta").map((e) => e.data.text).join("") };
};

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-advisor-"));
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
  store = new Store(statePath(home));
  store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 120 }] });
  store.createGoal({ kind: "competence", statement: "Become competent at linear algebra", weeklyHours: 6, targetLevel: "proficient", mode: "relaxed", language: "en" });
  prompts = [];
  replies = [];
  const streamer: Streamer = {
    streamSimple: (_model: Model, ctx) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        const content = ctx.messages[0]!.content;
        prompts.push({ system: ctx.systemPrompt ?? "", user: typeof content === "string" ? content : "" });
        const reply = replies.shift() ?? "Nothing queued.";
        // In two pieces, as a model streams.
        yield { type: "text_delta", delta: reply.slice(0, 10) };
        yield { type: "text_delta", delta: reply.slice(10) };
        yield { type: "done", reason: "stop" };
      })(),
  };
  server = createGateway({ home, store, streamer, ledger: new UsageLedger(store.db, { config: () => loadConfig(home) }) });
  base = `http://127.0.0.1:${await listen(server, 0)}`;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  store.close();
  await rm(home, { recursive: true, force: true });
});

describe("the advisor (AD1, AD2)", () => {
  it("answers as a tutor does, streamed, told it plans courses and shown the learner's goals; the turn is kept, with what a reply costs", async () => {
    replies.push("What draws you to music, and how much time do you have a week?");
    const { events, reply } = await ask("I'd like to learn something about music");
    expect(events.map((e) => e.event)).toEqual(["delta", "delta", "done"]);
    expect(reply).toBe("What draws you to music, and how much time do you have a week?");
    expect(prompts[0]!.system).toContain("learning advisor");
    expect(prompts[0]!.system).toContain("GOAL: <what they would learn");
    expect(prompts[0]!.system).toContain('"Become competent at linear algebra": no roadmap yet; 6 h a week; target proficient; active');
    const view = await (await fetch(`${base}/api/advisor`)).json();
    expect(view.messages.map((m: { role: string; text: string }) => [m.role, m.text])).toEqual([
      ["user", "I'd like to learn something about music"],
      ["assistant", "What draws you to music, and how much time do you have a week?"],
    ]);
    expect(view.ask.model).toBe("ollama/test");
    expect(view.ask.estimate).toBeTruthy();

    // The next question goes with the conversation so far.
    replies.push("Good.");
    await ask("Piano, two hours a week");
    expect(prompts[1]!.user).toBe("Conversation so far:\nLearner: I'd like to learn something about music\n\nAdvisor: What draws you to music, and how much time do you have a week?\n\nLearner: Piano, two hours a week");
  });

  it("starts a course it proposed with no model call, once, as an ordinary goal with a folder", async () => {
    const calls = prompts.length;
    const { slug } = await (await post("/api/advisor/goals", { title: "Read sheet music fluently", why: "You want to play from scores." })).json();
    expect(prompts).toHaveLength(calls);
    const goal = store.getGoal(slug);
    expect(goal).toMatchObject({ statement: "Read sheet music fluently", why: "You want to play from scores.", kind: "competence", weeklyHours: 3, targetLevel: "working", mode: "relaxed" });
    expect(await stat(goalDir(home, slug))).toBeTruthy();
    // Again, or a goal of that name already there (case aside): the same goal.
    expect((await (await post("/api/advisor/goals", { title: "read sheet music FLUENTLY", why: "" })).json()).slug).toBe(slug);
    expect((await (await post("/api/advisor/goals", { title: "Become competent at Linear Algebra." })).json()).slug).toBe(store.listGoals()[0]!.slug);
    expect(store.listGoals()).toHaveLength(2);
    expect((await post("/api/advisor/goals", { title: "x" })).status).toBe(400);
  });

  it("shows a reply from before AD2 with its proposed goals as GOAL lines, and clears the conversation on request", async () => {
    const learner = store.currentLearner()!;
    store.db.run("INSERT INTO advisor_messages (learner_id, role, text, data, created_at) VALUES (?, 'advisor', 'Try this.', ?, '2026-12-10T00:00:00Z')", learner.id, JSON.stringify({ goals: [{ statement: "Draw portraits", why: "You like faces." }] }));
    const view = await (await fetch(`${base}/api/advisor`)).json();
    expect(view.messages[0]).toMatchObject({ role: "assistant", text: "Try this.\nGOAL: Draw portraits | You like faces." });
    expect((await (await fetch(`${base}/api/advisor`, { method: "DELETE", headers: json, body: "{}" })).json()).messages).toEqual([]);
    expect((await (await fetch(`${base}/api/advisor`)).json()).messages).toEqual([]);
  });
});
