import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { Connections } from "./connections.ts";
import { Fields } from "./fields.ts";
import { LADDERS } from "./ladders.ts";
import { standingView } from "./view.ts";

let home: string;
let store: Store;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-connections-"));
  store = new Store(statePath(home));
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

const config = ConfigSchema.parse({ models: { primary: "ollama/test" } });
const resolve = async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" });

/**
 * Titles "LA …" sort into Linear algebra, the rest into Topology; "#n" covers entry n.
 * `question` answers the connection prompt; grading returns the next score in `grades`.
 */
function model(opts: { question?: (user: string) => unknown; grades?: number[] } = {}) {
  const grades = [...(opts.grades ?? [0.9])];
  const prompts: string[] = [];
  const streamer: Streamer = {
    streamSimple: (_m, c) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        const system = c.systemPrompt ?? "";
        const user = String(c.messages[0]!.content);
        const lines = (user.split("Concepts:")[1] ?? "").split("\n").filter((l) => /^\d+\. /.test(l));
        let answer: unknown;
        if (system.includes("sort a learner's study concepts")) answer = { concepts: lines.map((l, i) => ({ i: i + 1, field: "Mathematics", subfield: /\. LA/.test(l) ? "Linear algebra" : "Topology" })) };
        else if (system.includes("rung syllabi")) answer = { rungs: LADDERS.academic.rungs.map((r, i) => ({ rung: i + 1, capability: `Can do it at ${r.name} level`, entries: [`Entry ${2 * i + 1}`, `Entry ${2 * i + 2}`] })) };
        else if (system.includes("match a learner's study concepts")) answer = { matches: lines.map((l, i) => ({ concept: i + 1, full: [Number(/#(\d+)/.exec(l)![1])] })) };
        else if (system.includes("connection question")) {
          prompts.push(user);
          answer = opts.question ? opts.question(user) : { question: "How does A relate to B, and where does the analogy break?", rubric: ["states the shared structure", "says where it breaks"], reference: "They share a structure, which breaks when the space isn't finite-dimensional." };
        } else answer = { score: grades.length > 1 ? grades.shift() : grades[0], feedback: "Noted.", misconception: null };
        yield { type: "text_delta", delta: "```json\n" + JSON.stringify(answer) + "\n```" };
        yield { type: "done", reason: "stop" };
      })(),
  };
  return { streamer, prompts };
}

function goalWith(statement: string, titles: string[]) {
  const g = store.createGoal({ kind: "competence", statement, weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
  const ids = titles.map((t) => store.addConcept(g.id, { title: t, pack: "math", masteryCriteria: `Can use ${t}` }));
  return { goal: g, ids };
}
const master = (id: string) => {
  for (let k = 0; k < 3; k++) store.recordEvidence(id, { kind: "practice", score: 1, grader: "deterministic" });
};

/** Linear algebra: 2 concepts; Topology: 2 concepts in one goal and 1 in another. All mastered unless told otherwise. */
async function learner(m = model(), masterAll = true) {
  const la = goalWith("Linear algebra", ["LA bases #1", "LA maps #2"]);
  const t1 = goalWith("Topology 1", ["Compactness #1", "Open sets #2"]);
  const t2 = goalWith("Topology 2", ["Quotients #3"]);
  await new Fields({ store, streamer: m.streamer, config: async () => config, resolve }).prepare();
  if (masterAll) [...la.ids, ...t1.ids, ...t2.ids].forEach(master);
  return { la, t1, t2, m, connections: new Connections({ store, streamer: m.streamer, config: async () => config, resolve }) };
}

describe("connection questions (N2)", () => {
  it("pairs concepts mastered by evidence: across subfields first, then across goals; never within one goal's subfield", async () => {
    const t = await learner();
    const pairs = t.connections.candidates().map(([a, b]) => `${a.title} + ${b.title}`);
    // 2 LA × 3 topology across subfields, then Quotients with each of Topology 1's two (other goal, same subfield).
    expect(pairs).toHaveLength(8);
    expect(pairs.slice(0, 6).every((p) => p.includes("LA "))).toBe(true);
    expect(pairs.slice(6)).toEqual(["Compactness #1 + Quotients #3", "Open sets #2 + Quotients #3"]);
    expect(pairs).not.toContain("Compactness #1 + Open sets #2"); // one goal, one subfield
    expect(pairs).not.toContain("LA bases #1 + LA maps #2");
    // Variety: after one question, the next pair uses concepts not asked about yet.
    const first = await t.connections.next();
    await t.connections.answer(first.id, "An answer.");
    const [a, b] = t.connections.candidates()[0]!;
    expect([a.id, b.id]).not.toContain(first.a.id);
    expect([a.id, b.id]).not.toContain(first.b.id);
  });

  it("has nothing to ask until two such concepts are mastered; a placed concept doesn't count", async () => {
    const t = await learner(model(), false);
    expect(t.connections.candidates()).toHaveLength(0);
    await expect(t.connections.next()).rejects.toThrow(/nothing to connect yet/);
    master(t.la.ids[0]!);
    store.db.run("UPDATE concepts SET placed_at = ? WHERE id = ?", new Date().toISOString(), t.t1.ids[0]!);
    expect(t.connections.candidates()).toHaveLength(0);
  });

  it("asks, grades, and keeps the result as evidence for the link only", async () => {
    const t = await learner();
    const before = JSON.stringify(standingView(store));
    const evidenceBefore = store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM evidence")!.n;

    const q = await t.connections.next();
    expect(q).toMatchObject({ status: "open", reference: null, proven: false });
    expect(t.m.prompts[0]).toMatch(/Concept A: Compactness #1 \(Mathematics → Topology\)\. The learner can: Can use Compactness #1/);
    expect((await t.connections.next()).id).toBe(q.id); // one open question at a time

    const done = await t.connections.answer(q.id, "Both are about finiteness: a basis is a finite spanning set, and compactness gives finite subcovers.");
    expect(done).toMatchObject({ status: "answered", score: 0.9, proven: true, appealable: true });
    expect(done.reference).toMatch(/share a structure/);
    await expect(t.connections.answer(q.id, "again")).rejects.toThrow(/already answered/);

    // The link is recorded; neither concept's evidence, mastery or standing moved.
    expect(t.connections.proven()).toHaveLength(1);
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM evidence")!.n).toBe(evidenceBefore);
    expect(JSON.stringify(standingView(store))).toBe(before);
    expect(t.connections.list()).toMatchObject({ open: null, available: 7 });
  });

  it("a weak link lowers nothing, and its pair can be asked again later", async () => {
    const t = await learner(model({ grades: [0.3] }));
    const before = JSON.stringify(standingView(store));
    const q = await t.connections.next();
    const done = await t.connections.answer(q.id, "Not sure.");
    expect(done).toMatchObject({ score: 0.3, proven: false });
    expect(JSON.stringify(standingView(store))).toBe(before);
    expect(t.connections.proven()).toHaveLength(0);
    const pairs = t.connections.candidates();
    expect(pairs).toHaveLength(8); // still there…
    expect(`${pairs.at(-1)![0].title} + ${pairs.at(-1)![1].title}`).toBe(`${q.a.title} + ${q.b.title}`); // …but last
  });

  it("gives one second opinion, and its grade stands", async () => {
    const t = await learner(model({ grades: [0.5, 0.85] }));
    const q = await t.connections.next();
    await t.connections.answer(q.id, "A real answer.");
    const second = await t.connections.appeal(q.id);
    expect(second).toMatchObject({ score: 0.85, originalScore: 0.5, proven: true, appealable: false });
    await expect(t.connections.appeal(q.id)).rejects.toThrow(/already has a second opinion/);
  });

  it("sets aside pairs with no genuine connection, and pairs the learner skips", async () => {
    let asked = 0;
    const t = await learner(model({ question: () => (++asked === 1 ? { none: true } : { question: "How do these two ideas relate to each other?", rubric: ["a", "b b b"].map((x) => `${x} point`), reference: "They relate through a shared structure." }) }));
    const q = await t.connections.next();
    expect(asked).toBe(2); // the first pair was set aside
    expect(t.connections.list().available).toBe(6); // 8 − the set-aside pair − the open one
    t.connections.skip(q.id);
    expect(t.connections.list()).toMatchObject({ open: null, available: 6 });
    await expect(async () => t.connections.get(q.id)).rejects.toThrow(/not found/);
  });

  it("says so when the pairs it tried had no real connection but others remain", async () => {
    const t = await learner(model({ question: () => ({ none: true }) }));
    await expect(t.connections.next()).rejects.toThrow(/3 pairs tried had no real connection and were set aside\. Ask again/);
    expect(t.connections.list().available).toBe(5);
  });
});

describe("/api/connections", () => {
  let server: Server;
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  it("writes a question, takes an answer, and lists the link", async () => {
    await saveConfig(config, home);
    const t = await learner();
    server = createGateway({ home, store, streamer: t.m.streamer, connections: t.connections });
    const base = `http://127.0.0.1:${await listen(server, 0)}`;
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(await (await fetch(`${base}/api/connections`)).json()).toMatchObject({ open: null, answered: [], available: 8 });
    const made = (await (await post("/api/connections")).json()) as { connection: { id: number; reference: string | null } };
    expect(made.connection.reference).toBeNull();
    expect((await post(`/api/connections/${made.connection.id}/answer`, { response: "" })).status).toBe(400);
    const answered = (await (await post(`/api/connections/${made.connection.id}/answer`, { response: "They share finiteness." })).json()) as { connection: { proven: boolean }; answered: unknown[] };
    expect(answered.connection.proven).toBe(true);
    expect(answered.answered).toHaveLength(1);
    expect((await post("/api/connections/999/answer", { response: "x" })).status).toBe(404);
  });
});
