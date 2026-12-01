import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Rating } from "ts-fsrs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderJournal, renderLearner, renderPlan } from "../workspace/render.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { Db } from "./db.ts";
import { computeMastery, conceptStatus, MASTERED } from "./mastery.ts";
import { MIGRATIONS } from "./migrations.ts";
import { slugify, Store, type GoalInput } from "./store.ts";

const GOAL: GoalInput = {
  kind: "competence",
  statement: "Become competent at linear algebra",
  why: "ML coursework next term",
  weeklyHours: 6,
  selfEstimate: "some",
  targetLevel: "proficient",
  mode: "strict",
  language: "en",
};

let dir: string;
let clock: Date;
let store: Store;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "om-state-"));
  clock = new Date("2026-12-01T15:00:00Z");
  store = new Store(join(dir, "state", "openmente.sqlite"), () => clock);
  store.saveProfile({ name: "Ada", language: "en", timezone: "America/New_York", slots: [{ weekday: 2, start: "19:00", minutes: 90 }] });
});
afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

describe("database", () => {
  it("creates a private file, migrates to the latest version, and reopens cleanly", async () => {
    const path = join(dir, "state", "openmente.sqlite");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(store.db.get<{ user_version: number }>("PRAGMA user_version")!.user_version).toBe(MIGRATIONS.length);
    store.createGoal(GOAL);
    store.close();
    store = new Store(path, () => clock);
    expect(store.listGoals()).toHaveLength(1);
  });

  it("refuses a database from a newer app version", () => {
    const db = new Db(join(dir, "future.sqlite"));
    db.raw.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    db.close();
    expect(() => new Db(join(dir, "future.sqlite"))).toThrow(/newer version/);
  });

  it("rolls back a failed transaction", () => {
    expect(() =>
      store.db.tx(() => {
        store.createGoal(GOAL);
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(store.listGoals()).toHaveLength(0);
  });
});

describe("profile and goals", () => {
  it("replaces availability slots on save", () => {
    const p = store.saveProfile({ name: null, language: "es", timezone: "Europe/Madrid", slots: [{ weekday: 1, start: "08:00", minutes: 30 }, { weekday: 3, start: "08:00", minutes: 30 }] });
    expect(p).toMatchObject({ name: null, language: "es", timezone: "Europe/Madrid" });
    expect(p.slots).toHaveLength(2);
  });

  it("gives goals unique slugs and journals their creation", () => {
    const a = store.createGoal(GOAL);
    const b = store.createGoal(GOAL);
    expect(a.slug).toBe("become-competent-at-linear-algebra");
    expect(b.slug).toBe("become-competent-at-linear-algebra-2");
    expect(store.getGoal(a.slug).id).toBe(a.id);
    expect(store.journal(a.id)).toEqual([expect.objectContaining({ kind: "goal", text: "Goal set: Become competent at linear algebra" })]);
  });

  it("slugifies accents and symbols", () => {
    expect(slugify("Aprender Álgebra Lineal!")).toBe("aprender-algebra-lineal");
    expect(slugify("???")).toBe("goal");
  });
});

describe("concept graph", () => {
  it("orders concepts prerequisites-first and rejects cycles", () => {
    const g = store.createGoal(GOAL);
    const eig = store.addConcept(g.id, { title: "Eigenvalues", pack: "math", masteryCriteria: "Find eigenpairs of 3x3 matrices" });
    const vec = store.addConcept(g.id, { title: "Vectors", pack: "math", masteryCriteria: "Add, scale, dot product" });
    const mat = store.addConcept(g.id, { title: "Matrices", pack: "math", masteryCriteria: "Multiply, invert" });
    store.addPrereq(vec, mat);
    store.addPrereq(mat, eig);
    expect(store.concepts(g.id).map((c) => c.title)).toEqual(["Vectors", "Matrices", "Eigenvalues"]);
    expect(() => store.addPrereq(eig, vec)).toThrow(/cycle/);
    expect(() => store.addPrereq(vec, vec)).toThrow(/own prerequisite/);
    expect(() => store.addConcept(g.id, { title: "Vectors", pack: "math", masteryCriteria: "x" })).toThrow(/already exists/);
  });

  it("marks the learner's frontier", () => {
    const g = store.createGoal(GOAL);
    const vec = store.addConcept(g.id, { title: "Vectors", pack: "math", masteryCriteria: "x" });
    const mat = store.addConcept(g.id, { title: "Matrices", pack: "math", masteryCriteria: "x" });
    store.addPrereq(vec, mat);
    const status = () => Object.fromEntries(store.concepts(g.id).map((c) => [c.title, c.status]));
    expect(status()).toEqual({ Vectors: "ready", Matrices: "locked" });
    for (let i = 0; i < 4; i++) store.recordEvidence(vec, { kind: "problem", score: 1, grader: "deterministic" });
    expect(status()).toEqual({ Vectors: "mastered", Matrices: "ready" });
  });
});

describe("mastery", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString();

  it("has no estimate without evidence", () => {
    expect(computeMastery([], now)).toEqual({ estimate: null, confidence: 0, evidenceCount: 0 });
  });

  it("weights verified results over self-reports", () => {
    const m = computeMastery(
      [
        { score: 0.2, grader: "deterministic", ts: at(0) },
        { score: 1, grader: "self", ts: at(0) },
      ],
      now,
    );
    expect(m.estimate!).toBeLessThan(0.4);
  });

  it("lets old evidence fade, so confidence drops without practice", () => {
    const fresh = computeMastery([1, 2, 3].map(() => ({ score: 1, grader: "deterministic" as const, ts: at(0) })), now);
    const stale = computeMastery([1, 2, 3].map(() => ({ score: 1, grader: "deterministic" as const, ts: at(180) })), now);
    expect(fresh.confidence).toBeGreaterThan(MASTERED.confidence);
    expect(stale.confidence).toBeLessThan(0.1);
    expect(conceptStatus(stale, true)).toBe("in_progress");
  });

  it("needs several self-ratings to reach the confidence a few verified answers give", () => {
    const selfOnly = computeMastery([1, 2, 3].map(() => ({ score: 1, grader: "self" as const, ts: at(0) })), now);
    expect(conceptStatus(selfOnly, true)).toBe("in_progress");
  });
});

describe("spaced repetition", () => {
  it("schedules reviews with FSRS and records recall as self-graded evidence", () => {
    const g = store.createGoal(GOAL);
    const c = store.addConcept(g.id, { title: "Vectors", pack: "math", masteryCriteria: "x" });
    const card = store.addCard(c, "What is a dot product?", "Sum of elementwise products");
    expect(store.dueCards(g.id)).toHaveLength(1);

    const good = store.reviewCard(card, Rating.Good);
    expect(new Date(good.due).getTime()).toBeGreaterThan(clock.getTime());
    expect(store.dueCards(g.id)).toHaveLength(0);
    expect(good.mastery.evidenceCount).toBe(1);
    expect(store.db.get<{ grader: string; score: number }>("SELECT grader, score FROM evidence")).toEqual({ grader: "self", score: 0.85 });

    // Advance past the due date: the card comes back.
    clock = new Date(new Date(good.due).getTime() + 60_000);
    expect(store.dueCards(g.id)).toHaveLength(1);
    const again = store.reviewCard(card, Rating.Again);
    expect(new Date(again.due).getTime() - clock.getTime()).toBeLessThan(86_400_000);
    // Still in FSRS's learning phase after one "Good", so "Again" isn't a lapse yet.
    expect(store.allCards(g.id)[0]).toMatchObject({ reps: 2, lapses: 0 });
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM review_log")!.n).toBe(2);
  });
});

describe("workspace", () => {
  it("renders GOAL, PLAN, LEARNER and journal files", async () => {
    const g = store.createGoal({ ...GOAL, kind: "course", deadline: "2027-05-10", integrity: "no_outside_help" });
    const vec = store.addConcept(g.id, { title: "Vectors | basics", pack: "math", masteryCriteria: "Add and scale" });
    store.addMisconception(vec, "Thinks vectors must start at the origin");
    store.addCard(vec, "Q", "A");
    const out = await writeGoalWorkspace(store, dir, g.id, clock);

    expect(out).toBe(join(dir, "workspace", "goals", g.slug));
    expect((await readdir(out)).sort()).toEqual(["GOAL.md", "LEARNER.md", "PLAN.md", "journal"]);
    const goalMd = await readFile(join(out, "GOAL.md"), "utf8");
    expect(goalMd).toContain("# Become competent at linear algebra");
    expect(goalMd).toContain("No outside help allowed");
    expect(goalMd).toContain("2027-05-10");
    const plan = await readFile(join(out, "PLAN.md"), "utf8");
    expect(plan).toContain("Vectors \\| basics"); // table cell escaped
    const learner = await readFile(join(out, "LEARNER.md"), "utf8");
    expect(learner).toContain("Thinks vectors must start at the origin");
    expect(learner).toContain("Tuesday 19:00 (90 min)");
    expect(learner).toContain("**Due now:** 1");
    // 15:00Z is 10:00 in New York: the journal file is named for the learner's local day.
    expect(await readdir(join(out, "journal"))).toEqual(["2026-12-01.md"]);
  });

  it("explains an empty plan", () => {
    const g = store.createGoal(GOAL);
    expect(renderPlan(g, [])).toMatch(/hasn't been built yet/);
    expect(renderLearner(g, store.getProfile()!, [], [], clock)).toContain("No review cards yet.");
  });

  it("files journal entries under the learner's local date", () => {
    const g = store.createGoal(GOAL);
    const files = renderJournal(g, [{ ts: "2026-12-02T03:00:00Z", kind: "note", text: "late night" }], "America/New_York");
    expect([...files.keys()]).toEqual(["2026-12-01"]);
  });
});
