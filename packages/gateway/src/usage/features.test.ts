import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { checkAgainstSources } from "../packs/sourcecheck.ts";
import { createGateway, listen } from "../server.ts";
import { Connections } from "../standing/connections.ts";
import { Fields } from "../standing/fields.ts";
import { LADDERS } from "../standing/ladders.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { estimateConnection, estimateExam, featureUsage, LIBRARY_FEATURES, STANDING_FEATURES } from "./features.ts";
import { UsageLedger } from "./ledger.ts";
import { setUsageRecorder } from "./scope.ts";

let home: string;
let store: Store;
let ledger: UsageLedger;

const config = ConfigSchema.parse({ models: { primary: "anthropic/claude-haiku-5-5" } });
const resolve = async () => ({ provider: { id: "anthropic" } as never, modelId: "claude-haiku-5-5", apiKey: "x" });

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-features-"));
  store = new Store(statePath(home));
  ledger = new UsageLedger(store.db, { config: async () => config });
  setUsageRecorder(ledger.recorder);
});
afterEach(async () => {
  setUsageRecorder(null);
  await ledger.flush();
  store.close();
  await rm(home, { recursive: true, force: true });
});

/** A model that answers each job by its system prompt and reports token usage, as a real one does. */
function model(): Streamer {
  return {
    streamSimple: (_m, c) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        const system = c.systemPrompt ?? "";
        const user = String(c.messages[0]!.content);
        const lines = (user.split("Concepts:")[1] ?? "").split("\n").filter((l) => /^\d+\. /.test(l));
        let answer: unknown;
        if (system.includes("sort a learner's study concepts")) answer = { concepts: lines.map((l, i) => ({ i: i + 1, field: "Mathematics", subfield: /\. LA/.test(l) ? "Linear algebra" : "Topology" })) };
        else if (system.includes("rung syllabi")) answer = { rungs: LADDERS.academic.rungs.map((r, i) => ({ rung: i + 1, capability: `Can do it at ${r.name} level`, entries: [`Entry ${2 * i + 1}`, `Entry ${2 * i + 2}`] })) };
        else if (system.includes("match a learner's study concepts")) answer = { matches: lines.map((_, i) => ({ concept: i + 1, full: [1] })) };
        else if (system.includes("connection question")) answer = { question: "How does A relate to B in practice?", rubric: ["names the link", "says where it breaks"], reference: "They share a structure that breaks in infinite dimensions." };
        else if (system.includes("against a passage")) answer = { verdicts: [] };
        else answer = { score: 0.9, feedback: "Good.", misconception: null };
        yield { type: "text_delta", delta: "```json\n" + JSON.stringify(answer) + "\n```" };
        yield { type: "done", reason: "stop", message: { usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 } } };
      })(),
  };
}

