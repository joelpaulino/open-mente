import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, loadConfig, saveConfig, type Config } from "../config.ts";
import { createGateway, listen } from "../server.ts";
import { SessionScheduler } from "../session/scheduler.ts";
import type { SessionPreparer } from "../session/prepare.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { budgetStatus } from "./budget.ts";
import { DEFAULT_PROFILES, estimatePlan, estimateSession, sessionsFor } from "./estimate.ts";
import { UsageLedger } from "./ledger.ts";
import type { ModelCallRecord } from "./scope.ts";

const cfg = (raw: unknown = {}): Config => ConfigSchema.parse(raw);
const NOW = new Date("2026-12-15T12:00:00Z");

let home: string;
let store: Store;
let ledger: UsageLedger;
let config: Config;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-estimate-"));
  store = new Store(statePath(home));
  config = cfg({ models: { primary: "anthropic/claude-opus-5-5", roles: { drill: "ollama/qwen3-vl:8b" } } });
  ledger = new UsageLedger(store.db, { config: async () => config, now: () => NOW });
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

const call = (r: Partial<ModelCallRecord>, ts = NOW.toISOString()) =>
  ledger.record({ provider: "anthropic", model: "claude-opus-5-5", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, durationMs: 1, status: "ok", fallback: false, ...r }, ts);

describe("estimates", () => {
  it("prices a roadmap build with the planner's model, from defaults until there's history", async () => {
    const e = await estimatePlan({ db: store.db, config });
    expect(e.calibrated).toBe(false);
    expect(e.models.planner).toBe("anthropic/claude-opus-5-5");
    const one = (DEFAULT_PROFILES.plan.input * 4 + DEFAULT_PROFILES.plan.output * 20) / 1e6;
    expect(e.costUsd![0]).toBeCloseTo(one * 0.6); // one call, low spread
    expect(e.costUsd![1]).toBeCloseTo(one * 2 * 1.8); // a repair round, high spread
  });

  it("calibrates to the learner's own calls once there are a few", async () => {
    for (let i = 0; i < 3; i++) await call({ purpose: "plan", input: 1000, output: 1000 });
    const e = await estimatePlan({ db: store.db, config });
    expect(e.calibrated).toBe(true);
    expect(e.tokens).toEqual([Math.round(2000 * 0.8), Math.round(2000 * 2 * 1.3)]);
  });

  it("splits a session across roles: local drills are free, unknown prices make the cost unknown", async () => {
    const session = await estimateSession({ db: store.db, config });
    // A goal with a course document (D97): the pages each lesson reads are counted, once (the lesson call only).
    const withPages = await estimateSession({ db: store.db, config }, [1, 1], 2000);
    expect(withPages.tokens[1]).toBeGreaterThan(session.tokens[1]);
    // (The high end allows for the lesson being asked for twice, and for the spread of a first estimate.)
    expect(withPages.tokens[1] - session.tokens[1]).toBeLessThanOrEqual(2000 * 3);
    expect(withPages.tokens[0] - session.tokens[0]).toBeGreaterThan(0);
    expect(session.models).toMatchObject({ tutor: "anthropic/claude-opus-5-5", drill: "ollama/qwen3-vl:8b" });
    expect(session.costUsd![0]).toBeGreaterThan(0);
    const unknown = await estimateSession({ db: store.db, config: cfg({ models: { primary: "openai/gpt-x" } }) });
    expect(unknown.costUsd).toBeNull();
    expect(unknown.unpriced).toEqual(["openai/gpt-x"]);
  });

  it("learns calls per session from finished sessions", async () => {
    const goal = store.createGoal({ kind: "competence", statement: "Stats", weeklyHours: 2, targetLevel: "working", mode: "relaxed", language: "en" });
    for (let i = 0; i < 2; i++) {
      const id = store.createSession(goal.id, `h${i}`, {});
      store.updateSession(id, { status: "done" });
      await call({ purpose: "lesson", sessionId: id, input: 100, output: 100 });
      if (i === 0) await call({ purpose: "tutor", sessionId: id, input: 100, output: 100 });
    }
    const e = await estimateSession({ db: store.db, config });
    // lesson ×1 and tutor ×0–1 only; no practice or grading in these sessions. Two calls each are
    // too few to calibrate the per-call profile, so those stay at their defaults (high spread 1.8).
    const per = (p: keyof typeof DEFAULT_PROFILES) => DEFAULT_PROFILES[p].input + DEFAULT_PROFILES[p].output;
    expect(e.tokens).toEqual([Math.round(per("lesson") * 0.6), Math.round((per("lesson") + per("tutor")) * 1.8)]);
  });

  it("turns remaining hours into a range of sessions", () => {
    expect(sessionsFor(30, 60)).toEqual([27, 38]);
    expect(sessionsFor(0, 60)).toEqual([0, 0]);
  });
});

