import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, loadConfig, saveConfig, type Config } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { mathPack } from "../packs/math/pack.ts";
import { packFor } from "../packs/registry.ts";
import { skillPack, SkillItemSchema } from "../packs/skill/pack.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { buildBlueprint } from "./blueprint.ts";
import { notifyLine, Reminders } from "./reminders.ts";
import { markSpace } from "../space/space.ts";

let home: string;
let store: Store;
let clock = new Date("2026-12-07T17:50:00Z"); // Monday 17:50 UTC

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-p3-"));
  store = new Store(statePath(home), () => clock);
  store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 60 }] });
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

const goal = (kind: "competence" | "skill" | "maintenance", mode: "relaxed" | "strict" = "relaxed") =>
  store.createGoal({ kind, statement: `A ${kind} goal`, weeklyHours: 2, targetLevel: "working", mode, language: "en" });

describe("skill practice", () => {
  it("gives sub-skills without a subject pack rubric-graded tasks", () => {
    expect(packFor({ pack: "general", kind: "skill" })).toBe(skillPack);
    expect(packFor({ pack: "math", kind: "skill" })).toBe(mathPack);
    expect(packFor({ pack: "general", kind: "knowledge" })).toBeUndefined();
  });

  it("grades a reported attempt against the rubric with the grader model", async () => {
    const task = SkillItemSchema.parse({ type: "task", prompt: "Give a 2-minute talk on your job without notes.", rubric: ["opens with a hook", "pauses before key points"], solution: "A strong talk...", submit: "report" });
    let seen = "";
    const streamer: Streamer = {
      streamSimple: (_m, c) =>
        (async function* (): AsyncGenerator<StreamEvent> {
          seen = String(c.messages[0]!.content);
          yield { type: "text_delta", delta: JSON.stringify({ score: 0.6, feedback: "Good hook; rushed the middle.", misconception: null }) };
          yield { type: "done", reason: "stop" };
        })(),
    };
    const g = await skillPack.grade(task, "I opened with a question, then rushed.", {
      streamer,
      config: ConfigSchema.parse({ models: { primary: "ollama/test" } }),
      goal: { language: "en" } as never,
      resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }),
    });
    expect(g).toMatchObject({ score: 0.6, grader: "llm", correct: false });
    expect(seen).toMatch(/reports below what they did/);
    expect(skillPack.appealable?.(task)).toBe(true);
    expect(skillPack.minutesPerItem).toBe(15);
  });

  it("keeps a score trend per concept", () => {
    const g = goal("skill");
    const c = store.addConcept(g.id, { title: "Pausing", pack: "general", kind: "skill", masteryCriteria: "Pauses before key points" });
    for (const s of [0.3, 0.5, 0.7]) {
      store.recordEvidence(c, { kind: "writing", score: s, grader: "llm" });
      clock = new Date(clock.getTime() + 60_000);
    }
    store.recordEvidence(c, { kind: "revealed", score: 0, grader: "deterministic" });
    store.recordEvidence(c, { kind: "review", score: 0.1, grader: "self" }); // flashcard self-ratings aren't rubric scores
    expect(store.evidenceTrend(c).map((t) => t.score)).toEqual([0.3, 0.5, 0.7]);
  });
});

describe("maintenance and refreshers", () => {
  it("a maintenance goal refreshes the concept practiced longest ago", () => {
    const g = goal("maintenance");
    const a = store.addConcept(g.id, { title: "A", pack: "math", masteryCriteria: "a" });
    const b = store.addConcept(g.id, { title: "B", pack: "math", masteryCriteria: "b" });
    store.recordEvidence(a, { kind: "problem", score: 1, grader: "deterministic" });
    const bp = buildBlueprint(store, g.id, clock);
    expect(bp.refresh).toBe(true);
    expect(bp.focus?.conceptId).toBe(b); // never practiced comes first
  });

  it("strict mode with nothing unlocked is not a refresher", () => {
    const g = goal("competence", "strict");
    const a = store.addConcept(g.id, { title: "A", pack: "math", masteryCriteria: "a" });
    const b = store.addConcept(g.id, { title: "B", pack: "math", masteryCriteria: "b" });
    store.addPrereq(a, b);
    const bp = buildBlueprint(store, g.id, clock);
    expect(bp.refresh).toBe(false);
    expect(bp.focus?.conceptId).toBe(a);
  });
});

