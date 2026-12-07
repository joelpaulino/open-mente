import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "@openclaw/ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { Assessments, spread } from "./assessments.ts";

// Multiple-choice options keep the order they were written in here: the shuffle (choice.test.ts) would move the keys these tests script.
beforeEach(() => void vi.spyOn(Math, "random").mockReturnValue(0.999));

/** Writes two multiple-choice questions (answer: option 1) and passes the independent key check. */
let n = 0;
const streamer: Streamer = {
  streamSimple: (_m, c: Context) =>
    (async function* (): AsyncGenerator<StreamEvent> {
      const sys = c.systemPrompt ?? "";
      const user = String(c.messages[0]!.content);
      let reply: unknown;
      if (sys.includes("careful subject expert")) reply = { answers: [...user.matchAll(/^\d+\. /gm)].map(() => 1) };
      else
        reply = {
          items: [0, 1].map(() => ({ type: "choice", prompt: `Question ${++n} about ${/Concept: (.*)/.exec(user)?.[1]}?`, options: ["wrong", "right", "also wrong"], correct: 1, solution: "Because it is right.", difficulty: 2 })),
        };
      yield { type: "text_delta", delta: "```json\n" + JSON.stringify(reply) + "\n```" };
      yield { type: "done", reason: "stop" };
    })(),
};

let home: string;
let store: Store;
let server: Server;
let base: string;
let assessments: Assessments;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-assess-"));
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
  store = new Store(statePath(home));
  assessments = new Assessments({ store, streamer, resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) });
  server = createGateway({ home, store, streamer, assessments });
  base = `http://127.0.0.1:${await listen(server, 0)}`;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  store.close();
  await rm(home, { recursive: true, force: true });
});

const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const sseDone = (text: string) => JSON.parse(/event: done\ndata: (.*)\n/.exec(text)?.[1] ?? "null");

/** A → B → C (history), milestones M1 = {A, B}, M2 = {C}. */
function roadmap(mode: "relaxed" | "strict") {
  const goal = store.createGoal({ kind: "competence", statement: "French Revolution", weeklyHours: 3, targetLevel: "working", mode, language: "en" });
  const [a, b, c] = ["Old Regime", "1789", "The Terror"].map((t) => store.addConcept(goal.id, { title: t, pack: "history", masteryCriteria: `Explain ${t}` }));
  store.addPrereq(a!, b!);
  store.addPrereq(b!, c!);
  const m1 = "m1-" + goal.id;
  const m2 = "m2-" + goal.id;
  store.db.run("INSERT INTO milestones (id, goal_id, title, checkpoint, position) VALUES (?, ?, 'Causes', 'Explain the causes', 0), (?, ?, 'Radical phase', 'Explain the Terror', 1)", m1, goal.id, m2, goal.id);
  store.db.run("INSERT INTO milestone_concepts (milestone_id, concept_id) VALUES (?, ?), (?, ?), (?, ?)", m1, a!, m1, b!, m2, c!);
  return { goal, a: a!, b: b!, c: c!, m1, m2 };
}

const master = (conceptId: string) => {
  for (let i = 0; i < 4; i++) store.recordEvidence(conceptId, { kind: "problem", score: 1, grader: "deterministic" });
};

describe("estimates", () => {
  it("prices writing each check by the concepts it tests, and 5 more problems, with the drill model", async () => {
    const { goal, a, m1, m2 } = roadmap("relaxed");
    const list = await (await fetch(`${base}/api/goals/${goal.slug}/assessments`)).json();
    // A local model: tokens only, no cost.
    expect(list.estimates.diagnostic.costUsd).toEqual([0, 0]);
    // One concept in M2 ([1, 2] writing calls, up to 2 graded answers), two in M1, three in the diagnostic.
    const [lo, hi] = list.estimates.checkpoints[m2].tokens;
    expect(list.estimates.checkpoints[m1].tokens).toEqual([lo * 2, hi * 2]);
    expect(list.estimates.diagnostic.tokens).toEqual([lo * 3, hi * 3]);
    const practice = await (await fetch(`${base}/api/concepts/${a}/practice`)).json();
    // 5 more problems: [1, 3] writing calls, nothing graded yet.
    expect(practice.estimate.tokens[0]).toBe(lo);
    expect(practice.estimate.tokens[1]).toBeGreaterThan(lo);
    expect(practice.estimate.models.drill).toBe("ollama/test");
  });
});

