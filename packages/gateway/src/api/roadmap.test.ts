import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import { DraftSchema } from "../planner/draft.ts";
import { plannerUserPrompt, PLANNER_SYSTEM, UNKNOWN_START } from "../planner/prompt.ts";
import { timeFit } from "../planner/timefit.ts";
import { practicePack } from "../packs/registry.ts";
import { programmingPack } from "../packs/programming/pack.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { Verifier } from "../verify/verifier.ts";

const DRAFT = DraftSchema.parse({
  summary: "Basics first, then functions.",
  capstone: { description: "Write a small text-processing script.", rubric: ["Works", "Readable"] },
  concepts: [
    { key: "vars", title: "Variables and types", masteryCriteria: "Use ints, strings and lists", estHours: 3, pack: "programming" },
    { key: "funcs", title: "Functions", masteryCriteria: "Write functions with parameters and returns", estHours: 4, pack: "programming", prereqs: ["vars"] },
    { key: "loops", title: "Loops", masteryCriteria: "Iterate over lists and strings", estHours: 3, pack: "programming", prereqs: ["vars"] },
  ],
  milestones: [{ title: "Python basics", conceptKeys: ["vars", "funcs", "loops"], checkpoint: "Write and test a function" }],
});

describe("rebuild roadmap (R1)", () => {
  let home: string;
  let store: Store;
  let server: Server;
  let base: string;
  const post = (path: string) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "om-roadmap-"));
    await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
    store = new Store(statePath(home));
    server = createGateway({ home, store, streamer: { streamSimple: () => (async function* () {})() } });
    base = `http://127.0.0.1:${await listen(server, 0)}`;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    store.close();
    await rm(home, { recursive: true, force: true });
  });

  async function approvedGoal() {
    const goal = store.createGoal({ kind: "competence", statement: "Learn Python", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
    const tf = timeFit({ studyHours: 10, weeklyHours: 3, deadline: null, profileWeeklyHours: 3 });
    const draft = store.saveDraftPlan(goal.id, { draft: DRAFT, timeFit: tf, model: "ollama/test", attempts: 1 });
    store.approvePlan(goal.id, draft.id);
    return { goal, planId: draft.id };
  }

  it("reopens an unused roadmap as a draft and clears what it produced", async () => {
    const { goal, planId } = await approvedGoal();
    store.createSession(goal.id, "h", {}); // a prepared, unstarted session doesn't count as progress
    expect((await (await fetch(`${base}/api/goals/${goal.slug}`)).json()).canRebuild).toBe(true);

    const r = await post(`/api/goals/${goal.slug}/plan/reopen`);
    expect(r.status).toBe(200);
    expect((await r.json()).plan).toMatchObject({ id: planId, status: "draft", approvedAt: null });
    expect(store.concepts(goal.id)).toEqual([]);
    expect(store.milestones(goal.id)).toEqual([]);
    expect(store.currentSession(goal.id)).toBeUndefined();
    expect(store.journal(goal.id).at(-1)?.text).toMatch(/reopened/);

    // It can be approved again as is.
    store.approvePlan(goal.id, planId);
    expect(store.concepts(goal.id)).toHaveLength(3);
  });

  it("counts a started session as progress even after it was discarded (it holds a tutor conversation)", async () => {
    const { goal } = await approvedGoal();
    const id = store.createSession(goal.id, "h", {});
    store.updateSession(id, { status: "active", startedAt: true });
    store.addTutorMessage(id, "user", "Why?");
    store.updateSession(id, { status: "discarded" }); // "New session…" replaces an active one
    expect(store.hasProgress(goal.id)).toBe(true);
    expect((await post(`/api/goals/${goal.slug}/plan/reopen`)).status).toBe(409);
    expect(store.tutorMessages(id)).toHaveLength(1);
  });

  it("refuses once there's progress, and when there's nothing approved", async () => {
    const { goal } = await approvedGoal();
    store.recordEvidence(store.concepts(goal.id)[0]!.id, { kind: "problem", score: 1, grader: "deterministic" });
    expect(store.hasProgress(goal.id)).toBe(true);
    expect((await (await fetch(`${base}/api/goals/${goal.slug}`)).json()).canRebuild).toBe(false);
    expect((await post(`/api/goals/${goal.slug}/plan/reopen`)).status).toBe(409);

    const fresh = store.createGoal({ kind: "competence", statement: "Learn Go", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
    expect((await post(`/api/goals/${fresh.slug}/plan/reopen`)).status).toBe(404);
  });
});

describe("planner prompt (R1)", () => {
  const goal = {
    id: "g", learnerId: "l", slug: "g", kind: "competence" as const, statement: "Become a quant", why: null, deadline: null, weeklyHours: 5,
    selfEstimate: null, selfEstimateNote: null, targetLevel: "working" as const, targetNote: null, mode: "relaxed" as const,
    integrity: "feedback" as const, language: "en", status: "active" as const, createdAt: "", updatedAt: "",
  };

  it("plans from the goal itself when the starting point is unknown, and promises no diagnostic", () => {
    const prompt = plannerUserPrompt({ goal, profile: null, sources: [] });
    expect(prompt).toContain("Starting point: not given");
    expect(prompt).toContain(UNKNOWN_START);
    expect(prompt + PLANNER_SYSTEM).not.toMatch(/diagnostic will/i);
    expect(plannerUserPrompt({ goal: { ...goal, selfEstimate: "comfortable" }, profile: null, sources: [] })).not.toContain(UNKNOWN_START);
  });

  it("offers a programming pack to the planner", () => {
    expect(PLANNER_SYSTEM).toMatch(/programming \(writing Python code/);
    expect(DRAFT.concepts[0]!.pack).toBe("programming");
    expect(practicePack("programming")).toBe(programmingPack);
  });
});

describe("programming pack (R1)", () => {
  let verifier: Verifier;
  beforeAll(() => {
    verifier = new Verifier();
  });
  afterAll(async () => {
    await verifier.close();
  });

  const item = {
    type: "code" as const,
    prompt: "Return the first word of `s`, or `''` if there is none.",
    starter: "def first_word(s):\n    pass",
    reference: "def first_word(s):\n    parts = s.split()\n    return parts[0] if parts else ''",
    tests: "assert first_word('hello world') == 'hello'\nassert first_word('') == ''\nassert first_word('  hi ') == 'hi'",
    solution: "Split on whitespace and take the first part.",
    hints: [],
    difficulty: 1,
  };
  const ctx = () => ({ streamer: { streamSimple: () => (async function* () {})() }, config: ConfigSchema.parse({}), verifier, goal: {} as never });

  it("proves exercises by running them, and grades answers with the tests", { timeout: 180_000 }, async () => {
    expect(await programmingPack.verify(item, ctx())).toEqual({ item });
    expect(await programmingPack.verify({ ...item, reference: "def first_word(s):\n    return s.split()[0]" }, ctx())).toMatchObject({ reason: expect.stringMatching(/fails/) });
    expect(await programmingPack.verify({ ...item, starter: item.reference }, ctx())).toMatchObject({ reason: expect.stringMatching(/starter/) });

    expect(await programmingPack.grade(item, item.reference, ctx())).toMatchObject({ correct: true, grader: "deterministic" });
    const wrong = await programmingPack.grade(item, "def first_word(s):\n    return s", ctx());
    expect(wrong.correct).toBe(false);
    expect(programmingPack.publicView(item)).not.toHaveProperty("reference");
  });
});

describe("reading model JSON (R1: code inside lessons)", async () => {
  const { extractJson } = await import("../planner/draft.ts");

  it("survives a Markdown code fence inside a JSON string", () => {
    const body = { explanation: "Example:\n```python\ndef f():\n    return 1\n```\nDone." };
    const reply = "Here it is:\n```json\n" + JSON.stringify(body) + "\n```";
    expect(extractJson(reply)).toEqual(body);
  });

  it("repairs raw line breaks and tabs inside strings", () => {
    const reply = '```json\n{ "code": "def f():\n\treturn 1", "n": 2 }\n```';
    expect(extractJson(reply)).toEqual({ code: "def f():\n\treturn 1", n: 2 });
  });

  it("doesn't mistake a code block inside an unfenced reply for the reply", () => {
    const reply = '{"explanation": "Output:\n```\n42\n```\nDone", "n": 1}';
    expect(extractJson(reply)).toEqual({ explanation: "Output:\n```\n42\n```\nDone", n: 1 });
  });

  it("keeps a backslash before a raw line break (Python line continuation)", () => {
    // The model wrote a backslash and then a real line break inside a JSON string.
    const reply = '```json\n{ "code": "x = 1 + \\\n    2", "tab": "a\tb" }\n```';
    expect(extractJson(reply)).toEqual({ code: "x = 1 + \\\n    2", tab: "a\tb" });
  });

  it("still reports replies that aren't JSON", () => {
    expect(() => extractJson("no json here")).toThrow(/no JSON object/);
    expect(() => extractJson("```json\n{ broken: \n```")).toThrow(/doesn't parse/);
  });
});
