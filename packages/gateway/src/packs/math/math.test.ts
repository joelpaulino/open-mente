import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ConfigSchema, saveConfig } from "../../config.ts";
import type { StreamEvent, Streamer } from "../../models/runtime.ts";
import { createGateway, listen } from "../../server.ts";
import { statePath } from "../../state/db.ts";
import { Store } from "../../state/store.ts";
import { Verifier } from "../../verify/verifier.ts";
import { isTrivialCheck, MathItemSchema } from "./items.ts";
import { hasProgramming, mathPack, shownInPractice } from "./pack.ts";
import { MATH_SYSTEM } from "./prompt.ts";

const ITEMS = [
  // valid numeric
  { type: "numeric", prompt: "Compute $\\int_0^3 x^2\\,dx$.", answer: "9", check: "integrate(x**2, (x, 0, 3))", solution: "$x^3/3$ from 0 to 3 is 9.", hints: ["Power rule"], difficulty: 1 },
  // WRONG numeric: stated answer disagrees with its own check
  { type: "numeric", prompt: "Compute $\\int_0^2 x^2\\,dx$.", answer: "4", check: "integrate(x**2, (x, 0, 2))", solution: "It is 8/3.", hints: [], difficulty: 1 },
  // trivial check that just restates the answer
  { type: "numeric", prompt: "What is $2+2$?", answer: "4", check: "4", solution: "Four.", hints: [], difficulty: 1 },
  // valid expression
  { type: "expression", prompt: "Differentiate $\\sin(x^2)$.", answer: "2*x*cos(x^2)", variables: ["x"], check: "diff(sin(x**2), x)", solution: "Chain rule.", hints: [], difficulty: 2 },
  // valid code
  {
    type: "code",
    prompt: "Write `det2(m)` for a 2×2 matrix.",
    starter: "def det2(m):\n    pass",
    reference: "def det2(m):\n    return m[0][0]*m[1][1] - m[0][1]*m[1][0]",
    tests: "assert det2([[1,2],[3,4]]) == -2\nassert det2([[2,0],[0,3]]) == 6",
    solution: "$ad - bc$.",
    hints: [],
    difficulty: 2,
  },
  // WRONG code: reference fails its tests
  { type: "code", prompt: "Write `sq(x)` returning x squared.", starter: "def sq(x):\n    pass", reference: "def sq(x):\n    return x * 2", tests: "assert sq(3) == 9\nassert sq(2) == 4", solution: "Multiply x by itself.", hints: [], difficulty: 1 },
  // malformed: missing check
  { type: "numeric", prompt: "Compute 1+1.", answer: "2", solution: "Two.", difficulty: 1 },
];

/** What the grader was asked (PW2): a worked answer is graded by a model, as a check-in problem is. */
const graded: string[] = [];
const streamer: Streamer = {
  streamSimple: (_model, context) =>
    (async function* (): AsyncGenerator<StreamEvent> {
      if (context.systemPrompt?.startsWith("You grade a learner's")) {
        graded.push(JSON.stringify(context.messages));
        // Graded from a photo (PH9): what it says comes back with the grade.
        const photo = JSON.stringify(context.messages).includes('"type":"image"');
        yield { type: "text_delta", delta: "```json\n" + JSON.stringify({ score: 0.9, feedback: "Right steps and the right result.", misconception: null, ...(photo ? { transcript: "$x^3/3$ from 0 to 3 is $9$" } : {}) }) + "\n```" };
      } else yield { type: "text_delta", delta: "```json\n" + JSON.stringify({ items: ITEMS }) + "\n```" };
      yield { type: "done", reason: "stop" };
    })(),
};

let home: string;
let store: Store;
let verifier: Verifier;
let server: Server;
let base: string;
let conceptId: string;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "om-math-"));
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
  store = new Store(statePath(home));
  store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 60 }] });
  const goal = store.createGoal({ kind: "competence", statement: "Calculus refresh", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
  conceptId = store.addConcept(goal.id, { title: "Integrals and derivatives", pack: "math", masteryCriteria: "Compute basic integrals and derivatives" });
  verifier = new Verifier();
  server = createGateway({ home, store, streamer, verifier });
  base = `http://127.0.0.1:${await listen(server, 0)}`;
}, 180_000);
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await verifier.close();
  store.close();
  await rm(home, { recursive: true, force: true });
});

const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("items", () => {
  it("spots checks that merely restate the answer", () => {
    expect(isTrivialCheck(MathItemSchema.parse(ITEMS[2]))).toBe(true);
    expect(isTrivialCheck(MathItemSchema.parse(ITEMS[0]))).toBe(false);
  });
});

