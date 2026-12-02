import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, loadConfig, saveConfig } from "../config.ts";
import { storeApiKey } from "../models/credentials.ts";
import { DraftSchema } from "../planner/draft.ts";
import { timeFit } from "../planner/timefit.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";

let home: string;
let store: Store;
let server: Server;
let base: string;

const fakeFetch = (async (input: string | URL | Request) => {
  const url = String(input);
  if (url.startsWith("http://127.0.0.1:11434/api/tags")) return Response.json({ models: [{ name: "qwen3:8b" }] });
  if (url.startsWith("https://api.anthropic.com/v1/models")) {
    return Response.json({ data: [{ id: "claude-opus-5-5", display_name: "Claude Opus 5.5" }, { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" }], has_more: false });
  }
  throw new TypeError("fetch failed");
}) as typeof fetch;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-m31-"));
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/qwen3:8b" } }), home);
  store = new Store(statePath(home), () => new Date("2026-12-01T12:00:00Z"));
  store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 120 }] });
  server = createGateway({ home, store, fetch: fakeFetch, env: {}, streamer: { streamSimple: () => (async function* () {})() }, reveal: async () => {} });
  base = `http://127.0.0.1:${await listen(server, 0)}`;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  store.close();
  await rm(home, { recursive: true, force: true });
});

const call = (method: string, path: string, body?: unknown) =>
  fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const GOAL = { kind: "competence", statement: "Learn linear algebra", weeklyHours: 2, targetLevel: "working", mode: "relaxed", deadline: "2027-02-25" };

const DRAFT = DraftSchema.parse({
  summary: "A compact plan covering the essentials in order.",
  capstone: { description: "Explain and compute an SVD by hand.", rubric: ["Correct", "Clear"] },
  concepts: [
    { key: "a", title: "Concept A", masteryCriteria: "Do A well", estHours: 40, pack: "math" },
    { key: "b", title: "Concept B", masteryCriteria: "Do B well", estHours: 40, pack: "math", prereqs: ["a"] },
    { key: "c", title: "Concept C", masteryCriteria: "Do C well", estHours: 24, pack: "math", prereqs: ["b"] },
  ],
  milestones: [{ title: "Everything", conceptKeys: ["a", "b", "c"], checkpoint: "Do A, B and C" }],
});

describe("editing a goal", () => {
  it("updates settings, keeps the slug, journals the change, and refreshes the plan's time fit", async () => {
    const { goal } = await (await call("POST", "/api/goals", GOAL)).json();
    const tf = timeFit({ studyHours: 104, weeklyHours: 2, deadline: "2027-02-25", profileWeeklyHours: 2, today: new Date("2026-12-01T12:00:00Z") });
    store.saveDraftPlan(goal.id, { draft: DRAFT, timeFit: tf, model: "ollama/qwen3:8b", attempts: 1 });
    expect(store.currentPlan(goal.id)!.plan.timeFit.fit).toBe("infeasible");

    // Apply the suggestion: the hours the plan needs.
    const res = await call("PATCH", `/api/goals/${goal.slug}`, { weeklyHours: tf.requiredWeeklyHours, statement: "Learn linear algebra well" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.goal).toMatchObject({ slug: goal.slug, statement: "Learn linear algebra well", weeklyHours: tf.requiredWeeklyHours });
    expect(body.plan.plan.timeFit.fit).not.toBe("infeasible");
    expect(body.plan.plan.timeFit.overcommitted).toBe(true); // study times still add up to 2 h

    // Or move the deadline out instead.
    const moved = await (await call("PATCH", `/api/goals/${goal.slug}`, { weeklyHours: 2, deadline: "2028-06-01" })).json();
    expect(moved.plan.plan.timeFit.fit).toBe("on_track");

    const journal = store.journal(goal.id).map((j) => j.text);
    expect(journal.some((t) => t.includes(`hours per week 2 → ${tf.requiredWeeklyHours}`))).toBe(true);
    expect(journal.some((t) => t.includes("deadline 2027-02-25 → 2028-06-01"))).toBe(true);
  });

  it("validates edits; a course's date is optional", async () => {
    const { goal } = await (await call("POST", "/api/goals", { ...GOAL, kind: "course" })).json();
    expect((await call("PATCH", `/api/goals/${goal.slug}`, { deadline: null })).status).toBe(200);
    expect((await call("PATCH", `/api/goals/${goal.slug}`, { kind: "exam" })).status).toBe(400);
    expect((await call("PATCH", `/api/goals/${goal.slug}`, { weeklyHours: -1 })).status).toBe(400);
    expect((await call("PATCH", "/api/goals/nope", { weeklyHours: 3 })).status).toBe(404);
  });

  it("does nothing (and journals nothing) for a no-op edit", async () => {
    const { goal } = await (await call("POST", "/api/goals", GOAL)).json();
    await call("PATCH", `/api/goals/${goal.slug}`, { weeklyHours: 2, mode: "relaxed" });
    expect(store.journal(goal.id)).toHaveLength(1); // only "Goal set"
  });
});

describe("editing the goal a roadmap was planned for", () => {
  async function approved() {
    const { goal } = await (await call("POST", "/api/goals", GOAL)).json();
    const tf = timeFit({ studyHours: 104, weeklyHours: 2, deadline: "2027-02-25", profileWeeklyHours: 2, today: new Date("2026-12-01T12:00:00Z") });
    const plan = store.saveDraftPlan(goal.id, { draft: DRAFT, timeFit: tf, model: "ollama/qwen3:8b", attempts: 1 });
    store.approvePlan(goal.id, plan.id);
    return goal;
  }

  it("rebuilds an unstarted roadmap only when asked, and changes settings that don't shape it freely", async () => {
    const goal = await approved();
    const refused = await call("PATCH", `/api/goals/${goal.slug}`, { statement: "Learn Spanish" });
    expect(refused.status).toBe(409);
    expect(store.getGoal(goal.id).statement).toBe("Learn linear algebra");
    expect(store.concepts(goal.id)).toHaveLength(3);

    // Hours, deadline, mode and why don't touch the roadmap.
    expect((await call("PATCH", `/api/goals/${goal.slug}`, { weeklyHours: 5, why: "work", statement: "Learn linear algebra" })).status).toBe(200);
    expect(store.concepts(goal.id)).toHaveLength(3);

    const res = await call("PATCH", `/api/goals/${goal.slug}`, { targetLevel: "expert", rebuild: true });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.goal.targetLevel).toBe("expert");
    expect(body.concepts).toHaveLength(0);
    expect(body.plan.status).toBe("draft");
    const journal = store.journal(goal.id).map((j) => j.text);
    expect(journal.some((t) => t.includes("target level"))).toBe(true);
    expect(journal.some((t) => t.includes("Roadmap reopened"))).toBe(true);
  });

  it("keeps the goal, target and starting point once there's progress", async () => {
    const goal = await approved();
    const [first] = store.concepts(goal.id);
    store.recordEvidence(first!.id, { kind: "practice", score: 1, grader: "deterministic" });
    for (const patch of [{ statement: "Learn Spanish" }, { targetLevel: "expert" }, { selfEstimate: "rusty" }, { targetNote: "papers" }]) {
      const res = await call("PATCH", `/api/goals/${goal.slug}`, { ...patch, rebuild: true });
      expect(res.status).toBe(409);
    }
    expect(store.getGoal(goal.id)).toMatchObject({ statement: "Learn linear algebra", targetLevel: "working", selfEstimate: null });
    expect(store.concepts(goal.id)).toHaveLength(3);
    // Everything else still changes.
    expect((await call("PATCH", `/api/goals/${goal.slug}`, { weeklyHours: 4, mode: "strict", deadline: "2027-06-01" })).status).toBe(200);
  });
});

