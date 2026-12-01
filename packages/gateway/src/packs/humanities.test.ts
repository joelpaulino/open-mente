import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context, Model } from "@openclaw/ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { secondOpinionConfig } from "../api/practice.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { formatYear, gradeChronology, historyPack, HistoryItemSchema, shownOrder } from "./history/pack.ts";
import { practicePack } from "./registry.ts";
import { wordCount, writingPack, WritingItemSchema } from "./writing/pack.ts";

const CHRON = HistoryItemSchema.parse({
  type: "chronology",
  prompt: "Put these in order, earliest first.",
  events: [
    { text: "Storming of the Bastille", year: 1789 },
    { text: "Napoleon crowned emperor", year: 1804 },
    { text: "Congress of Vienna opens", year: 1814 },
    { text: "Execution of Louis XVI", year: 1793 },
  ],
  solution: "Revolution, terror, empire, restoration.",
});
type Chron = Extract<typeof CHRON, { type: "chronology" }>;

/** The response a learner gives for a target order of events (by original index). */
const respond = (item: Chron, byYear: number[]) => {
  const shown = shownOrder(item);
  return byYear.map((orig) => shown.indexOf(orig)).join(",");
};

describe("history: chronology", () => {
  it("shows events shuffled, the same way every time, never already sorted", () => {
    const a = shownOrder(CHRON as Chron);
    expect(a).toEqual(shownOrder(CHRON as Chron));
    expect(a).not.toEqual([0, 3, 1, 2]);
    expect(historyPack.publicView(CHRON)).toMatchObject({ events: a.map((i) => (CHRON as Chron).events[i]!.text) });
    expect(JSON.stringify(historyPack.publicView(CHRON))).not.toContain("1789");
  });

  it("grades by pairs in the right relative order", () => {
    const item = CHRON as Chron;
    expect(gradeChronology(item, respond(item, [0, 3, 1, 2]))).toMatchObject({ correct: true, score: 1, grader: "deterministic" });
    const swapped = gradeChronology(item, respond(item, [3, 0, 1, 2])); // one pair wrong of six
    expect(swapped.correct).toBe(false);
    expect(swapped.score).toBeCloseTo(5 / 6);
    expect(swapped.feedback).toContain("Storming of the Bastille (1789) → Execution of Louis XVI (1793)");
    expect(gradeChronology(item, "0,1").score).toBe(0);
    expect(formatYear(-44)).toBe("44 BCE");
  });

  it("drops chronologies with shared years at verification", async () => {
    const tied = HistoryItemSchema.parse({ ...CHRON, events: [...(CHRON as Chron).events.slice(0, 2), { text: "Something else", year: 1804 }] });
    expect(await historyPack.verify(tied, {} as never)).toMatchObject({ reason: expect.stringMatching(/share a year/) });
  });
});

describe("writing", () => {
  const essay = WritingItemSchema.parse({ type: "essay", prompt: "Argue for bike lanes to a city council.", minWords: 30, maxWords: 80, rubric: ["clear claim", "one piece of evidence"], solution: "Bike lanes cut traffic deaths..." });
  const revise = WritingItemSchema.parse({
    type: "revise",
    prompt: "Cut this by a third without losing a point.",
    passage: "In my personal opinion, I think that it is basically true that the meeting, which was held on Monday, went on for a very long time and was not very productive at all in any way whatsoever, honestly.",
    rubric: ["shorter by about a third", "keeps both points"],
    solution: "Monday's meeting ran long and achieved little.",
  });
  const grader: Streamer = {
    streamSimple: () =>
      (async function* (): AsyncGenerator<StreamEvent> {
        yield { type: "text_delta", delta: JSON.stringify({ score: 1, feedback: "Meets the rubric.", misconception: null }) };
        yield { type: "done", reason: "stop" };
      })(),
  };
  const ctx = { streamer: grader, config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), goal: { language: "en" } as never, resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) };

  it("counts words in code and docks an answer outside the brief's range", async () => {
    expect(wordCount("  one two\nthree ")).toBe(3);
    const short = await writingPack.grade(essay, "Bike lanes save lives.", ctx);
    expect(short).toMatchObject({ grader: "llm", score: 0.8, correct: true });
    expect(short.feedback).toMatch(/^Length: 4 words \(the brief asks for 30–80\)/);
  });

  it("gives no credit for an unchanged passage, without asking a model", async () => {
    expect(await writingPack.grade(revise, `  ${(revise as { passage: string }).passage.toUpperCase()} `, { ...ctx, streamer: { streamSimple: () => { throw new Error("no model call expected"); } } })).toMatchObject({ score: 0, grader: "deterministic" });
  });

  it("is registered, model-graded and appealable", () => {
    expect(practicePack("writing")).toBe(writingPack);
    expect(practicePack("history")).toBe(historyPack);
    expect(writingPack.appealable?.(essay)).toBe(true);
    expect(historyPack.appealable?.(CHRON)).toBe(false);
  });
});

