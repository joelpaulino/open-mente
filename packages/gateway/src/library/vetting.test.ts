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
import { addSource, getSource, listSources, SourceInputSchema, updateSource } from "./library.ts";
import { appealAssessment, assessSource, VETTING_RUBRIC, vettingQuestion } from "./vetting.ts";

let home: string;
let store: Store;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-vetting-"));
  store = new Store(statePath(home));
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

const config = ConfigSchema.parse({ models: { primary: "ollama/test" } });
const resolve = async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" });

function grader(scores: number[]) {
  const prompts: string[] = [];
  const streamer: Streamer = {
    streamSimple: (_m, c) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        prompts.push(String(c.messages[0]!.content));
        yield { type: "text_delta", delta: JSON.stringify({ score: scores.length > 1 ? scores.shift() : scores[0], feedback: "You name the author but not how the claims are supported.", misconception: null }) };
        yield { type: "done", reason: "stop" };
      })(),
  };
  return { streamer, prompts };
}

function setup() {
  const goal = store.createGoal({ kind: "competence", statement: "Learn topology", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
  const concept = store.addConcept(goal.id, { title: "Compactness", pack: "math", masteryCriteria: "Can do it" });
  const src = (o: Record<string, unknown> = {}, status: "active" | "suggested" = "active") =>
    addSource(store, goal.id, SourceInputSchema.parse({ kind: "text", title: "Munkres, Topology", concepts: [{ conceptId: concept, assign: true }], ...o }), status);
  return { goal, concept, src };
}

describe("vetting sources (N4)", () => {
  it("asks the same question of every source, by code", () => {
    expect(vettingQuestion({ title: "Munkres, Topology", kind: "text" })).toMatch(/^Before you rely on "Munkres, Topology": who is behind this source/);
    expect(vettingQuestion({ title: "My study group", kind: "person" })).toMatch(/who is behind this person or group/);
    expect(VETTING_RUBRIC).toHaveLength(4);
  });

  it("flags an assigned reading that hasn't been assessed, grades the assessment, and records it with the source only", async () => {
    const t = setup();
    const s = t.src();
    expect(s).toMatchObject({ assessment: null, needsVetting: true });
    expect(t.src({ title: "Not assigned", concepts: [{ conceptId: t.concept }] }).needsVetting).toBe(false);

    const g = grader([0.5]);
    const evidenceBefore = store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM evidence")!.n;
    const done = await assessSource({ store, streamer: g.streamer, config: async () => config, resolve }, s.id, "Munkres is a professor at MIT; the book is the standard text.");
    expect(g.prompts[0]).toContain('Before you rely on "Munkres, Topology"');
    expect(g.prompts[0]).toContain(VETTING_RUBRIC[1]);
    expect(done.assessment).toMatchObject({ score: 0.5, appealable: true, originalScore: null });
    expect(done.needsVetting).toBe(false);
    // Evidence for no concept: mastery and standing can't move.
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM evidence")!.n).toBe(evidenceBefore);
  });

  it("gives one second opinion; assessing again starts afresh", async () => {
    const t = setup();
    const s = t.src();
    const deps = { store, streamer: grader([0.5, 0.85, 0.9]).streamer, config: async () => config, resolve };
    await expect(appealAssessment(deps, s.id)).rejects.toThrow(/Assess the resource first/);
    await assessSource(deps, s.id, "First try.");
    expect((await appealAssessment(deps, s.id)).assessment).toMatchObject({ score: 0.85, originalScore: 0.5, appealable: false });
    await expect(appealAssessment(deps, s.id)).rejects.toThrow(/already has a second opinion/);
    expect((await assessSource(deps, s.id, "A better assessment.")).assessment).toMatchObject({ score: 0.9, originalScore: null, appealable: true, response: "A better assessment." });
  });

  it("drops the assessment when the source is retitled, and keeps it for other edits", async () => {
    const t = setup();
    const s = t.src();
    const deps = { store, streamer: grader([0.8]).streamer, config: async () => config, resolve };
    await assessSource(deps, s.id, "Fine.");
    const same = SourceInputSchema.parse({ kind: "text", title: "Munkres, Topology", note: "A new note", concepts: [{ conceptId: t.concept, assign: true }] });
    expect(updateSource(store, s.id, same).assessment).not.toBeNull();
    const retitled = updateSource(store, s.id, { ...same, title: "A different book" });
    expect(retitled).toMatchObject({ assessment: null, needsVetting: true });
  });

  it("only assesses sources the learner has kept, and goes when the source goes", async () => {
    const t = setup();
    const deps = { store, streamer: grader([0.8]).streamer, config: async () => config, resolve };
    const suggested = t.src({ title: "Suggested" }, "suggested");
    expect(suggested.needsVetting).toBe(false);
    await expect(assessSource(deps, suggested.id, "x")).rejects.toThrow(/Keep the resource first/);
    const s = t.src();
    await assessSource(deps, s.id, "Fine.");
    store.db.run("DELETE FROM library_sources WHERE id = ?", s.id);
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM source_assessments")!.n).toBe(0);
    expect(() => getSource(store, s.id)).toThrow(/not found/);
  });
});

describe("/api/library/:id/assess", () => {
  let server: Server;
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  it("returns each source with its vetting question, and takes an assessment", async () => {
    await saveConfig(config, home);
    const t = setup();
    const s = t.src();
    server = createGateway({ home, store, streamer: grader([0.75]).streamer });
    const base = `http://127.0.0.1:${await listen(server, 0)}`;
    const list = (await (await fetch(`${base}/api/goals/${t.goal.slug}/library`)).json()) as { sources: { vettingQuestion: string; needsVetting: boolean }[]; vettingRubric: string[] };
    expect(list.sources[0]).toMatchObject({ needsVetting: true, vettingQuestion: expect.stringContaining("Munkres, Topology") });
    expect(list.vettingRubric).toHaveLength(4);
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await post(`/api/library/${s.id}/assess`, { response: "" })).status).toBe(400);
    const done = (await (await post(`/api/library/${s.id}/assess`, { response: "He is a professor; proofs throughout; no category theory." })).json()) as { sources: { assessment: { score: number } }[] };
    expect(done.sources[0]!.assessment.score).toBe(0.75);
    expect(listSources(store, t.goal.id)[0]!.needsVetting).toBe(false);
  });
});
