import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { Fields } from "./fields.ts";
import { LADDERS, ladderFor } from "./ladders.ts";
import { entriesToMeet, entryMastered, provisionalRung, standingView } from "./view.ts";
import { fieldText, renderStanding } from "./text.ts";
import { writeStandingFile } from "../workspace/write.ts";

let home: string;
let store: Store;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-standing-"));
  store = new Store(statePath(home));
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

const config = ConfigSchema.parse({ models: { primary: "ollama/test" } });
const resolve = async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" });

/** A model that answers each job by the system prompt it was given; records the prompts. */
function fakeModel(answer: (system: string, user: string) => unknown) {
  const calls: { system: string; user: string }[] = [];
  const streamer: Streamer = {
    streamSimple: (_m, c) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        const user = String(c.messages[0]!.content);
        calls.push({ system: c.systemPrompt ?? "", user });
        yield { type: "text_delta", delta: "```json\n" + JSON.stringify(answer(c.systemPrompt ?? "", user)) + "\n```" };
        yield { type: "done", reason: "stop" };
      })(),
  };
  return { streamer, calls };
}

function goalWith(statement: string, titles: string[], kind: "knowledge" | "skill" = "knowledge") {
  const g = store.createGoal({ kind: "competence", statement, weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
  const ids = titles.map((t) => store.addConcept(g.id, { title: t, pack: "math", kind, masteryCriteria: `Can use ${t}` }));
  return { goal: g, ids };
}

const academicRungs = (topic: string) => ({
  rungs: LADDERS.academic.rungs.map((r, i) => ({ rung: i + 1, capability: `At ${r.name} level in ${topic}, could do things`, entries: [`${topic} entry ${i + 1}a`, `${topic} entry ${i + 1}b${i === 0 ? " with a description far longer than a syllabus line should be".repeat(4) : ""}`] })),
});

function mathModel() {
  return fakeModel((system, user) => {
    if (system.includes("sort a learner's study concepts")) {
      const n = (user.match(/^\d+\. /gm) ?? []).length;
      return { concepts: Array.from({ length: n }, (_, i) => ({ i: i + 1, field: "mathematics", subfield: "Topology" })) };
    }
    if (system.includes("rung syllabi")) return academicRungs("Topology");
    // Map: concept 1 → entry 1, concept 2 → entries 3 and 99 (out of range, ignored).
    return { matches: [{ concept: 1, full: [1] }, { concept: 2, part: [3, 99] }] };
  });
}

describe("ladders", () => {
  it("picks the recognised scale for the field", () => {
    expect(ladderFor("Languages", ["knowledge"])).toBe("cefr");
    expect(ladderFor("Music", ["skill"])).toBe("music");
    expect(ladderFor("Programming", ["knowledge"])).toBe("engineering");
    expect(ladderFor("General", ["skill", "skill"])).toBe("practical");
    expect(ladderFor("Mathematics", ["skill", "knowledge"])).toBe("academic");
    expect(ladderFor("Mathematics", ["skill", "skill"])).toBe("academic"); // skill-tagged maths stays academic
    expect(ladderFor("Art", ["skill"], true)).toBe("practical"); // a skill goal
    expect(LADDERS.academic.rungs.at(-1)!.name).toBe("Researcher");
    expect(LADDERS.music.rungs).toHaveLength(9);
  });
});

describe("entry mastery", () => {
  const c = (coverage: "full" | "part", mastered: boolean) => ({ id: "x", title: "x", goalSlug: "g", coverage, mastered });
  it("counts an entry through a full match, or through 2+ parts all mastered", () => {
    expect(entryMastered([c("full", true)])).toBe(true);
    expect(entryMastered([c("full", false), c("part", true)])).toBe(false);
    expect(entryMastered([c("part", true)])).toBe(false); // one part isn't the whole entry
    expect(entryMastered([c("part", true), c("part", true)])).toBe(true);
    expect(entryMastered([c("part", true), c("part", false)])).toBe(false);
    expect(entryMastered([])).toBe(false);
  });
});

describe("fields and syllabi (K1)", () => {
  it("sorts concepts, writes the subfield's syllabus once, and maps concepts to entries", async () => {
    const { ids } = goalWith("Learn point-set topology", ["Open sets", "Compactness"]);
    const { streamer, calls } = mathModel();
    const fields = new Fields({ store, streamer, config: async () => config, resolve });
    expect(fields.pending()).toEqual({ untagged: 2, noSyllabus: 0, unmapped: 0 });

    await fields.prepare();
    expect(fields.state.error).toBeNull();
    expect(fields.pending()).toEqual({ untagged: 0, noSyllabus: 0, unmapped: 0 });
    expect(calls).toHaveLength(3);

    const view = standingView(store);
    expect(view).toHaveLength(1);
    expect(view[0]!.field).toBe("Mathematics"); // the model's spelling is normalised to the fixed list
    const topo = view[0]!.subfields[0]!;
    expect(topo).toMatchObject({ name: "Topology", ladder: { id: "academic" }, conceptCount: 2 });
    expect(topo.rungs).toHaveLength(6);
    expect(topo.rungs![0]!.entries[0]!.concepts.map((c) => c.id)).toEqual([ids[0]]);
    expect(topo.rungs![0]!.entries[0]!.concepts[0]!.coverage).toBe("full");
    // An over-long entry is shortened at a word, not a reason to drop the syllabus.
    const long = topo.rungs![0]!.entries[1]!.text;
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long).toMatch(/entry 1b with a .*\S…$/);
    expect(topo.rungs![1]!.entries[0]!.concepts.map((c) => [c.id, c.coverage])).toEqual([[ids[1], "part"]]);
    expect(topo.rungs![5]!.name).toBe("Researcher");

    // A second goal in the same subfield reuses it: no new syllabus, only sorting and mapping.
    goalWith("Algebraic topology", ["Fundamental group"]);
    await fields.prepare();
    expect(calls).toHaveLength(5);
    expect(calls[3]!.user).toContain("Mathematics → Topology"); // the existing subfield is offered for reuse
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM subfields")!.n).toBe(1);
    expect(standingView(store)[0]!.subfields[0]!.conceptCount).toBe(3);
  });

  it("asks again when the syllabus has the wrong number of rungs", async () => {
    goalWith("Learn topology", ["Open sets"]);
    let syllabusCalls = 0;
    const { streamer } = fakeModel((system, user) => {
      if (system.includes("sort a learner's study concepts")) return { concepts: [{ i: 1, field: "Mathematics", subfield: "Topology" }] };
      if (system.includes("rung syllabi")) {
        syllabusCalls++;
        return syllabusCalls === 1 ? { rungs: academicRungs("T").rungs.slice(0, 3) } : academicRungs("T");
      }
      expect(user).toContain("[Researcher]");
      return { matches: [{ concept: 1 }] };
    });
    const fields = new Fields({ store, streamer, config: async () => config, resolve });
    await fields.prepare();
    expect(fields.state.error).toBeNull();
    expect(syllabusCalls).toBe(2);
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM rungs")!.n).toBe(6);
  });

  it("gives skill-only subfields the practical ladder and unknown fields General", async () => {
    goalWith("Speak in public", ["Openings", "Pauses"], "skill");
    const { streamer } = fakeModel((system) => {
      if (system.includes("sort a learner's study concepts")) return { concepts: [{ i: 1, field: "Rhetoric", subfield: "Public speaking" }] }; // concept 2 skipped
      if (system.includes("rung syllabi")) return { rungs: LADDERS.practical.rungs.map((_, i) => ({ rung: i + 1, capability: "Can do it at this level", entries: ["x"] })) };
      return { matches: [] };
    });
    const fields = new Fields({ store, streamer, config: async () => config, resolve });
    await fields.prepare();
    const view = standingView(store);
    expect(view[0]!.field).toBe("General");
    expect(view[0]!.subfields[0]).toMatchObject({ name: "Public speaking", ladder: { id: "practical" }, conceptCount: 2 });
  });

  it("records a failure and keeps what was done", async () => {
    goalWith("Learn topology", ["Open sets"]);
    const { streamer } = fakeModel((system) => {
      if (system.includes("sort a learner's study concepts")) return { concepts: [{ i: 1, field: "Mathematics", subfield: "Topology" }] };
      return { nonsense: true };
    });
    const fields = new Fields({ store, streamer, config: async () => config, resolve });
    await fields.prepare();
    expect(fields.state.error).toMatch(/couldn't be used/);
    expect(fields.pending()).toEqual({ untagged: 0, noSyllabus: 1, unmapped: 1 });
    expect(standingView(store)[0]!.subfields[0]!.rungs).toBeNull();
  });
});

describe("runs that overlap the roadmap changing (review of #31)", () => {
  it("goes round again for a goal approved during a run", async () => {
    goalWith("Learn topology", ["Open sets"]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    const inner = mathModel();
    const streamer: Streamer = {
      streamSimple: (m, c, o) =>
        (async function* () {
          if (first) {
            first = false;
            await gate; // the first sorting call waits until the second goal is approved
          }
          yield* inner.streamer.streamSimple(m, c, o);
        })(),
    };
    const fields = new Fields({ store, streamer, config: async () => config, resolve });
    const run = fields.prepare();
    await new Promise((r) => setTimeout(r, 10));
    goalWith("Algebraic topology", ["Fundamental group"]);
    const joined = fields.prepare();
    release();
    await Promise.all([run, joined]);
    expect(fields.state.error).toBeNull();
    expect(fields.pending()).toEqual({ untagged: 0, noSyllabus: 0, unmapped: 0 });
  });

  it("sorts a roadmap rebuilt while its first version was being sorted", async () => {
    const { goal } = goalWith("Learn topology", ["Open sets", "Compactness"]);
    const { streamer } = mathModel();
    const fields = new Fields({ store, streamer, config: async () => config, resolve });
    const run = fields.prepare();
    // Reopen + approve again: the concepts are replaced while the first sorting call is out.
    store.db.run("DELETE FROM concepts WHERE goal_id = ?", goal.id);
    for (const t of ["Open sets", "Compactness"]) store.addConcept(goal.id, { title: t, pack: "math", masteryCriteria: `Can use ${t}` });
    const again = fields.prepare();
    await Promise.all([run, again]);
    expect(fields.state.error).toBeNull();
    expect(fields.pending()).toEqual({ untagged: 0, noSyllabus: 0, unmapped: 0 });
  });

  it("skips concepts deleted while the model was matching them", async () => {
    const { goal } = goalWith("Learn topology", ["Open sets", "Compactness"]);
    const inner = mathModel();
    const streamer: Streamer = {
      streamSimple: (m, c, o) =>
        (async function* () {
          // The roadmap is rebuilt while the matching call is out.
          if ((c.systemPrompt ?? "").includes("match a learner's study concepts")) store.db.run("DELETE FROM concepts WHERE goal_id = ?", goal.id);
          yield* inner.streamer.streamSimple(m, c, o);
        })(),
    };
    const fields = new Fields({ store, streamer, config: async () => config, resolve });
    await fields.prepare();
    expect(fields.state.error).toBeNull();
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM syllabus_matches")!.n).toBe(0);
    expect(fields.pending()).toEqual({ untagged: 0, noSyllabus: 0, unmapped: 0 });
  });
});

describe("/api/standing", () => {
  let server: Server;
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  it("shows the view and starts preparing on request", async () => {
    await saveConfig(config, home);
    goalWith("Learn topology", ["Open sets", "Compactness"]);
    const { streamer } = mathModel();
    const fields = new Fields({ store, streamer, config: async () => config, resolve });
    server = createGateway({ home, store, streamer, fields });
    const base = `http://127.0.0.1:${await listen(server, 0)}`;
    const before = await (await fetch(`${base}/api/standing`)).json();
    expect(before).toMatchObject({ fields: [], pending: { untagged: 2 } });
    const started = await fetch(`${base}/api/standing/prepare`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(started.status).toBe(202);
    await fields.prepare(); // joins the run already in progress
    const after = await (await fetch(`${base}/api/standing`)).json();
    expect(after.pending).toEqual({ untagged: 0, noSyllabus: 0, unmapped: 0 });
    expect(after.fields[0].subfields[0].rungs).toHaveLength(6);
  });
});

describe("standing (K2)", () => {
  /** A Topology subfield with 2 entries per rung; concept i fully covers entry i (rung = floor(i/2)). */
  async function topology(n: number) {
    const titles = Array.from({ length: n }, (_, i) => `Concept ${i + 1}`);
    const { goal, ids } = goalWith("Learn topology", titles);
    const { streamer } = fakeModel((system) => {
      if (system.includes("sort a learner's study concepts")) return { concepts: titles.map((_, i) => ({ i: i + 1, field: "Mathematics", subfield: "Topology" })) };
      if (system.includes("rung syllabi")) return academicRungs("Topology");
      return { matches: titles.map((_, i) => ({ concept: i + 1, full: [i + 1] })) };
    });
    await new Fields({ store, streamer, config: async () => config, resolve }).prepare();
    return { goal, ids };
  }
  const master = (id: string) => {
    for (let k = 0; k < 3; k++) store.recordEvidence(id, { kind: "practice", score: 1, grader: "deterministic" });
  };

  it("counts the entries still needed at 80% per rung, not every unmastered one", () => {
    expect(entriesToMeet({ entries: Array(10), masteredCount: 0 })).toBe(8);
    expect(entriesToMeet({ entries: Array(10), masteredCount: 9 })).toBe(0);
    expect(entriesToMeet({ entries: Array(5), masteredCount: 3 })).toBe(1);
    expect(entriesToMeet({ entries: Array(6), masteredCount: 0 })).toBe(5);
  });

  it("computes the provisional rung from the syllabus: every rung up to it met", () => {
    expect(provisionalRung([{ met: true }, { met: true }, { met: false }, { met: true }])).toBe(1);
    expect(provisionalRung([{ met: false }, { met: true }])).toBe(-1);
    expect(provisionalRung([])).toBe(-1);
  });

  it("holds the highest rung reached and shows it as rusty once mastery decays", async () => {
    const { ids } = await topology(4);
    let topo = standingView(store)[0]!.subfields[0]!;
    expect(topo.standing).toMatchObject({ provisional: -1, held: -1, rusty: false, next: { name: "High-school student", entriesLeft: 2 } });

    ids.slice(0, 4).forEach(master);
    topo = standingView(store)[0]!.subfields[0]!;
    expect(topo.rungs!.slice(0, 3).map((r) => r.met)).toEqual([true, true, false]);
    expect(topo.standing).toMatchObject({ provisional: 1, held: 1, rusty: false, next: { name: "Undergraduate", entriesLeft: 2 } });

    // 90 days without practice: confidence fades below the mastered line; the rung is kept, rusty.
    const later = new Date(Date.now() + 90 * 86_400_000);
    topo = standingView(store, later)[0]!.subfields[0]!;
    expect(topo.standing).toMatchObject({ provisional: -1, held: 1, rusty: true });
    const t = fieldText(standingView(store, later)[0]!)!;
    expect(t.rusty).toMatch(/^Rusty: Topology/);
  });

  it("writes the text from facts only", async () => {
    const { ids } = await topology(2);
    ids.forEach(master);
    const t = fieldText(standingView(store)[0]!)!;
    expect(t.headline).toBe("Mathematician — high-school student level (Topology).");
    expect(t.summary).toBe("High-school student level in Topology (provisional).");
    expect(t.details[0]).toMatch(/^At High-school student in Topology: At High-school student level in Topology, could do things To reach Talented high-school student: 2 syllabus entries to master\.$/);
    const md = renderStanding(standingView(store));
    expect(md).toContain("## Mathematician — high-school student level (Topology).");
    expect(md).toContain("| High-school student | 2 of 2 | ✓ |");
  });

  it("puts the headline at the highest rung held in at least two subfields", () => {
    const sub = (name: string, held: number) =>
      ({
        id: name,
        name,
        field: "Mathematics",
        ladder: { id: "academic", name: "Academic" },
        conceptCount: 1,
        rungs: LADDERS.academic.rungs.map((r, i) => ({ rung: i, name: r.name, capability: "c", entries: [], masteredCount: 0, met: false })),
        standing: { provisional: held, held, examined: null, rusty: false, next: null },
      }) as never;
    const t = fieldText({ field: "Mathematics", subfields: [sub("Linear algebra", 3), sub("Calculus", 2), sub("Topology", 0)] })!;
    expect(t.headline).toBe("Mathematician — undergraduate level (Linear algebra, Calculus).");
    expect(t.summary).toBe(
      "Undergraduate major level in Linear algebra (provisional), undergraduate level in Calculus (provisional) and high-school student level in Topology (provisional).",
    );
    expect(fieldText({ field: "Mathematics", subfields: [sub("Topology", -1)] })!.headline).toBe("Mathematician — starting out: no rung reached yet.");
    // Only one subfield has a rung: the headline names it instead of saying "starting out".
    expect(fieldText({ field: "Mathematics", subfields: [sub("Calculus", 1), sub("Topology", -1)] })!.headline).toBe(
      "Mathematician — talented high-school student level (Calculus).",
    );
  });

  it("writes STANDING.md", async () => {
    const { ids } = await topology(2);
    ids.forEach(master);
    await writeStandingFile(store, home);
    expect(await readFile(join(home, "workspace", "STANDING.md"), "utf8")).toContain("Mathematician — high-school student level");
  });
});