describe("programming in a math concept (CK9)", () => {
  const concept = { title: "Dividing fractions", masteryCriteria: "Divides two fractions and simplifies." };
  it("is only where the concept itself is about it", () => {
    for (const no of ["Grade 6 honors program: fractions", "Linear programming", "Dynamic programming and optimisation", "Coding theory", "Morse code and modular arithmetic", "QR code geometry", "Numerical methods", "Decoding matrices"])
      expect(hasProgramming({ title: no, masteryCriteria: "Solves problems." }), no).toBe(false);
    for (const yes of ["Numerical methods in Python", "Discrete math for programmers", "Linear algebra with coding exercises", "Statistics (coding in R)", "Scientific computing"])
      expect(hasProgramming({ title: yes, masteryCriteria: "Solves problems." }), yes).toBe(true);
    expect(hasProgramming({ title: "Euclid's algorithm", masteryCriteria: "Implements it in code." })).toBe(true);
    expect(mathPack.typesFor!({} as never, concept as never)).toEqual(["numeric", "expression", "choice"]);
    // The writer is told how to write one only then.
    expect(MATH_SYSTEM).not.toContain('"type": "code"');
    expect(MATH_SYSTEM).toMatch(/Never ask the learner to write a program/);
  });
  it("hides a programming problem already written for a pure-math concept, and nothing else", () => {
    const code = { pack: "math", type: "code" };
    expect(shownInPractice(code, concept)).toBe(false);
    expect(shownInPractice(code, { title: "Numerical methods in Python", masteryCriteria: "Implements Newton's method." })).toBe(true);
    expect(shownInPractice({ pack: "math", type: "numeric" }, concept)).toBe(true);
    expect(shownInPractice({ pack: "programming", type: "code" }, concept)).toBe(true);
  });
});