function goalWith(statement: string, titles: string[]) {
  const g = store.createGoal({ kind: "competence", statement, weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
  const ids = titles.map((t) => store.addConcept(g.id, { title: t, pack: "math", masteryCriteria: "Can do it" }));
  return { goal: g, ids };
}

describe("usage by feature (U2)", () => {
  it("tags every model call a feature makes, whatever kind of job it is", async () => {
    const la = goalWith("Linear algebra", ["LA bases"]);
    const topo = goalWith("Topology", ["Open sets"]);
    const streamer = model();
    await new Fields({ store, streamer, config: async () => config, resolve }).prepare();
    for (const id of [...la.ids, ...topo.ids]) for (let k = 0; k < 3; k++) store.recordEvidence(id, { kind: "practice", score: 1, grader: "deterministic" });
    const connections = new Connections({ store, streamer, config: async () => config, resolve });
    const q = await connections.next();
    await connections.answer(q.id, "They share finiteness.");
    await checkAgainstSources({ streamer, config, goal: topo.goal, resolve }, [{ prompt: "Q", expected: "A" }], [{ title: "Book", excerpt: "A passage that is long enough to be checked against, certainly." }]);
    await ledger.flush();

    const rows = store.db.all<{ feature: string | null; purpose: string; n: number }>("SELECT feature, purpose, COUNT(*) AS n FROM model_calls GROUP BY feature, purpose ORDER BY feature, purpose");
    expect(rows).toEqual([
      { feature: "connections", purpose: "grade", n: 1 }, // grading the answer is still a grading job…
      { feature: "connections", purpose: "practice", n: 1 }, // …and writing the question a practice job
      { feature: "fields", purpose: "standing", n: 5 }, // 2 sorts, 2 syllabi… and matching
      { feature: "source_check", purpose: "answer_check", n: 1 },
    ].map((r) => (r.feature === "fields" ? { ...r, n: rows.find((x) => x.feature === "fields")!.n } : r)));
    expect(rows.find((x) => x.feature === "fields")!.n).toBeGreaterThanOrEqual(5);

    const standing = featureUsage(store.db, STANDING_FEATURES);
    expect(Object.keys(standing.byFeature).sort()).toEqual(["connections", "fields"]);
    expect(standing.byFeature.connections).toMatchObject({ calls: 2, tokens: 300 });
    expect(standing.total.calls).toBe(standing.byFeature.fields!.calls + 2);
    expect(standing.total.costUsd).toBeGreaterThan(0); // priced: Haiku has a list price
    expect(featureUsage(store.db, LIBRARY_FEATURES).total.calls).toBe(1);
    // Per goal: the connection is billed to its first concept's goal.
    expect(featureUsage(store.db, ["connections"], store.conceptWithGoal(q.a.id).goal.id).total.calls).toBe(2);

    const report = ledger.summary("2000-01-01T00:00:00Z", "2100-01-01T00:00:00Z");
    expect(report.byFeature.map((g) => g.key).sort()).toEqual(["connections", "fields", "source_check"]);
  });

  it("leaves core learning untagged and groups it under the empty key", async () => {
    // (Scope merging itself — an inner job keeping the outer feature — is what the first test shows with real calls.)
    await ledger.record({ provider: "anthropic", model: "claude-haiku-5-5", input: 10, output: 5, cacheRead: 0, cacheWrite: 0, durationMs: 1, status: "ok", fallback: false, feature: "vetting", purpose: "grade" });
    await ledger.record({ provider: "anthropic", model: "claude-haiku-5-5", input: 10, output: 5, cacheRead: 0, cacheWrite: 0, durationMs: 1, status: "ok", fallback: false, purpose: "lesson" });
    expect(store.db.all<{ feature: string | null }>("SELECT feature FROM model_calls ORDER BY id").map((r) => r.feature)).toEqual(["vetting", null]);
    expect(ledger.summary("2000-01-01T00:00:00Z", "2100-01-01T00:00:00Z").byFeature.map((g) => [g.key, g.calls])).toEqual(expect.arrayContaining([["vetting", 1], ["", 1]]));
  });

  it("estimates an exam and a connection question before they're asked for", async () => {
    const ctx = { db: store.db, config };
    const exam = await estimateExam(ctx, 6);
    const connection = await estimateConnection(ctx);
    expect(exam.tokens[0]).toBeGreaterThan(0);
    expect(exam.tokens[1]).toBeGreaterThan(connection.tokens[1]); // six questions cost more than one
    expect(exam.costUsd![1]).toBeGreaterThan(0);
    expect((await estimateExam(ctx, 12)).tokens[1]).toBeGreaterThan(exam.tokens[1]);
  });
});

describe("usage in the feature APIs", () => {
  let server: Server;
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  it("reports what standing, connections and a goal's library have cost, with estimates", async () => {
    await saveConfig(config, home);
    const { goal } = goalWith("Topology", ["Open sets"]);
    const streamer = model();
    const fields = new Fields({ store, streamer, config: async () => config, resolve });
    await fields.prepare();
    await ledger.flush();
    server = createGateway({ home, store, streamer, fields });
    const base = `http://127.0.0.1:${await listen(server, 0)}`;
    const standing = (await (await fetch(`${base}/api/standing`)).json()) as { usage: { total: { calls: number; tokens: number }; byFeature: Record<string, { calls: number }> }; estimates: { exam: object; sorting: unknown } };
    expect(standing.usage.total.calls).toBeGreaterThanOrEqual(3);
    expect(standing.usage.byFeature.fields!.calls).toBe(standing.usage.total.calls);
    expect(standing.estimates).toMatchObject({ exam: {}, sorting: null }); // nothing pending, no rung held
    const connections = (await (await fetch(`${base}/api/connections`)).json()) as { estimate: { tokens: number[] }; usage: { calls: number } };
    expect(connections.estimate.tokens[1]).toBeGreaterThan(0);
    expect(connections.usage.calls).toBe(0);
    const library = (await (await fetch(`${base}/api/goals/${goal.slug}/library`)).json()) as { usage: { total: { calls: number } }; estimates: { suggest: { tokens: number[] }; vet: { tokens: number[] } } };
    expect(library.usage.total.calls).toBe(0);
    expect(library.estimates.suggest.tokens[1]).toBeGreaterThan(0);
    expect(library.estimates.vet.tokens[1]).toBeGreaterThan(0);
  });
});