describe("reminders", () => {
  let config: Config;
  let sent: { title: string; body: string }[];
  const reminders = () => new Reminders({ store, config: async () => config, notify: (r) => sent.push(r), now: () => clock });

  beforeEach(() => {
    config = ConfigSchema.parse({});
    sent = [];
    clock = new Date("2026-12-07T17:50:00Z");
    const g = goal("competence");
    const c = store.addConcept(g.id, { title: "Limits", pack: "math", masteryCriteria: "Evaluate limits" });
    for (let i = 0; i < 5; i++) store.addCard(c, `Q${i}`, `A${i}`);
  });

  it("reminds 15 minutes before a study time, once, saying what's up next", async () => {
    clock = new Date("2026-12-07T17:40:00Z"); // 20 min before: too early
    expect((await reminders().tick()).filter((r) => r.key.startsWith("session"))).toEqual([]);
    clock = new Date("2026-12-07T17:50:00Z");
    const r = reminders();
    await r.tick();
    expect(sent.find((s) => s.title.startsWith("Study session at"))).toMatchObject({ body: "Up next: Limits (A competence goal)." });
    sent = [];
    await r.tick();
    expect(sent.filter((s) => s.title.startsWith("Study session"))).toEqual([]);
  });

  it("doesn't remind about a research space: it is read, not studied in sessions (D66)", async () => {
    markSpace(store, store.listGoals()[0]!.id);
    await reminders().tick();
    expect(sent.filter((s) => s.title.startsWith("Study session"))).toEqual([]);
  });

  it("sends one session reminder across ticks at different seconds", async () => {
    const r = reminders();
    clock = new Date("2026-12-07T17:46:00.120Z");
    await r.tick();
    clock = new Date("2026-12-07T17:47:00.045Z");
    await r.tick();
    expect(sent.filter((s) => s.title.startsWith("Study session"))).toHaveLength(1);
  });

  it("gives a second study time shortly after another its full warning", async () => {
    store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 20 }, { weekday: 1, start: "18:20", minutes: 30 }] });
    clock = new Date("2026-12-07T18:05:00Z"); // 18:00 began 5 min ago; 18:20 is 15 min away
    await reminders().tick();
    expect(sent.filter((s) => s.title.startsWith("Study session"))).toHaveLength(1);
  });

  it("reminds about due flashcards once a day in waking hours", async () => {
    await reminders().tick();
    expect(sent.find((s) => s.title === "5 flashcards due")).toBeTruthy();
    sent = [];
    clock = new Date("2026-12-07T19:00:00Z");
    await reminders().tick();
    expect(sent.find((s) => s.title.includes("flashcards"))).toBeUndefined();
    clock = new Date("2026-12-08T03:00:00Z"); // next day, 3 am: asleep
    await reminders().tick();
    expect(sent.find((s) => s.title.includes("flashcards"))).toBeUndefined();
  });

  it("respects the switches, and writes one line for the desktop shell", async () => {
    config = ConfigSchema.parse({ reminders: { sessions: false, reviews: false } });
    expect(await reminders().tick()).toEqual([]);
    expect(notifyLine({ key: "k", title: "T", body: "B" })).toBe('OPENMENTE_NOTIFY {"title":"T","body":"B"}\n');
  });
});

describe("reminder settings API", () => {
  let server: Server;
  let base: string;
  beforeEach(async () => {
    await saveConfig(ConfigSchema.parse({}), home);
    server = createGateway({ home, store, streamer: { streamSimple: () => (async function* () {})() } });
    base = `http://127.0.0.1:${await listen(server, 0)}`;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
  });

  it("reads and saves the switches", async () => {
    expect((await (await fetch(`${base}/api/settings/reminders`)).json()).reminders).toEqual({ sessions: true, reviews: true });
    const r = await fetch(`${base}/api/settings/reminders`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ reviews: false }) });
    expect((await r.json()).reminders).toEqual({ sessions: true, reviews: false });
    expect((await loadConfig(home)).reminders.reviews).toBe(false);
  });
});