describe("strict mode gating", () => {
  it("locks a milestone's concepts until the previous checkpoint is passed", () => {
    const { goal, a, b, c, m1 } = roadmap("strict");
    master(a);
    master(b);
    const view = store.concepts(goal.id).find((x) => x.id === c)!;
    expect(view).toMatchObject({ status: "locked", gatedBy: "Causes" });
    store.db.run("UPDATE milestones SET passed_at = '2026-12-01' WHERE id = ?", m1);
    expect(store.concepts(goal.id).find((x) => x.id === c)).toMatchObject({ status: "ready", gatedBy: null });
  });

  it("relaxed mode doesn't gate", () => {
    const { goal, a, b, c } = roadmap("relaxed");
    master(a);
    master(b);
    expect(store.concepts(goal.id).find((x) => x.id === c)?.status).toBe("ready");
  });
});

describe("starting-point check", () => {
  it("keeps exam rules while open, then places out of passed concepts and their prerequisites", async () => {
    const { goal, a, b, c, m1 } = roadmap("strict");
    expect(await (await post(`/api/goals/${goal.slug}/assessments`, { kind: "diagnostic" })).text()).toMatch(/answer on your own/); // strict: pledge first (M6b)
    const { assessment } = sseDone(await (await post(`/api/goals/${goal.slug}/assessments`, { kind: "diagnostic", pledge: true })).text());
    expect(assessment).toMatchObject({ kind: "diagnostic", status: "open" });
    expect(assessment.items).toHaveLength(6);
    expect(JSON.stringify(assessment.items)).not.toMatch(/"correctIndex"|Because it is right/);

    // Answer B right, C wrong, leave A blank.
    const byConcept = (title: string) => assessment.items.filter((i: { prompt: string }) => i.prompt.includes(title));
    for (const it of byConcept("1789")) {
      const r = await (await post(`/api/items/${it.id}/attempt`, { response: "1" })).json();
      expect(r).toMatchObject({ recorded: true, feedback: "" }); // no grade during the exam
    }
    const cItem = byConcept("The Terror")[0];
    await post(`/api/items/${cItem.id}/attempt`, { response: "0" });
    expect((await post(`/api/items/${cItem.id}/attempt`, { response: "1" })).status).toBe(409); // one answer each
    expect((await post(`/api/items/${cItem.id}/reveal`)).status).toBe(409);
    const practice = await (await fetch(`${base}/api/concepts/${c}/practice`)).json();
    expect(practice.items).toEqual([]); // exam questions stay out of practice

    const done = (await (await post(`/api/assessments/${assessment.id}/finish`)).json()).assessment;
    expect(done.status).toBe("done");
    expect(new Set(done.result.placed)).toEqual(new Set([b, a])); // B passed; A is its prerequisite
    const concepts = store.concepts(goal.id);
    expect(concepts.find((x) => x.id === a)).toMatchObject({ placed: true, status: "mastered" });
    expect(concepts.find((x) => x.id === c)?.placed).toBe(false);
    expect(store.milestones(goal.id).find((m) => m.id === m1)?.passedAt).toBeTruthy(); // every concept placed
    expect(done.items.find((i: { id: string }) => i.id === cItem.id).attempts[0].feedback).toMatch(/answer is: right/); // feedback after finishing
  });
});

describe("checkpoints", () => {
  it("strict: opens once the milestone is mastered; passing at 80% passes the milestone", async () => {
    const { goal, a, b, m1 } = roadmap("strict");
    expect((await (await post(`/api/goals/${goal.slug}/assessments`, { kind: "checkpoint", milestoneId: m1, pledge: true })).text())).toMatch(/event: error/);
    master(a);
    master(b);
    const { assessment } = sseDone(await (await post(`/api/goals/${goal.slug}/assessments`, { kind: "checkpoint", milestoneId: m1, pledge: true })).text());
    for (const it of assessment.items) await post(`/api/items/${it.id}/attempt`, { response: "1" });
    const done = (await (await post(`/api/assessments/${assessment.id}/finish`)).json()).assessment;
    expect(done).toMatchObject({ score: 1, result: { passed: true } });
    expect(store.milestones(goal.id).find((m) => m.id === m1)?.passedAt).toBeTruthy();
    const list = await (await fetch(`${base}/api/goals/${goal.slug}/assessments`)).json();
    expect(list.assessments[0].id).toBe(assessment.id);
  });

  it("relaxed: any time; below 80% doesn't pass", async () => {
    const { goal, m1 } = roadmap("relaxed");
    const { assessment } = sseDone(await (await post(`/api/goals/${goal.slug}/assessments`, { kind: "checkpoint", milestoneId: m1 })).text());
    await post(`/api/items/${assessment.items[0].id}/attempt`, { response: "1" });
    const done = (await (await post(`/api/assessments/${assessment.id}/finish`)).json()).assessment;
    expect(done.result.passed).toBe(false);
    expect(done.score).toBeCloseTo(0.25);
  });
});

