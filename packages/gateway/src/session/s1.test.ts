import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { interleaveCandidate } from "./prepare.ts";

let home: string;
let store: Store;
let clock = new Date("2026-12-01T12:00:00Z");
const tick = (min = 1) => (clock = new Date(clock.getTime() + min * 60_000));

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-s1-"));
  store = new Store(statePath(home), () => clock);
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

const goal = () => store.createGoal({ kind: "competence", statement: "Calculus", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });

describe("misconceptions resolve when later work shows they're gone", () => {
  it("needs three good results, all after it was noted", () => {
    const g = goal();
    const c = store.addConcept(g.id, { title: "Chain rule", pack: "math", masteryCriteria: "Differentiate compositions" });
    store.recordEvidence(c, { kind: "problem", score: 1, grader: "deterministic" }); // before: doesn't count
    tick();
    store.addMisconception(c, "forgets the inner derivative");
    for (const score of [1, 0.9]) {
      tick();
      store.recordEvidence(c, { kind: "problem", score, grader: "deterministic" });
    }
    expect(store.concepts(g.id)[0]!.openMisconceptions).toEqual(["forgets the inner derivative"]);
    tick();
    store.recordEvidence(c, { kind: "review", score: 1, grader: "self" }); // self-rated: ignored
    expect(store.concepts(g.id)[0]!.openMisconceptions).toHaveLength(1);
    tick();
    store.recordEvidence(c, { kind: "explain", score: 0.85, grader: "llm" });
    expect(store.concepts(g.id)[0]!.openMisconceptions).toEqual([]);
    expect(store.journal(g.id).at(-1)?.text).toMatch(/No longer an issue: forgets the inner derivative/);
  });

  it("a weak result in the last three keeps it open", () => {
    const g = goal();
    const c = store.addConcept(g.id, { title: "Chain rule", pack: "math", masteryCriteria: "x" });
    store.addMisconception(c, "mixes up sin and cos");
    for (const score of [1, 0.5, 1]) {
      tick();
      store.recordEvidence(c, { kind: "problem", score, grader: "deterministic" });
    }
    expect(store.concepts(g.id)[0]!.openMisconceptions).toHaveLength(1);
  });
});

describe("interleaving", () => {
  it("picks the studied concept practiced longest ago, never the focus or an unstudied one", () => {
    const g = goal();
    const [a, b, c, d] = ["A", "B", "C", "D"].map((t) => store.addConcept(g.id, { title: t, pack: "math", masteryCriteria: t }));
    store.recordEvidence(a!, { kind: "problem", score: 1, grader: "deterministic" });
    tick(60);
    store.recordEvidence(b!, { kind: "problem", score: 1, grader: "deterministic" });
    tick(60);
    store.recordEvidence(c!, { kind: "problem", score: 1, grader: "deterministic" });
    const concepts = store.concepts(g.id);
    expect(interleaveCandidate(store, concepts, c!)?.id).toBe(a);
    expect(interleaveCandidate(store, concepts, a!)?.id).toBe(b);
    expect(concepts.find((x) => x.id === d)?.mastery.evidenceCount).toBe(0);
    const general = store.addConcept(g.id, { title: "Essay", pack: "general", masteryCriteria: "x" });
    expect(interleaveCandidate(store, store.concepts(g.id).filter((x) => x.id === general || x.id === c), c!)).toBeNull();
  });
});
