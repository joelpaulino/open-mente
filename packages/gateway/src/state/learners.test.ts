import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import { addNote, listNotebooks, searchNotes, updateNote } from "../notes/notes.ts";
import { createGateway, listen } from "../server.ts";
import { Reminders } from "../session/reminders.ts";
import { SessionScheduler } from "../session/scheduler.ts";
import type { SessionPreparer } from "../session/prepare.ts";
import { addFact, facts } from "../standing/transcript.ts";
import { standingView } from "../standing/view.ts";
import { UsageLedger } from "../usage/ledger.ts";
import { writeGoalWorkspace, writeStandingFile } from "../workspace/write.ts";
import { statePath } from "./db.ts";
import { MIGRATIONS } from "./migrations.ts";
import { Store, type GoalInput, type Profile } from "./store.ts";

// Tuesday 2026-12-01, 18:30 in New York.
const NOW = new Date("2026-12-01T23:30:00Z");
const ADA: Profile = { name: "Ada", language: "en", timezone: "America/New_York", slots: [{ weekday: 2, start: "19:00", minutes: 60 }] };
const MAYA: Profile = { name: "Maya", language: "es", timezone: "America/New_York", grade: "4", slots: [{ weekday: 6, start: "10:00", minutes: 30 }] };
const goal = (statement: string): GoalInput => ({ kind: "competence", statement, weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });

let home: string;
let store: Store;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-learners-"));
  store = new Store(statePath(home), () => NOW);
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

/** Two learners, each with a goal and a concept; Maya is the one being shown at the end. */
function two() {
  const ada = store.saveProfile(ADA) as Profile & { id: string };
  const algebra = store.createGoal(goal("Linear algebra"));
  const vectors = store.addConcept(algebra.id, { title: "Vectors", pack: "math", masteryCriteria: "Add and scale vectors" });
  const maya = store.addLearner(MAYA);
  const fractions = store.createGoal(goal("Fractions"));
  const halves = store.addConcept(fractions.id, { title: "Halves and quarters", pack: "math", masteryCriteria: "Name halves and quarters" });
  return { ada: store.getLearner(ada.id), maya, algebra, vectors, fractions, halves };
}