it("spreads picks over the roadmap", () => {
  expect(spread([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 4)).toEqual([1, 4, 7, 10]);
  expect(spread([1, 2], 6)).toEqual([1, 2]);
});

describe("review fixes", () => {
  it("holds the grade back everywhere while open: no evidence, no second opinion", async () => {
    const { goal, b } = roadmap("relaxed");
    const { assessment } = sseDone(await (await post(`/api/goals/${goal.slug}/assessments`, { kind: "diagnostic" })).text());
    const it1 = assessment.items.find((i: { prompt: string }) => i.prompt.includes("1789"));
    await post(`/api/items/${it1.id}/attempt`, { response: "1" });
    expect(store.concepts(goal.id).find((c) => c.id === b)!.mastery.evidenceCount).toBe(0);
    expect((await post(`/api/items/${it1.id}/appeal`, {})).status).toBe(409);
    await post(`/api/assessments/${assessment.id}/finish`);
    expect(store.concepts(goal.id).find((c) => c.id === b)!.mastery.evidenceCount).toBe(1); // counted at finish
  });

  it("a milestone with nothing testable doesn't lock strict goals", () => {
    const goal = store.createGoal({ kind: "competence", statement: "Seminar", weeklyHours: 3, targetLevel: "working", mode: "strict", language: "en" });
    const talk = store.addConcept(goal.id, { title: "Discussion", pack: "general", masteryCriteria: "Discuss" });
    const later = store.addConcept(goal.id, { title: "Later", pack: "history", masteryCriteria: "Later" });
    store.db.run("INSERT INTO milestones (id, goal_id, title, checkpoint, position) VALUES ('g1', ?, 'Talk', 'Talk', 0), ('g2', ?, 'Later', 'Later', 1)", goal.id, goal.id);
    store.db.run("INSERT INTO milestone_concepts (milestone_id, concept_id) VALUES ('g1', ?), ('g2', ?)", talk, later);
    expect(store.concepts(goal.id).find((c) => c.id === later)?.gatedBy).toBeNull();
  });

  it("a new assessment replaces the open one only once it's ready; a crash leaves nothing preparing", async () => {
    const { goal } = roadmap("relaxed");
    const first = sseDone(await (await post(`/api/goals/${goal.slug}/assessments`, { kind: "diagnostic" })).text()).assessment;
    store.db.run("INSERT INTO assessments (id, goal_id, kind, status, concept_ids, created_at) VALUES ('crashed', ?, 'diagnostic', 'preparing', '[]', '2026-12-01')", goal.id);
    expect(Assessments.recoverInterrupted(store)).toBe(1);
    expect(assessments.get(first.id).status).toBe("open");
    const second = sseDone(await (await post(`/api/goals/${goal.slug}/assessments`, { kind: "diagnostic" })).text()).assessment;
    expect(assessments.get(first.id).status).toBe("abandoned");
    expect(assessments.get(second.id).status).toBe("open");
  });

  it("rebuilding the roadmap abandons its open assessments", async () => {
    const { DraftSchema } = await import("../planner/draft.ts");
    const { timeFit } = await import("../planner/timefit.ts");
    const goal = store.createGoal({ kind: "competence", statement: "French Revolution", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
    const draft = DraftSchema.parse({
      summary: "Causes, then the revolution, then the terror.",
      capstone: { description: "Explain the revolution.", rubric: ["causes", "course"] },
      concepts: ["Old Regime", "1789", "The Terror"].map((t, i) => ({ key: `k${i}`, title: t, masteryCriteria: `Explain ${t}`, estHours: 2, pack: "history", ...(i ? { prereqs: [`k${i - 1}`] } : {}) })),
      milestones: [{ title: "All", conceptKeys: ["k0", "k1", "k2"], checkpoint: "Explain it" }],
    });
    const plan = store.saveDraftPlan(goal.id, { draft, timeFit: timeFit({ studyHours: 6, weeklyHours: 3, deadline: null, profileWeeklyHours: 3 }), model: "ollama/test", attempts: 1 });
    store.approvePlan(goal.id, plan.id);
    const { assessment } = sseDone(await (await post(`/api/goals/${goal.slug}/assessments`, { kind: "diagnostic" })).text());
    store.reopenPlan(goal.id);
    expect(assessments.get(assessment.id).status).toBe("abandoned");
  });
});