describe("second opinions", () => {
  it("prefers a model other than the original grader", () => {
    const config = ConfigSchema.parse({ models: { primary: "anthropic/claude-opus-5-5", fallbacks: ["anthropic/claude-haiku-5-5"], roles: { grader: "anthropic/claude-sonnet-5-5" } } });
    expect(secondOpinionConfig(config, "anthropic/claude-sonnet-5-5")).toMatchObject({ model: "anthropic/claude-opus-5-5", different: true });
    const one = ConfigSchema.parse({ models: { primary: "ollama/test" } });
    expect(secondOpinionConfig(one, "ollama/test")).toMatchObject({ model: "ollama/test", different: false });
  });

  let home: string;
  let store: Store;
  let server: Server;
  let base: string;
  let score = 0.4;
  const streamer: Streamer = {
    streamSimple: (_m: Model, _ctx: Context) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        yield { type: "text_delta", delta: JSON.stringify({ score, feedback: `Scored ${score}.`, misconception: null }) };
        yield { type: "done", reason: "stop" };
      })(),
  };

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "om-appeal-"));
    await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/a", fallbacks: ["ollama/b"] } }), home);
    store = new Store(statePath(home));
    server = createGateway({ home, store, streamer });
    base = `http://127.0.0.1:${await listen(server, 0)}`;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    store.close();
    await rm(home, { recursive: true, force: true });
  });

  const ANSWER = "A quiet street with tall plane trees, a corner bakery that smells of warm bread by six, and neighbors who wave from their steps every evening.";
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("re-grades the latest answer with another model and corrects the counted evidence", async () => {
    const goal = store.createGoal({ kind: "competence", statement: "Write better", weeklyHours: 2, targetLevel: "working", mode: "relaxed", language: "en" });
    const concept = store.addConcept(goal.id, { title: "Concision", pack: "writing", masteryCriteria: "Cut flab" });
    const essay = { type: "essay", prompt: "Describe your street in one paragraph.", minWords: 20, maxWords: 100, rubric: ["concrete detail", "one clear impression"], solution: "Ours is a quiet street of plane trees.", hints: [], difficulty: 1 };
    const id = store.addItem(concept, "writing", "essay", essay, 1, "ollama/a");

    score = 0.4;
    const first = await (await post(`/api/items/${id}/attempt`, { response: ANSWER })).json();
    expect(first).toMatchObject({ score: 0.4, grader: "llm", counted: true });
    expect(first.item.attempts[0].model).toBe("ollama/a");
    expect(first.item.appealable).toBe(true);

    score = 0.9;
    const r = await post(`/api/items/${id}/appeal`, { reason: "It has two concrete details." });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toMatchObject({ score: 0.9, originalScore: 0.4, differentModel: true });
    expect(body.item.attempts[0].appeal).toMatchObject({ originalScore: 0.4, model: "ollama/b", reason: "It has two concrete details." });
    expect(store.db.get<{ score: number }>("SELECT score FROM evidence WHERE artifact_ref = ?", `item:${id}`)!.score).toBe(0.9);
    expect(store.concepts(goal.id)[0]!.mastery.evidenceCount).toBe(1);

    expect((await post(`/api/items/${id}/appeal`, {})).status).toBe(409); // one per answer
  });

  it("refuses for answers graded by code", async () => {
    const goal = store.createGoal({ kind: "competence", statement: "History", weeklyHours: 2, targetLevel: "working", mode: "relaxed", language: "en" });
    const concept = store.addConcept(goal.id, { title: "French Revolution", pack: "history", masteryCriteria: "Order key events" });
    const id = store.addItem(concept, "history", "chronology", CHRON, 2, null);
    await post(`/api/items/${id}/attempt`, { response: respond(CHRON as Chron, [0, 3, 1, 2]) });
    expect((await post(`/api/items/${id}/appeal`, {})).status).toBe(409);
  });
});

describe("history: independent date check", () => {
  const orderer = (orders: number[][]): Streamer => ({
    streamSimple: () =>
      (async function* (): AsyncGenerator<StreamEvent> {
        yield { type: "text_delta", delta: JSON.stringify({ orders }) };
        yield { type: "done", reason: "stop" };
      })(),
  });
  const ctx = (s: Streamer) => ({ streamer: s, config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), goal: { language: "en" } as never, resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) });

  it("keeps a chronology a second model orders the same way, drops one it doesn't", async () => {
    const agree = await historyPack.verifyBatch!([CHRON], ctx(orderer([[0, 3, 1, 2]])));
    expect(agree).toEqual([null]);
    const disagree = await historyPack.verifyBatch!([CHRON], ctx(orderer([[0, 1, 3, 2]])));
    expect(disagree[0]).toMatch(/ordered the events differently/);
  });
});

describe("session sizing", async () => {
  const { practiceCountFor } = await import("../session/blueprint.ts");
  it("fits 1–3 pieces of writing, 3–6 quick problems", () => {
    expect(practiceCountFor(27, writingPack.minutesPerItem!)).toBe(2);
    expect(practiceCountFor(5, 15)).toBe(1);
    expect(practiceCountFor(27, 5)).toBe(5);
    expect(practiceCountFor(5, 5)).toBe(3);
  });
});