describe("learners (D99)", () => {
  it("the first profile saved is the first learner; another is added and shown; each keeps their own details and study times", () => {
    expect(store.getProfile()).toBeNull();
    expect(store.listGoals()).toEqual([]);
    const { ada, maya } = two();
    expect(store.listLearners().map((l) => [l.name, l.grade, l.current])).toEqual([["Ada", null, false], ["Maya", "4", true]]);
    expect(store.getProfile()).toMatchObject({ name: "Maya", language: "es", slots: MAYA.slots });
    // Saving the profile changes the learner being shown, and no one else. A grade not spoken of is kept.
    store.saveProfile({ name: "Maya R.", language: "es", timezone: "America/New_York", slots: [] });
    expect(store.getLearner(maya.id)).toMatchObject({ name: "Maya R.", grade: "4", slots: [] });
    expect(store.getLearner(ada.id)).toMatchObject({ name: "Ada", slots: ADA.slots });
    store.switchLearner(ada.id);
    expect(store.getProfile()).toMatchObject({ name: "Ada" });
    expect(() => store.switchLearner("nobody")).toThrow(/not found/i);
    expect(store.currentLearner()!.id).toBe(ada.id);
  });

  it("a goal belongs to one learner: the one shown when it was made, and the roadmaps made from it", () => {
    const { ada, maya, algebra, fractions, halves } = two();
    expect(store.listGoals().map((g) => g.statement)).toEqual(["Fractions"]);
    expect(store.goalsOf(ada.id).map((g) => g.statement)).toEqual(["Linear algebra"]);
    expect(store.allGoals()).toHaveLength(2);
    expect(store.learnerOf(algebra.slug).id).toBe(ada.id);
    // A topic's own roadmap is its goal's learner's, whoever is being shown.
    store.switchLearner(ada.id);
    const sub = store.createSubgoal(halves, null);
    expect(sub.learnerId).toBe(maya.id);
    expect(store.getGoal(fractions.id).learnerId).toBe(maya.id);
    // The schema refuses a goal without a learner.
    expect(() => store.db.run("UPDATE goals SET learner_id = NULL WHERE id = ?", algebra.id)).toThrow(/needs a learner/);
  });

  it("one learner's goals are never offered to, linked with, or counted for another", () => {
    const { ada, algebra, vectors, fractions, halves } = two();
    expect(store.sameAsCandidates(fractions.id)).toEqual([]);
    expect(store.coverCandidates(halves)).toEqual([]);
    expect(() => store.linkSameAs(halves, vectors)).toThrow(/not found/i);
    // The same two goals of one learner are offered to each other.
    store.switchLearner(ada.id);
    const more = store.createGoal(goal("Vector calculus"));
    expect(store.sameAsCandidates(more.id).map((c) => c.goal.statement)).toEqual(["Linear algebra"]);
    expect(algebra.learnerId).toBe(ada.id);
  });

  it("standing is each learner's own, on shared ladders", async () => {
    const { ada, maya, vectors, halves } = two();
    store.db.run("INSERT INTO subfields (id, field, name, ladder, created_at) VALUES ('la', 'Mathematics', 'Linear algebra', 'academic', ?)", NOW.toISOString());
    store.db.run("UPDATE concepts SET subfield_id = 'la' WHERE id IN (?, ?)", vectors, halves);
    const counts = (id?: string) => standingView(store, NOW, id).flatMap((f) => f.subfields).map((s) => [s.name, s.conceptCount]);
    expect(counts()).toEqual([["Linear algebra", 1]]); // Maya's one concept, not both
    expect(counts(ada.id)).toEqual([["Linear algebra", 1]]);
    store.db.run("INSERT INTO standing (learner_id, subfield_id, held_rung, reached_at) VALUES (?, 'la', 2, ?)", ada.id, NOW.toISOString());
    expect(store.db.all("SELECT learner_id FROM standing")).toEqual([{ learner_id: ada.id }]);
    // Each learner has a STANDING.md: the first where it always was, the others in a folder of their own.
    await writeStandingFile(store, home, NOW);
    expect((await readFile(join(home, "workspace", "STANDING.md"), "utf8")).length).toBeGreaterThan(0);
    expect((await readFile(join(home, "workspace", "learners", maya.id, "STANDING.md"), "utf8")).length).toBeGreaterThan(0);
  });

  it("what the tutors remember is kept per learner", () => {
    const { ada, algebra } = two();
    addFact(store, { field: null, kind: "note", text: "Likes worked examples.", sessionId: null, goalId: algebra.id }); // Ada's goal
    addFact(store, { field: null, kind: "note", text: "Reads in Spanish.", sessionId: null, goalId: null }); // nobody's goal: the learner shown (Maya)
    expect(facts(store).map((f) => f.text)).toEqual(["Reads in Spanish."]);
    expect(facts(store, undefined, ada.id).map((f) => f.text)).toEqual(["Likes worked examples."]);
  });

  it("notebooks are per learner: a general one each, and notes don't cross", () => {
    const { ada } = two();
    const mayas = listNotebooks(store);
    expect(mayas.map((b) => b.title)).toEqual(["General", "Fractions"]);
    const note = addNote(store, mayas[0]!.id, { title: "Pizza", doc: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Two halves make a whole." }] }] } });
    store.switchLearner(ada.id);
    const adas = listNotebooks(store);
    expect(adas.map((b) => b.title)).toEqual(["General", "Linear algebra"]);
    expect(adas[0]!.id).not.toBe(mayas[0]!.id);
    expect(searchNotes(store, "halves")).toEqual([]);
    expect(() => updateNote(store, note.id, { notebookId: adas[0]!.id })).toThrow(/doesn't exist/);
    expect(updateNote(store, note.id, { notebookId: mayas[1]!.id }).notebookId).toBe(mayas[1]!.id);
  });

  it("workspace files are written for the goal's learner, whoever is being shown", async () => {
    const { algebra } = two(); // Maya is shown
    await writeGoalWorkspace(store, home, algebra.id);
    const learner = await readFile(join(home, "workspace", "goals", algebra.slug, "LEARNER.md"), "utf8");
    expect(learner).toContain("Ada");
    expect(learner).not.toContain("Maya");
  });

  it("lessons are prepared and reminders sent by each learner's own study times", async () => {
    const { ada, maya, algebra, fractions } = two();
    const preparer = { isPreparing: () => false, isFresh: () => true } as unknown as SessionPreparer;
    // Tuesday 18:30: Ada studies at 19:00; Maya on Saturday.
    expect(new SessionScheduler(store, preparer, () => NOW).due()).toEqual([algebra.id]);
    const saturday = new Date("2026-12-05T14:45:00Z"); // 09:45 in New York
    expect(new SessionScheduler(store, preparer, () => saturday).due()).toEqual([fractions.id]);

    const config = ConfigSchema.parse({});
    const sent: string[] = [];
    const reminders = new Reminders({ store, config: async () => config, notify: (r) => sent.push(r.title), now: () => new Date("2026-12-01T23:50:00Z") });
    const due = await reminders.due();
    expect(due.map((r) => r.key)).toEqual([`${ada.id}:session:2026-12-02T00:00:00.000Z`]);
    expect(due[0]!.title).toMatch(/^Ada: Lesson at /);
    expect(due.some((r) => r.key.startsWith(maya.id))).toBe(false);
  });

  it("each model call is recorded for its goal's learner, or the learner being shown", async () => {
    const { ada, maya, algebra } = two();
    const ledger = new UsageLedger(store.db, { config: async () => ConfigSchema.parse({}), now: () => NOW });
    const call = { provider: "openai", model: "gpt-x", input: 10, output: 10, cacheRead: 0, cacheWrite: 0, durationMs: 5, status: "ok" as const, fallback: false, purpose: "tutor" as const };
    await ledger.record({ ...call, goalId: algebra.id });
    await ledger.record(call);
    expect(store.db.all("SELECT learner_id FROM model_calls ORDER BY id")).toEqual([{ learner_id: ada.id }, { learner_id: maya.id }]);
    const summary = ledger.summary("2026-12-01", "2026-12-02", "UTC");
    expect(summary.byLearner.map((g) => g.label).sort()).toEqual(["Ada", "Maya"]);
  });
});

describe("/api/learners", () => {
  let server: Server;
  let base: string;
  beforeEach(async () => {
    await saveConfig(ConfigSchema.parse({}), home);
    server = createGateway({ home, store, streamer: {} as never });
    base = `http://127.0.0.1:${await listen(server, 0)}`;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));
  const send = (method: string, path: string, body?: unknown) => fetch(base + path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  it("adds a learner once someone is set up, shows them, and switches back", async () => {
    expect((await send("POST", "/api/learners", MAYA)).status).toBe(409); // nobody yet: the first is set up through the profile
    await send("PUT", "/api/profile", ADA);
    expect((await send("POST", "/api/learners", { ...MAYA, name: " " })).status).toBe(400);
    expect((await send("POST", "/api/learners", { ...MAYA, grade: "13" })).status).toBe(400);
    const added = await (await send("POST", "/api/learners", MAYA)).json();
    expect(added.learners.map((l: { name: string; grade: string | null; current: boolean }) => [l.name, l.grade, l.current])).toEqual([["Ada", null, false], ["Maya", "4", true]]);
    expect((await (await send("GET", "/api/profile")).json()).profile).toMatchObject({ name: "Maya", grade: "4" });
    // Her goals are hers: the list is the shown learner's.
    await send("POST", "/api/goals", goal("Fractions"));
    const ada = added.learners[0].id;
    expect((await send("POST", `/api/learners/${ada}/show`, {})).status).toBe(200);
    expect((await (await send("GET", "/api/goals")).json()).goals).toEqual([]);
    expect((await send("POST", "/api/learners/nobody/show", {})).status).toBe(404);
    // The profile form can set or clear a grade.
    expect((await (await send("PUT", "/api/profile", { ...ADA, grade: "9" })).json()).profile.grade).toBe("9");
    expect((await (await send("PUT", "/api/profile", { ...ADA, grade: null })).json()).profile.grade).toBeNull();
  });
});

describe("a database with programming problems in mathematics", () => {
  it("retires them from practice, keeping any on a worksheet, in a class with programming, and every other problem", async () => {
    const path = join(home, "code.sqlite");
    const raw = new DatabaseSync(path);
    raw.exec("PRAGMA foreign_keys = ON;");
    for (const sql of MIGRATIONS.slice(0, 45)) raw.exec(sql);
    const body = JSON.stringify({ type: "code", prompt: "Write f.", starter: "", reference: "", tests: "", solution: "", hints: [], difficulty: 1 });
    raw.exec(`PRAGMA user_version = 45;
      INSERT INTO learners (id, name, language, timezone, created_at, updated_at) VALUES ('l1', 'Ada', 'en', 'UTC', '2026-11-30T00:00:00Z', '2026-11-30T00:00:00Z');
      INSERT INTO goals (id, learner_id, slug, kind, statement, weekly_hours, target_level, mode, language, created_at, updated_at)
        VALUES ('g1', 'l1', 'fractions', 'competence', 'Fractions', 3, 'working', 'relaxed', 'en', '2026-11-30T00:00:00Z', '2026-11-30T00:00:00Z');
      INSERT INTO concepts (id, goal_id, title, pack, mastery_criteria, position) VALUES ('c1', 'g1', 'Dividing', 'math', 'x', 0), ('c2', 'g1', 'Loops', 'programming', 'x', 1), ('c3', 'g1', 'Euclid in Python', 'math', 'x', 2);
      INSERT INTO items (id, concept_id, pack, type, body, difficulty, created_at) VALUES
        ('code', 'c1', 'math', 'code', '${body}', 1, '2026-11-30T00:00:00Z'),
        ('sheet', 'c1', 'math', 'code', '${body}', 1, '2026-11-30T00:00:01Z'),
        ('number', 'c1', 'math', 'numeric', '${body}', 1, '2026-11-30T00:00:02Z'),
        ('program', 'c2', 'programming', 'code', '${body}', 1, '2026-11-30T00:00:03Z'),
        ('asked', 'c3', 'math', 'code', '${body}', 1, '2026-11-30T00:00:04Z');
      INSERT INTO worksheets (id, goal_id, code, title, asked, created_at) VALUES ('w1', 'g1', 'ABC', 'Sheet', 1, '2026-11-30T00:00:00Z');
      INSERT INTO worksheet_items (worksheet_id, item_id, position) VALUES ('w1', 'sheet', 0);`);
    raw.close();
    const old = new Store(path, () => NOW);
    try {
      expect(old.items("c1").map((i) => i.id)).toEqual(["sheet", "number"]);
      expect(old.items("c2").map((i) => i.id)).toEqual(["program"]);
      // A math class that explicitly has programming in it keeps its own.
      expect(old.items("c3").map((i) => i.id)).toEqual(["asked"]);
      expect(old.db.get<{ n: number }>("SELECT count(*) AS n FROM items")!.n).toBe(5); // retired, not deleted
    } finally {
      old.close();
    }
  });
});

describe("a database from before learners", () => {
  it("becomes one learner who has everything: profile, study times, goals, standing, facts, notebooks, model calls", async () => {
    const path = join(home, "old.sqlite");
    const raw = new DatabaseSync(path);
    raw.exec("PRAGMA foreign_keys = ON;");
    for (const sql of MIGRATIONS.slice(0, 42)) raw.exec(sql);
    raw.exec(`PRAGMA user_version = 42;
      INSERT INTO profile (id, name, language, timezone, updated_at) VALUES (1, 'Ada', 'en', 'America/Chicago', '2026-11-30T00:00:00Z');
      INSERT INTO slots (weekday, start, minutes) VALUES (2, '19:00', 60);
      INSERT INTO goals (id, slug, kind, statement, weekly_hours, target_level, mode, language, created_at, updated_at)
        VALUES ('g1', 'linear-algebra', 'competence', 'Linear algebra', 3, 'working', 'relaxed', 'en', '2026-11-30T00:00:00Z', '2026-11-30T00:00:00Z');
      INSERT INTO concepts (id, goal_id, title, pack, mastery_criteria, position) VALUES ('c1', 'g1', 'Vectors', 'math', 'x', 0);
      INSERT INTO subfields (id, field, name, ladder, created_at) VALUES ('la', 'Mathematics', 'Linear algebra', 'academic', '2026-11-30T00:00:00Z');
      INSERT INTO standing (subfield_id, held_rung, reached_at, examined_rung, examined_at) VALUES ('la', 2, '2026-11-30T00:00:00Z', 1, '2026-11-29T00:00:00Z');
      INSERT INTO transcript_facts (field, kind, text, created_at) VALUES (NULL, 'note', 'Likes examples.', '2026-11-30T00:00:00Z');
      INSERT INTO notebooks (general, goal_id, title, created_at) VALUES (1, NULL, 'General', '2026-11-30T00:00:00Z'), (0, NULL, 'A deleted goal', '2026-11-30T00:00:00Z');
      INSERT INTO model_calls (ts, provider, model, input, output, cache_read, cache_write, duration_ms, status, fallback, background) VALUES ('2026-11-30T00:00:00Z', 'x', 'y', 1, 1, 0, 0, 1, 'ok', 0, 0);`);
    raw.close();
    const old = new Store(path, () => NOW);
    try {
      const [ada, ...others] = old.listLearners();
      expect(others).toEqual([]);
      expect(ada).toMatchObject({ name: "Ada", language: "en", timezone: "America/Chicago", grade: null, current: true, slots: [{ weekday: 2, start: "19:00", minutes: 60 }] });
      expect(old.listGoals().map((g) => [g.slug, g.learnerId])).toEqual([["linear-algebra", ada!.id]]);
      expect(old.concepts("g1").map((c) => c.title)).toEqual(["Vectors"]); // nothing under the goal was lost
      for (const table of ["standing", "transcript_facts", "notebooks", "model_calls", "slots"]) {
        expect(old.db.all(`SELECT DISTINCT learner_id FROM ${table}`), table).toEqual([{ learner_id: ada!.id }]);
      }
      expect(old.db.get("SELECT held_rung, examined_rung FROM standing")).toEqual({ held_rung: 2, examined_rung: 1 });
      expect(old.db.get("SELECT name FROM sqlite_master WHERE name = 'profile'")).toBeUndefined();
      // The kept notebook still shows, and a second general notebook is made only for a second learner.
      old.addLearner(MAYA);
      expect(listNotebooks(old).map((b) => b.title)).toEqual(["General"]);
      old.switchLearner(ada!.id);
      expect(old.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM notebooks WHERE general = 1")!.n).toBe(2);
    } finally {
      old.close();
    }
  });

  it("goals made with no profile still get a learner", () => {
    const path = join(home, "noprofile.sqlite");
    const raw = new DatabaseSync(path);
    raw.exec("PRAGMA foreign_keys = ON;");
    for (const sql of MIGRATIONS.slice(0, 42)) raw.exec(sql);
    raw.exec(`PRAGMA user_version = 42;
      INSERT INTO goals (id, slug, kind, statement, weekly_hours, target_level, mode, language, created_at, updated_at)
        VALUES ('g1', 'a', 'competence', 'A', 3, 'working', 'relaxed', 'pt', '2026-11-30T00:00:00Z', '2026-11-30T00:00:00Z'),
               ('g2', 'b', 'competence', 'B', 3, 'working', 'relaxed', 'en', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
      INSERT INTO notebooks (general, goal_id, title, created_at) VALUES (1, NULL, 'General', '2026-11-30T00:00:00Z');`);
    raw.close();
    const old = new Store(path, () => NOW);
    try {
      const learners = old.listLearners();
      expect(learners).toMatchObject([{ name: null, language: "pt", timezone: "UTC", current: true }]);
      expect(old.listGoals().map((g) => g.learnerId)).toEqual([learners[0]!.id, learners[0]!.id]);
      expect(old.db.all("SELECT DISTINCT learner_id FROM notebooks")).toEqual([{ learner_id: learners[0]!.id }]);
    } finally {
      old.close();
    }
  });

  it("with nobody set up yet, stays empty until a profile is saved", () => {
    expect(store.listLearners()).toEqual([]);
    expect(store.db.get("SELECT name FROM sqlite_master WHERE name = 'profile'")).toBeUndefined();
  });
});
