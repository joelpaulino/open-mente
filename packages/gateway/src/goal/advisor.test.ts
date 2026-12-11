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
let replies: unknown[];
const json = { "content-type": "application/json" };
const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: "POST", headers: json, body: JSON.stringify(body) });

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
        yield { type: "text_delta", delta: "```json\n" + JSON.stringify(replies.shift() ?? { reply: "Nothing queued." }) + "\n```" };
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

describe("the advisor on the home page (AD1)", () => {
  it("asks about interests first, shown the learner's goals; the conversation is kept, with what a message costs", async () => {
    replies.push({ reply: "What draws you to it, and how much time do you have a week?", goals: [] });
    const { messages } = await (await post("/api/advisor", { question: "I'd like to learn something about music" })).json();
    expect(messages.map((m: { role: string }) => m.role)).toEqual(["user", "advisor"]);
    expect(messages[1]).toMatchObject({ text: "What draws you to it, and how much time do you have a week?", goals: [] });
    expect(prompts[0]!.user).toContain('"Become competent at linear algebra": no roadmap yet; 6 h a week; target proficient');
    expect(prompts[0]!.system).toContain("learning advisor");
    const view = await (await fetch(`${base}/api/advisor`)).json();
    expect(view.messages).toHaveLength(2);
    expect(view.ask.model).toBe("ollama/test");
    expect(view.ask.estimate).toBeTruthy();
  });

  it("proposes goals, which are started only when asked (no model call), once, as ordinary goals with a folder", async () => {
    replies.push({
      reply: "Start with reading music, then harmony.",
      goals: [
        { statement: "Read sheet music fluently", why: "You want to play from scores.", kind: "skill", weeklyHours: 2, targetLevel: "working" },
        { statement: "x", why: "too short to be a goal" },
        { statement: "Understand basic harmony", why: "It explains why chords work.", kind: "nonsense", weeklyHours: "lots", targetLevel: "working" },
      ],
    });
    const { messages } = await (await post("/api/advisor", { question: "Piano, 2 hours a week, I can't read music yet" })).json();
    const reply = messages[1];
    expect(reply.goals.map((g: { statement: string }) => g.statement)).toEqual(["Read sheet music fluently", "Understand basic harmony"]);
    // What can't be read falls back to a default; nothing is started yet.
    expect(reply.goals[1]).toMatchObject({ kind: "competence", weeklyHours: 3 });
    expect(store.listGoals()).toHaveLength(1);

    const calls = prompts.length;
    const started = await (await post(`/api/advisor/${reply.id}/start/0`)).json();
    expect(prompts).toHaveLength(calls);
    const goal = store.getGoal(started.slug);
    expect(goal).toMatchObject({ statement: "Read sheet music fluently", kind: "skill", weeklyHours: 2, targetLevel: "working", why: "You want to play from scores." });
    expect(started.message.goals[0].startedSlug).toBe(goal.slug);
    expect(await stat(goalDir(home, goal.slug))).toBeTruthy();
    // Twice gives the same goal.
    expect((await (await post(`/api/advisor/${reply.id}/start/0`)).json()).slug).toBe(goal.slug);
    expect(store.listGoals()).toHaveLength(2);
    expect((await post(`/api/advisor/${reply.id}/start/7`)).status).toBe(404);

    // The next turn knows what was started.
    replies.push({ reply: "Good.", goals: [] });
    await post("/api/advisor", { question: "What next?" });
    expect(prompts.at(-1)!.user).toContain("[proposed goals: Read sheet music fluently (started); Understand basic harmony]");
  });

  it("starts nothing new for a goal the learner already has, and clears the conversation on request", async () => {
    replies.push({ reply: "Linear algebra suits you.", goals: [{ statement: "become competent at Linear Algebra", why: "", kind: "competence", weeklyHours: 6, targetLevel: "working" }] });
    const { messages } = await (await post("/api/advisor", { question: "Something mathematical" })).json();
    const started = await (await post(`/api/advisor/${messages[1].id}/start/0`)).json();
    expect(started.slug).toBe(store.listGoals()[0]!.slug);
    expect(store.listGoals()).toHaveLength(1);
    expect((await (await fetch(`${base}/api/advisor`, { method: "DELETE", headers: json, body: "{}" })).json()).messages).toEqual([]);
    expect((await (await fetch(`${base}/api/advisor`)).json()).messages).toEqual([]);
  });
});
