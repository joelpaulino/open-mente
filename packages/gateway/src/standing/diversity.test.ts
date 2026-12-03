import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { diversity } from "./diversity.ts";

let home: string;
let store: Store;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-diversity-"));
  store = new Store(statePath(home));
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

function setup() {
  const g = store.createGoal({ kind: "competence", statement: "Maths", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
  const now = new Date().toISOString();
  store.db.run("INSERT INTO subfields (id, field, name, ladder, created_at) VALUES ('topo', 'Mathematics', 'Topology', 'academic', ?), ('la', 'Mathematics', 'Linear algebra', 'academic', ?)", now, now);
  const mk = (title: string, sub: string) => {
    const id = store.addConcept(g.id, { title, pack: "math", masteryCriteria: "Can do it" });
    store.db.run("UPDATE concepts SET subfield_id = ? WHERE id = ?", sub, id);
    return id;
  };
  return { goal: g, t1: mk("Open sets", "topo"), t2: mk("Compactness", "topo"), l1: mk("Bases", "la") };
}

/** A finished session on a concept: a tutor-written lesson, or a reading of the given kind. */
function session(goalId: string, conceptId: string | null, opts: { reading?: string; lesson?: boolean; status?: string } = {}) {
  const id = store.createSession(goalId, "h", { focus: conceptId ? { conceptId, title: "x" } : null });
  const assets = { lesson: opts.lesson === false ? null : { title: "L" }, itemIds: [], reading: opts.reading ? { id: 1, kind: opts.reading, title: "S" } : null };
  store.db.run("UPDATE sessions SET status = ?, assets = ? WHERE id = ?", opts.status ?? "done", JSON.stringify(assets), id);
}
const link = (a: string, b: string, score: number) =>
  store.db.run("INSERT INTO connections (concept_a, concept_b, status, question, rubric, created_at, response, score) VALUES (?, ?, 'answered', 'q', '[]', ?, 'r', ?)", a, b, new Date().toISOString(), score);

describe("network diversity (N3)", () => {
  it("counts what each subfield was studied from, and flags one kind only", () => {
    const t = setup();
    expect(diversity(store).size).toBe(0);
    session(t.goal.id, t.t1);
    session(t.goal.id, t.t2);
    expect(diversity(store).get("topo")).toEqual({ kinds: [{ kind: "lesson", label: "tutor-written explanations", count: 2 }], single: true });
    expect(diversity(store).has("la")).toBe(false); // nothing studied there yet: nothing to flag

    session(t.goal.id, t.t1, { reading: "text" });
    session(t.goal.id, t.t2, { reading: "video" });
    const topo = diversity(store).get("topo")!;
    expect(topo.single).toBe(false);
    expect(topo.kinds.map((k) => [k.kind, k.count])).toEqual([["lesson", 2], ["text", 1], ["video", 1]]);
  });

  it("counts a session from before the library existed as a tutor-written lesson", () => {
    const t = setup();
    const id = store.createSession(t.goal.id, "h", { focus: { conceptId: t.t1, title: "x" } });
    store.db.run("UPDATE sessions SET status = 'done', assets = ? WHERE id = ?", JSON.stringify({ lesson: { title: "L" }, itemIds: [] }), id); // no `reading` key
    expect(diversity(store).get("topo")!.kinds).toEqual([{ kind: "lesson", label: "tutor-written explanations", count: 1 }]);
  });

  it("ignores sessions that aren't finished or taught nothing new", () => {
    const t = setup();
    session(t.goal.id, t.t1, { status: "active" });
    session(t.goal.id, t.t1, { status: "discarded" });
    session(t.goal.id, null); // review-only
    session(t.goal.id, t.t1, { lesson: false });
    store.db.run("UPDATE sessions SET assets = 'not json' WHERE id = ?", store.createSession(t.goal.id, "h", { focus: { conceptId: t.t1 } }));
    expect(diversity(store).size).toBe(0);
  });

  it("counts a proven link to another subfield for both ends, and nothing else", () => {
    const t = setup();
    link(t.t1, t.l1, 0.85); // proven, across subfields
    link(t.t1, t.t2, 0.95); // within one subfield: doesn't widen it
    link(t.t2, t.l1, 0.5); // not proven
    link(t.l1, t.t1, 0.9); // the same pair proven again: still one link
    const d = diversity(store);
    expect(d.get("topo")).toEqual({ kinds: [{ kind: "link", label: "links to other subfields", count: 1 }], single: true });
    expect(d.get("la")!.kinds).toEqual([{ kind: "link", label: "links to other subfields", count: 1 }]);
  });
});