describe("deleting a goal", () => {
  it("removes it from the database and moves its files to the trash", async () => {
    const { goal, workspace } = await (await call("POST", "/api/goals", GOAL)).json();
    const res = await call("DELETE", `/api/goals/${goal.slug}`);
    expect(res.status).toBe(200);
    expect(store.listGoals()).toHaveLength(0);
    expect(await stat(workspace).catch(() => null)).toBeNull();
    const [trashed] = await readdir(join(home, "trash"));
    expect(trashed).toMatch(/^learn-linear-algebra-/);
    expect(await readFile(join(home, "trash", trashed!, "GOAL.md"), "utf8")).toContain("Learn linear algebra");
    expect((await call("DELETE", `/api/goals/${goal.slug}`)).status).toBe(404);
  });
});

describe("model roles", () => {
  it("lists models from connected providers only", async () => {
    let body = await (await fetch(`${base}/api/setup/roles`)).json();
    expect(body.available.map((m: { ref: string }) => m.ref)).toEqual(["ollama/qwen3:8b"]);

    await storeApiKey("anthropic", "sk-test", home);
    const config = await loadConfig(home);
    config.auth.anthropic = { apiKey: { source: "store" } };
    await saveConfig(config, home);
    body = await (await fetch(`${base}/api/setup/roles`)).json();
    expect(body.available).toContainEqual({ ref: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5", provider: "Anthropic (Claude)", recommended: true });
  });

  it("saves roles, clears them, and treats the primary model as 'use primary'", async () => {
    await storeApiKey("anthropic", "sk-test", home);
    const config = await loadConfig(home);
    config.auth.anthropic = { apiKey: { source: "store" } };
    await saveConfig(config, home);

    const res = await call("PUT", "/api/setup/roles", { planner: "anthropic/claude-opus-5-5", drill: "ollama/qwen3:8b" });
    expect(res.status).toBe(200);
    expect((await loadConfig(home)).models.roles).toEqual({ planner: "anthropic/claude-opus-5-5" });

    await call("PUT", "/api/setup/roles", { planner: null });
    expect((await loadConfig(home)).models.roles).toEqual({});
  });

  it("rejects roles on providers that aren't connected", async () => {
    expect((await call("PUT", "/api/setup/roles", { planner: "anthropic/claude-opus-5-5" })).status).toBe(400);
    expect((await call("PUT", "/api/setup/roles", { planner: "no-slash" })).status).toBe(400);
    expect((await call("PUT", "/api/setup/roles", { boss: "ollama/x" })).status).toBe(400);
  });
});
