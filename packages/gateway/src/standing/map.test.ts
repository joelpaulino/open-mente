import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addSource, SourceInputSchema } from "../library/library.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { learningMap } from "./map.ts";

let home: string;
let store: Store;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-map-"));
  store = new Store(statePath(home));
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

function setup() {
  const now = new Date().toISOString();
  const g = store.createGoal({ kind: "competence", statement: "Topology", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
  store.db.run("INSERT INTO subfields (id, field, name, ladder, created_at) VALUES ('topo', 'Mathematics', 'Topology', 'academic', ?)", now);
  store.db.run("INSERT INTO rungs (subfield_id, rung, capability) VALUES ('topo', 0, 'Can do it')");
  const entry = (text: string, position: number) => Number(store.db.run("INSERT INTO syllabus_entries (subfield_id, rung, position, text) VALUES ('topo', 0, ?, ?)", position, text).lastInsertRowid);
  const e1 = entry("Open and closed sets", 0);
  const e2 = entry("Compactness", 1);
  entry("Connectedness", 2); // no concept covers it
  const mk = (title: string, sorted = true) => {
    const id = store.addConcept(g.id, { title, pack: "math", masteryCriteria: "Can do it" });
    if (sorted) store.db.run("UPDATE concepts SET subfield_id = 'topo' WHERE id = ?", id);
    return id;
  };
  const a = mk("Open sets");
  const b = mk("Compact spaces");
  const c = mk("Unsorted yet", false);
  store.db.run("INSERT INTO syllabus_matches (entry_id, concept_id, coverage) VALUES (?, ?, 'full'), (?, ?, 'part')", e1, a, e2, b);
  for (let k = 0; k < 3; k++) store.recordEvidence(a, { kind: "practice", score: 1, grader: "deterministic" });
  return { goal: g, a, b, c, e1, e2 };
}

describe("the map (N5)", () => {
  it("draws sources, concepts, covered entries and proven links, and counts what isn't covered", () => {
    const t = setup();
    const kept = addSource(store, t.goal.id, SourceInputSchema.parse({ kind: "text", title: "Munkres", concepts: [{ conceptId: t.a }, { conceptId: t.b }] }));
    addSource(store, t.goal.id, SourceInputSchema.parse({ kind: "video", title: "Only suggested", concepts: [{ conceptId: t.a }] }), "suggested");
    const link = (x: string, y: string, score: number) =>
      store.db.run("INSERT INTO connections (concept_a, concept_b, status, question, rubric, created_at, response, score) VALUES (?, ?, 'answered', 'q', '[]', ?, 'r', ?)", x, y, new Date().toISOString(), score);
    link(t.b, t.a, 0.82);
    link(t.a, t.b, 0.9); // the same pair again: one link, its best score
    link(t.a, t.c, 0.4); // not proven

    const m = learningMap(store);
    expect(m.sources).toEqual([{ id: kept.id, title: "Munkres", kind: "text", goalSlug: t.goal.slug, goalStatement: "Topology" }]);
    expect(m.sourceConcept).toEqual([[kept.id, t.a], [kept.id, t.b]]);
    expect(m.concepts.map((c) => [c.title, c.mastered])).toEqual([["Open sets", true], ["Compact spaces", false], ["Unsorted yet", false]]);
    expect(m.entries.map((e) => [e.text, e.mastered, e.rungName])).toEqual([["Open and closed sets", true, "High-school student"], ["Compactness", false, "High-school student"]]);
    expect(m.subfields).toEqual([{ id: "topo", name: "Topology", field: "Mathematics", uncovered: 1 }]);
    expect(m.conceptEntry).toEqual([[t.a, t.e1, "full"], [t.b, t.e2, "part"]]);
    expect(m.links).toEqual([[...[t.a, t.b].sort(), 0.9]]);
  });

  it("marks a concept mastered from its evidence even when it's matched to no syllabus entry", () => {
    const t = setup();
    for (let k = 0; k < 3; k++) store.recordEvidence(t.c, { kind: "practice", score: 1, grader: "deterministic" }); // "Unsorted yet"
    expect(learningMap(store).concepts.find((c) => c.id === t.c)!.mastered).toBe(true);
    // …and by evidence only: being placed out isn't proof.
    store.db.run("UPDATE concepts SET placed_at = ? WHERE id = ?", new Date().toISOString(), t.b);
    expect(learningMap(store).concepts.find((c) => c.id === t.b)!.mastered).toBe(false);
  });

  it("is empty for a new learner", () => {
    expect(learningMap(store)).toEqual({ sources: [], concepts: [], entries: [], subfields: [], sourceConcept: [], conceptEntry: [], links: [] });
  });
});

describe("/api/map", () => {
  let server: Server;
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  it("serves the graph, read-only", async () => {
    setup();
    server = createGateway({ home, store, streamer: { streamSimple: () => (async function* () {})() } });
    const base = `http://127.0.0.1:${await listen(server, 0)}`;
    const m = (await (await fetch(`${base}/api/map`)).json()) as { concepts: unknown[]; entries: unknown[] };
    expect(m.concepts).toHaveLength(3);
    expect(m.entries).toHaveLength(2);
    expect((await fetch(`${base}/api/map`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(405);
  });
});