describe("math practice", { timeout: 180_000 }, () => {
  let items: { id: string; type: string; answer?: string; solution?: string }[];

  it("only verified problems reach the learner, without their answers", async () => {
    const sse = await (await post(`/api/concepts/${conceptId}/practice`, { count: 5 })).text();
    const done = JSON.parse(/event: done\ndata: (.*)\n/.exec(sse)![1]!);
    items = done.items;
    // No programming in mathematics: a "write a function" problem the model offers anyway is not kept.
    expect(items.map((i) => i.type)).toEqual(["numeric", "expression"]);
    expect(done.rejected).toBeGreaterThanOrEqual(4);
    expect(sse).toContain("event: progress");
    expect(sse).toMatch(/stated answer 4 != computed 8\/3/);
    expect(sse).toMatch(/restates the answer/);
    // Nothing that would give the answer away is sent before an attempt.
    const raw = JSON.stringify(items);
    for (const secret of ['"answer"', '"check"', '"reference"', '"tests"', '"solution"']) expect(raw).not.toContain(secret);
  });

  it("grades answers deterministically and records the first attempt as evidence", async () => {
    const [numeric, expression] = items;
    const wrong = await (await post(`/api/items/${numeric!.id}/attempt`, { response: "27" })).json();
    expect(wrong).toMatchObject({ correct: false, score: 0, counted: true });
    expect(wrong.item.solution).toContain("$x^3/3$");
    // A retry after feedback is graded but doesn't count again.
    const retry = await (await post(`/api/items/${numeric!.id}/attempt`, { response: "9" })).json();
    expect(retry).toMatchObject({ correct: true, counted: false });

    // An answer that can't be read isn't wrong (CK8): refused, nothing recorded, so the next one is the first attempt.
    const unread = await post(`/api/items/${expression!.id}/attempt`, { response: "2x cos(x^2" });
    expect(unread.status).toBe(422);
    expect(((await unread.json()) as { message: string }).message).toMatch(/couldn't read that answer.*It isn't counted: write it again\./);
    const expr = await (await post(`/api/items/${expression!.id}/attempt`, { response: "2x cos(x^2)" })).json();
    expect(expr).toMatchObject({ correct: true, score: 1, counted: true });

    const evidence = store.db.all<{ kind: string; score: number; grader: string }>("SELECT kind, score, grader FROM evidence ORDER BY id");
    expect(evidence).toEqual([
      { kind: "problem", score: 0, grader: "deterministic" },
      { kind: "problem", score: 1, grader: "deterministic" },
    ]);
  });

  it("lists items with their attempts, and refuses unsupported packs", async () => {
    const list = await (await fetch(`${base}/api/concepts/${conceptId}/practice`)).json();
    expect(list.supported).toBe(true);
    expect(list.items[0].attempts).toHaveLength(2);
    const goalId = store.listGoals()[0]!.id;
    // "General" concepts have lessons and checks but no practice pack.
    const general = store.addConcept(goalId, { title: "Study habits", pack: "general", masteryCriteria: "Plan a week" });
    expect((await post(`/api/concepts/${general}/practice`, {})).status).toBe(409);
    expect((await post("/api/items/nope/attempt", { response: "1" })).status).toBe(404);
  });

  it("grades a worked answer, steps and answer in one box, as a check-in problem is (PW2)", async () => {
    const [numeric] = items;
    graded.length = 0;
    const r = await post(`/api/items/${numeric!.id}/attempt`, { response: "$\\int_0^3 x^2\\,dx = [x^3/3]_0^3 = 9$", worked: true });
    expect(r.status).toBe(200);
    const g = (await r.json()) as { grader: string; score: number; correct: boolean; model: string; item: { appealable: boolean; attempts: { model: string | null }[] } };
    expect(g).toMatchObject({ grader: "llm", score: 0.9, correct: true, feedback: "Right steps and the right result." });
    expect(g.item.attempts.at(-1)!.model).toBeTruthy();
    // The grader is held to the answer the checker proved, and told to grade the working.
    expect(graded).toHaveLength(1);
    expect(graded[0]).toContain("The correct final answer (computed independently and checked): 9");
    expect(graded[0]).toContain("Grade the working");
    // A second opinion grades it again as a worked answer.
    expect(g.item.appealable).toBe(true);
    const appeal = await post(`/api/items/${numeric!.id}/appeal`, { reason: null });
    expect(appeal.status).toBe(200);
    expect(graded).toHaveLength(2);
    // Only a problem answered that way: not a multiple-choice one, and not for the youngest.
    const empty = await post(`/api/items/${numeric!.id}/attempt`, { response: "  ", worked: true });
    expect(empty.status).toBe(422);
    const young = store.createGoal({ kind: "competence", statement: "Adding to ten", weeklyHours: 1, targetLevel: "working", mode: "relaxed", language: "en", grade: "1" });
    const youngConcept = store.addConcept(young.id, { title: "Adding", pack: "math", masteryCriteria: "Adds to ten" });
    const kid = store.addItem(youngConcept, "math", "numeric", { type: "numeric", prompt: "What is 3 + 4?", answer: "7", check: "3 + 4", solution: "Seven.", hints: [], difficulty: 1 }, 1, null);
    expect((await post(`/api/items/${kid}/attempt`, { response: "7", worked: true })).status).toBe(409);
  });

  it("grades a worked answer from a photo of it, when the grader can see one (PH9)", async () => {
    const [numeric] = items;
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 7)]).toString("base64");
    vi.stubEnv("ANTHROPIC_API_KEY", "test");
    try {
      // A model that can see (the call goes to the stub whatever it's called).
      await saveConfig(ConfigSchema.parse({ models: { primary: "anthropic/claude-test" } }), home);
      graded.length = 0;
      const r = await (await post(`/api/items/${numeric!.id}/attempt`, { response: "", worked: true, photo: jpeg })).json();
      expect(r).toMatchObject({ grader: "llm", score: 0.9 });
      // Shown the picture, and what it read is the answer kept.
      expect(graded[0]).toContain('"type":"image"');
      expect(r.item.attempts.at(-1).response).toBe("$x^3/3$ from 0 to 3 is $9$");
      // Not a photo, or not a problem worked out: refused.
      expect((await post(`/api/items/${numeric!.id}/attempt`, { response: "", worked: true, photo: Buffer.from("not a photo, not at all, no, not even close to being one of those things, really").toString("base64") })).status).toBe(422);
      expect((await post(`/api/items/${numeric!.id}/attempt`, { response: "", photo: jpeg })).status).toBe(409);
      // A grader that can't see: refused, nothing called.
      await saveConfig(ConfigSchema.parse({ models: { primary: "openai/gpt-test" } }), home);
      const blind = await post(`/api/items/${numeric!.id}/attempt`, { response: "", worked: true, photo: jpeg });
      expect([blind.status, ((await blind.json()) as { error: string }).error]).toEqual([409, "no_vision"]);
      expect(graded).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
    }
  });

  it("keeps the working written above an answer with it, and checks only the answer (PW1)", async () => {
    const [numeric] = items;
    // The working written above the answer (PW1) is kept with it, and returned with the item; only the answer is checked.
    const worked = await (await post(`/api/items/${numeric!.id}/attempt`, { response: "27", working: "$\\int_0^3 x^2\\,dx = 9$, so 9" })).json();
    expect(worked).toMatchObject({ correct: false, counted: false });
    expect(worked.item.attempts.at(-1)).toMatchObject({ response: "27", working: "$\\int_0^3 x^2\\,dx = 9$, so 9" });
    expect(((await (await post(`/api/items/${numeric!.id}/attempt`, { response: "9", working: "   " })).json()) as { item: { attempts: { working: string | null }[] } }).item.attempts.at(-1)!.working).toBeNull();
    expect((await post(`/api/items/${numeric!.id}/attempt`, { response: "9", working: "x".repeat(20_001) })).status).toBe(400);
  });
});