describe("budget", () => {
  it("warns at 80% and stops background spending at 100% of this month", async () => {
    await call({ input: 1e6 }, "2026-11-30T12:00:00Z"); // last month: $4, not counted
    await call({ input: 1e6 }); // $4 this month
    expect(budgetStatus(store.db, config, "UTC", NOW)).toMatchObject({ state: "none", spentUsd: 4, backgroundAllowed: true });
    expect(budgetStatus(store.db, cfg({ ...config, usage: { monthlyBudgetUsd: 10 } }), "UTC", NOW)).toMatchObject({ state: "ok", fraction: 0.4 });
    expect(budgetStatus(store.db, cfg({ ...config, usage: { monthlyBudgetUsd: 5 } }), "UTC", NOW)).toMatchObject({ state: "warning", backgroundAllowed: true });
    expect(budgetStatus(store.db, cfg({ ...config, usage: { monthlyBudgetUsd: 4 } }), "UTC", NOW)).toMatchObject({ state: "reached", backgroundAllowed: false });
    expect(budgetStatus(store.db, cfg({ ...config, usage: { prepareAhead: false } }), "UTC", NOW)).toMatchObject({ backgroundAllowed: false });
  });

  it("the scheduler prepares nothing in the background when it isn't allowed", async () => {
    const prepared: string[] = [];
    const preparer = { isPreparing: () => false, isFresh: () => false, prepare: async (id: string) => void prepared.push(id) } as unknown as SessionPreparer;
    store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: NOW.getUTCDay(), start: "18:00", minutes: 60 }] });
    const goal = store.createGoal({ kind: "competence", statement: "Stats", weeklyHours: 2, targetLevel: "working", mode: "relaxed", language: "en" });
    store.addConcept(goal.id, { title: "Means", pack: "math", masteryCriteria: "Compute a mean" });
    let allowed = false;
    const sched = new SessionScheduler(store, preparer, () => NOW, () => allowed);
    expect(sched.due()).toEqual([goal.id]);
    await sched.tick();
    expect(prepared).toEqual([]);
    allowed = true;
    await sched.tick();
    expect(prepared).toEqual([goal.id]);
  });
});

describe("estimate & budget API", () => {
  let server: Server;
  let base: string;
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  beforeEach(async () => {
    await saveConfig(config, home);
    store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 90 }] });
    server = createGateway({ home, store, ledger: new UsageLedger(store.db, { config: () => loadConfig(home) }), now: () => NOW, streamer: { streamSimple: () => (async function* () {})() } });
    base = `http://127.0.0.1:${await listen(server, 0)}`;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
  });

  it("estimates a goal's next actions; the roadmap needs a plan", async () => {
    const created = await (await send("POST", "/api/goals", { kind: "competence", statement: "Learn statistics", weeklyHours: 3, targetLevel: "working", mode: "relaxed" })).json();
    const e = await (await send("GET", `/api/goals/${created.goal.slug}/estimate`)).json();
    expect(e.plan.costUsd[0]).toBeGreaterThan(0);
    expect(e.session.tokens[0]).toBeGreaterThan(0);
    expect(e.roadmap).toBeNull();
  });

  it("previews model choices before they're saved", async () => {
    const cheap = await (await send("POST", "/api/usage/estimate", { roles: { planner: "anthropic/claude-haiku-5-5" } })).json();
    const saved = await (await send("POST", "/api/usage/estimate", {})).json();
    expect(cheap.plan.models.planner).toBe("anthropic/claude-haiku-5-5");
    expect(cheap.plan.costUsd[1]).toBeLessThan(saved.plan.costUsd[1] / 10);
  });

  it("estimates every kind of action that calls a model, for the models that would do it", async () => {
    const { actions } = await (await send("GET", "/api/usage/actions")).json();
    for (const k of ["tutor", "grade", "appeal", "teach", "teachAnswer", "simplify", "reexplain", "finish", "lower", "sorting", "session", "plan"]) {
      expect(actions[k].tokens[1], k).toBeGreaterThan(0);
    }
    // Grading uses the grader model; a tutor reply the tutor (and the grader for graded-work checks).
    expect(Object.keys(actions.grade.models)).toEqual(["grader"]);
    expect(actions.tutor.models.tutor).toBeTruthy();
  });

  it("saves the budget and prepare-ahead settings", async () => {
    const r = await (await send("PUT", "/api/usage/settings", { monthlyBudgetUsd: 20, prepareAhead: false })).json();
    expect(r).toMatchObject({ budgetUsd: 20, state: "ok", prepareAhead: false, backgroundAllowed: false });
    expect((await loadConfig(home)).usage).toMatchObject({ monthlyBudgetUsd: 20, prepareAhead: false });
    await send("PUT", "/api/usage/settings", { monthlyBudgetUsd: null });
    expect((await (await send("GET", "/api/usage/budget")).json()).state).toBe("none");
  });
});

describe("roadmap estimates", () => {
  it("are narrower per session than one session's range, since extremes even out", async () => {
    const one = await estimateSession({ db: store.db, config });
    const forty = await estimateSession({ db: store.db, config }, [40, 40]);
    const ratio = (e: { tokens: [number, number] }) => e.tokens[1] / e.tokens[0];
    expect(ratio(forty)).toBeLessThan(ratio(one));
    expect(ratio(forty)).toBeCloseTo(1.8 / 0.6, 5); // only the per-call spread remains
  });
});
