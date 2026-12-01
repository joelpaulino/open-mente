import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { plannerUserPrompt } from "../planner/prompt.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { Fields } from "./fields.ts";
import { LADDERS } from "./ladders.ts";
import { createNextRungGoal, gap, plannerKnown } from "./next.ts";
import { standingView } from "./view.ts";

let home: string;
let store: Store;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-next-"));
  store = new Store(statePath(home));
  store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 90 }, { weekday: 3, start: "18:00", minutes: 90 }] });
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

const config = ConfigSchema.parse({ models: { primary: "ollama/test" } });
const resolve = async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" });

/** Everything goes to Mathematics → Topology; a concept titled "… #n" fully covers entry n ("… ~n": part of it). */
function model(): Streamer {
  return {
    streamSimple: (_m, c) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        const system = c.systemPrompt ?? "";
        const user = String(c.messages[0]!.content);
        const lines = (user.split("Concepts:")[1] ?? "").split("\n").filter((l) => /^\d+\. /.test(l));
        let answer: unknown;
        if (system.includes("sort a learner's study concepts")) answer = { concepts: lines.map((_, i) => ({ i: i + 1, field: "Mathematics", subfield: "Topology" })) };
        else if (system.includes("rung syllabi")) answer = { rungs: LADDERS.academic.rungs.map((r, i) => ({ rung: i + 1, capability: `Can do topology at ${r.name} level`, entries: [`Entry ${2 * i + 1}`, `Entry ${2 * i + 2}`] })) };
        else answer = { matches: lines.map((l, i) => ({ concept: i + 1, full: [...l.matchAll(/#(\d+)/g)].map((m) => Number(m[1])), part: [...l.matchAll(/~(\d+)/g)].map((m) => Number(m[1])) })) };
        yield { type: "text_delta", delta: "```json\n" + JSON.stringify(answer) + "\n```" };
        yield { type: "done", reason: "stop" };
      })(),
  };
}

function goalWith(statement: string, titles: string[]) {
  const g = store.createGoal({ kind: "competence", statement, weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
  const ids = titles.map((t) => store.addConcept(g.id, { title: t, pack: "math", masteryCriteria: "Can do it" }));
  return { goal: g, ids };
}
const master = (id: string) => {
  for (let k = 0; k < 3; k++) store.recordEvidence(id, { kind: "practice", score: 1, grader: "deterministic" });
};
const fields = () => new Fields({ store, streamer: model(), config: async () => config, resolve });
const topo = () => standingView(store)[0]!.subfields[0]!;

describe("next rung (K5)", () => {
  it("lists what separates you from the next rung, counting what 80% needs", async () => {
    const { ids } = goalWith("Topology 1", ["A #1", "B #2", "C #3"]);
    await fields().prepare();
    ids.slice(0, 2).forEach(master); // rung 1 held
    const g = gap(topo())!;
    expect(g).toMatchObject({ rung: 1, rungName: "Talented high-school student", needed: 2 });
    expect(g.entries).toEqual([
      { text: "Entry 3", rungName: "Talented high-school student", inGoals: true },
      { text: "Entry 4", rungName: "Talented high-school student", inGoals: false },
    ]);
  });

  it("makes a goal from the gap, with entries no goal covers first", async () => {
    const { ids } = goalWith("Topology 1", ["A #1", "B #2", "C #3"]);
    await fields().prepare();
    ids.slice(0, 2).forEach(master);
    const goal = createNextRungGoal(store, topo().id);
    expect(goal).toMatchObject({
      kind: "competence",
      statement: "Reach talented high-school student level in Topology",
      weeklyHours: 3, // from the study times in the profile
      selfEstimate: "comfortable",
      selfEstimateNote: "Standing: high-school student level in Topology.",
      targetLevel: "working",
      targetNote: "Talented high-school student. Syllabus still to cover: Entry 4; Entry 3",
    });
    // Asked again before its roadmap is built: the same goal, not a second one.
    expect(createNextRungGoal(store, topo().id).id).toBe(goal.id);
    expect(store.listGoals().filter((x) => x.statement === goal.statement)).toHaveLength(1);
    expect(() => createNextRungGoal(store, "nope")).toThrow(/not found/);
  });

  it("tells the planner what's already proven", async () => {
    expect(plannerKnown(store)).toBeNull();
    const { goal, ids } = goalWith("Topology 1", ["A #1", "B #2"]);
    await fields().prepare();
    expect(plannerKnown(store)).toBeNull(); // nothing proven yet
    ids.forEach(master);
    const known = plannerKnown(store)!;
    expect(known).toContain("Mathematics — High-school student level in Topology (provisional).");
    expect(known).toContain("  - Topology: Entry 1");
    expect(known).toMatch(/Don't plan concepts that only re-teach these/);
    // Rebuilding the goal that proved it: nothing to skip.
    expect(plannerKnown(store, goal)).toBeNull();
    const prompt = plannerUserPrompt({ goal, profile: store.getProfile(), sources: [], known });
    expect(prompt).toContain("already proven in the app");
    expect(plannerUserPrompt({ goal, profile: store.getProfile(), sources: [] })).not.toContain("already proven");
  });

  it("places a new roadmap's concepts past what other goals have proven", async () => {
    const first = goalWith("Topology 1", ["A #1", "B #2"]);
    await fields().prepare();
    first.ids.forEach(master);

    // A second goal: one concept fully proven elsewhere, one only partly, one new, one with its own work.
    const second = goalWith("Topology 2", ["A again #1", "B partly ~2", "New #3", "Started #2"]);
    store.recordEvidence(second.ids[3]!, { kind: "practice", score: 0.2, grader: "deterministic" });
    await fields().prepare();
    const concepts = store.concepts(second.goal.id);
    expect(concepts.map((c) => [c.title, c.placed])).toEqual([
      ["A again #1", true], // its whole entry is mastered through the first goal
      ["B partly ~2", false], // covers only part: not proof
      ["New #3", false], // nobody has proven entry 3
      ["Started #2", false], // has its own (poor) evidence: leave it to that
    ]);
    expect(concepts[0]!.status).toBe("mastered"); // for its goal: skipped

    // Placement isn't proof: it doesn't add to standing, a goal's own concepts never prove each other
    // (another concept of the first goal on entry 1 stays unplaced), and it can't chain to a third goal.
    const own = store.addConcept(first.goal.id, { title: "A deeper #1", pack: "math", masteryCriteria: "Can do it" });
    await fields().prepare();
    expect(store.concepts(first.goal.id).find((c) => c.id === own)!.placed).toBe(false);
    const before = topo().rungs![0]!.entries[0]!.concepts.filter((c) => c.mastered).map((c) => c.title);
    expect(before).toEqual(["A #1"]); // "A again #1" is placed, not proven
    // When the real proof fades, the placed concept doesn't hold the entry up.
    const later = new Date(Date.now() + 120 * 86_400_000);
    expect(standingView(store, later)[0]!.subfields[0]!.rungs![0]!.entries[0]!.mastered).toBe(false);
    expect(store.journal(second.goal.id).some((j) => /Starting past what you've proven: 1 concept here is already covered by your work in Topology \(A again #1\)/.test(j.text))).toBe(true);
    // The first goal's own concepts are never placed by themselves.
    expect(store.concepts(first.goal.id).every((c) => !c.placed)).toBe(true);
  });
});

describe("/api/standing/next-goal", () => {
  let server: Server;
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  it("creates the goal and reports the gap with the standing", async () => {
    await saveConfig(config, home);
    const { ids } = goalWith("Topology 1", ["A #1", "B #2"]);
    const f = fields();
    await f.prepare();
    ids.forEach(master);
    server = createGateway({ home, store, streamer: model(), fields: f });
    const base = `http://127.0.0.1:${await listen(server, 0)}`;
    const standing = (await (await fetch(`${base}/api/standing`)).json()) as { gaps: Record<string, { rungName: string; needed: number }> };
    expect(Object.values(standing.gaps)[0]).toMatchObject({ rungName: "Talented high-school student", needed: 2 });
    const post = (body: unknown) => fetch(`${base}/api/standing/next-goal`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const made = await post({ subfieldId: topo().id });
    expect(made.status).toBe(201);
    expect(((await made.json()) as { goal: { statement: string } }).goal.statement).toBe("Reach talented high-school student level in Topology");
    expect((await post({ subfieldId: "nope" })).status).toBe(404);
  });
});
