import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Rating } from "ts-fsrs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderJournal, renderLearner, renderPlan } from "../workspace/render.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { Db } from "./db.ts";
import { computeMastery, conceptStatus, MASTERED, stillHeld } from "./mastery.ts";
import { buildBlueprint } from "../session/blueprint.ts";
import { evidenceMastery } from "../standing/view.ts";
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

describe("a topic covered by a goal the learner already has (D96)", () => {
  const setup = () => {
    const quant = store.createGoal({ ...GOAL, statement: "I want to become a Junior Quantitative Analyst" });
    const topic = store.addConcept(quant.id, { title: "Linear algebra", pack: "math", masteryCriteria: "t" });
    const after = store.addConcept(quant.id, { title: "Portfolio optimisation", pack: "math", masteryCriteria: "p" });
    store.addPrereq(topic, after);
    const made = store.createSubgoal(topic, null);
    const la = store.createGoal({ ...GOAL, statement: "Learn linear algebra for machine learning" });
    const v = store.addConcept(la.id, { title: "Vectors", pack: "math", masteryCriteria: "v" });
    const m = store.addConcept(la.id, { title: "Matrices", pack: "math", masteryCriteria: "m" });
    const spanish = store.createGoal({ ...GOAL, statement: "Hold a conversation in Spanish" });
    store.addConcept(spanish.id, { title: "Present tense", pack: "general", masteryCriteria: "s" });
    return { quant, topic, after, made, la, v, m, spanish };
  };
  const at = (goalId: string, id: string) => store.concepts(goalId).find((c) => c.id === id)!;

  it("offers the goals that could cover it, the ones whose name fits first, and uses one in place of a roadmap made for the topic", () => {
    const { quant, topic, after, made, la, v, m, spanish } = setup();
    expect(store.coverCandidates(topic).map((g) => [g.slug, g.fit, g.total])).toEqual([[la.slug, true, 2], [spanish.slug, false, 1]]);
    // What is in a goal counts, not only what it is called: a goal named otherwise whose concepts are the topic's fits too,
    // and says which of its concepts are why.
    const maths = store.createGoal({ ...GOAL, statement: "Maths I need for data science" });
    for (const t of ["Linear algebra: vectors and matrices", "Eigenvalues", "Probability"]) store.addConcept(maths.id, { title: t, pack: "math", masteryCriteria: "x" });
    const found = store.coverCandidates(topic);
    expect(found.map((g) => [g.slug, g.fit])).toEqual([[la.slug, true], [maths.slug, true], [spanish.slug, false]]);
    expect(found[1]!.matches).toEqual(["Linear algebra: vectors and matrices"]);
    expect(found[2]!.matches).toEqual([]);
    store.deleteGoal(maths.id);
    const done = store.coverWith(topic, la.slug);
    // The goal made for the topic had no roadmap: it goes. The covering goal stays its own (not moved under this one).
    expect(done.removed?.id).toBe(made.id);
    expect(store.listGoals().map((g) => g.id)).not.toContain(made.id);
    expect(store.getGoal(la.id).parentGoalId ?? null).toBeNull();
    expect(at(quant.id, topic).subgoal).toEqual({ slug: la.slug, statement: la.statement, planned: true, mastered: 0, total: 2, shared: true });
    expect(store.hasOwnRoadmap(topic)).toBe(true);
    expect(store.covers(la.id)).toEqual([{ goalSlug: quant.slug, goalStatement: quant.statement, conceptTitle: "Linear algebra" }]);
    // It counts here when that goal's roadmap is mastered.
    expect(at(quant.id, after).status).toBe("locked");
    for (const c of [v, m]) store.db.run("UPDATE concepts SET placed_at = ? WHERE id = ?", clock.toISOString(), c);
    expect(at(quant.id, topic).status).toBe("mastered");
    expect(at(quant.id, after).status).toBe("ready");
  });

  it("lets one goal cover topics in several goals, never in a circle, and undoes cleanly", () => {
    const { quant, topic, la, v } = setup();
    store.coverWith(topic, la.slug);
    const ml = store.createGoal({ ...GOAL, statement: "Become a machine learning engineer" });
    const theirs = store.addConcept(ml.id, { title: "Linear algebra basics", pack: "math", masteryCriteria: "b" });
    store.coverWith(theirs, la.slug);
    expect(store.covers(la.id).map((c) => c.goalSlug).sort()).toEqual([ml.slug, quant.slug].sort());
    // The covering goal can't in turn rest on a goal it covers.
    expect(store.coverCandidates(v).map((g) => g.slug)).not.toContain(quant.slug);
    expect(() => store.coverWith(v, quant.slug)).toThrow(/can't cover this topic/);
    // Undone: a topic of this roadmap again. Deleting the covering goal does the same for the others.
    store.uncover(topic);
    expect(at(quant.id, topic).subgoal).toBeUndefined();
    expect(() => store.uncover(topic)).toThrow(/isn't covered/);
    store.deleteGoal(la.id);
    expect(at(ml.id, theirs).subgoal).toBeUndefined();
    expect(store.hasOwnRoadmap(theirs)).toBe(false);
  });

  it("stays covered through a rebuild of the roadmap before any study; starting over says the link goes", () => {
    const quant = store.createGoal({ ...GOAL, statement: "Become a quant" });
    const draft = {
      summary: "Linear algebra, then the rest of the mathematics a quant needs.",
      capstone: { description: "Price an option and explain each step of it.", rubric: ["Correct", "Clear"] },
      concepts: [
        { key: "la", title: "Linear algebra", masteryCriteria: "Solve systems and decompose matrices", estHours: 30, pack: "math", big: true },
        { key: "prob", title: "Probability", masteryCriteria: "Work with distributions", estHours: 10, pack: "math", prereqs: ["la"] },
        { key: "opt", title: "Optimisation", masteryCriteria: "Solve constrained problems", estHours: 8, pack: "math", prereqs: ["la"] },
      ],
      milestones: [{ title: "Mathematics", conceptKeys: ["la", "prob", "opt"], checkpoint: "Solve a mixed problem set" }],
    };
    const fit = { studyHours: 48, totalHours: 60, weeklyHours: 5, weeks: 12, projectedFinish: "2027-03-01", deadline: null, weeksAvailable: null, requiredWeeklyHours: null, fit: "no_deadline", overcommitted: false, profileWeeklyHours: 5 } as const;
    const plan = store.saveDraftPlan(quant.id, { draft: draft as never, timeFit: fit, model: "m", attempts: 1 });
    store.approvePlan(quant.id, plan.id);
    const la = store.createGoal({ ...GOAL, statement: "Learn linear algebra" });
    store.addConcept(la.id, { title: "Vectors", pack: "math", masteryCriteria: "v" });
    const topic = () => store.concepts(quant.id).find((c) => c.title === "Linear algebra")!;
    store.coverWith(topic().id, la.slug);
    expect(store.redoImpact(quant.id).covered).toEqual(["Linear algebra"]);

    // Reopened and approved as it was: covered again.
    const reopened = store.reopenPlan(quant.id);
    expect(store.covers(la.id)).toEqual([]);
    store.approvePlan(quant.id, reopened.id);
    expect(topic().subgoal).toMatchObject({ slug: la.slug, shared: true });

    // Reopened and replaced by a new draft that still has the topic by name: covered again. One whose topic is gone has nothing to cover.
    store.reopenPlan(quant.id);
    const next = store.saveDraftPlan(quant.id, { draft: { ...draft, concepts: draft.concepts.map((c) => (c.key === "prob" ? { ...c, title: "Probability and statistics" } : c)) } as never, timeFit: fit, model: "m", attempts: 1 });
    store.approvePlan(quant.id, next.id);
    expect(topic().subgoal).toMatchObject({ slug: la.slug, shared: true });
    expect(store.covers(la.id)).toHaveLength(1);

    // A new draft that renamed the topic: the concept whose name is closest takes the link; an unrelated one never does.
    store.reopenPlan(quant.id);
    const renamed = store.saveDraftPlan(quant.id, { draft: { ...draft, concepts: draft.concepts.map((c) => (c.key === "la" ? { ...c, title: "Linear algebra for finance" } : c)) } as never, timeFit: fit, model: "m", attempts: 1 });
    expect(renamed.plan.draft.concepts.map((c) => c.coveredBy ?? null)).toEqual([la.slug, null, null]);
    store.approvePlan(quant.id, renamed.id);
    expect(store.concepts(quant.id).find((c) => c.title === "Linear algebra for finance")!.subgoal).toMatchObject({ slug: la.slug, shared: true });
    store.reopenPlan(quant.id);
    const gone = store.saveDraftPlan(quant.id, { draft: { ...draft, concepts: draft.concepts.map((c) => (c.key === "la" ? { ...c, title: "Stochastic calculus" } : c)) } as never, timeFit: fit, model: "m", attempts: 1 });
    expect(gone.plan.draft.concepts.every((c) => !c.coveredBy)).toBe(true);
    store.saveDraftPlan(quant.id, { draft: { ...draft, concepts: draft.concepts.map((c) => (c.key === "la" ? { ...c, coveredBy: la.slug } : c)) } as never, timeFit: fit, model: "m", attempts: 1 });
    store.approvePlan(quant.id, store.currentPlan(quant.id)!.id);
    expect(topic().subgoal).toMatchObject({ slug: la.slug, shared: true });

    // The covering goal gone meanwhile: the topic is simply the roadmap's own.
    store.reopenPlan(quant.id);
    store.deleteGoal(la.id);
    const last = store.currentPlan(quant.id)!;
    store.approvePlan(quant.id, last.id);
    expect(topic().subgoal).toBeUndefined();
  });

  it("refuses when the topic already has a roadmap of its own, or is already mastered here", () => {
    const { topic, made, la, after } = setup();
    store.addConcept(made.id, { title: "Vector spaces", pack: "math", masteryCriteria: "x" });
    expect(() => store.coverWith(topic, la.slug)).toThrow(/already has a roadmap of its own/);
    store.db.run("UPDATE concepts SET placed_at = ? WHERE id = ?", clock.toISOString(), after);
    expect(() => store.coverWith(after, la.slug)).toThrow(/already mastered/);
  });
});

describe("the same concept in two goals (D93)", () => {
  const two = () => {
    const a = store.createGoal(GOAL);
    const b = store.createGoal({ ...GOAL, statement: "Another goal" });
    const vectors = store.addConcept(a.id, { title: "Review: vectors and dot products", pack: "math", masteryCriteria: "x" });
    const again = store.addConcept(b.id, { title: "Review: vectors and matrices", pack: "math", masteryCriteria: "y" });
    const after = store.addConcept(b.id, { title: "Recurrent networks", pack: "general", masteryCriteria: "z" });
    store.addPrereq(again, after);
    return { a, b, vectors, again, after };
  };
  const at = (goalId: string, id: string) => store.concepts(goalId).find((c) => c.id === id)!;

  it("is studied once: the linked concept takes what was done on it to the other, and stands where that one stands", () => {
    const { a, b, vectors, again, after } = two();
    store.recordEvidence(vectors, { kind: "explain", score: 0.4, grader: "llm" });
    clock = new Date(clock.getTime() + 60_000);
    store.recordEvidence(again, { kind: "explain", score: 1, grader: "llm" });
    store.addMisconception(again, "thinks a dot product is a vector");
    store.addMisconception(vectors, "thinks a dot product is a vector");
    store.linkSameAs(again, vectors);

    const linked = at(b.id, again);
    expect(linked.sameAs).toEqual({ conceptId: vectors, title: "Review: vectors and dot products", goalSlug: a.slug, goalStatement: a.statement });
    // Both pieces of graded work are the other concept's now; this one shows that concept's score.
    expect(store.db.all("SELECT 1 FROM evidence WHERE concept_id = ?", vectors)).toHaveLength(2);
    expect(store.db.all("SELECT 1 FROM evidence WHERE concept_id = ?", again)).toHaveLength(0);
    expect(linked.mastery.estimate).toBeCloseTo(at(a.id, vectors).mastery.estimate!, 10);
    expect(linked.status).toBe("in_progress");
    expect(at(a.id, vectors).openMisconceptions).toEqual(["thinks a dot product is a vector"]);
    expect(linked.openMisconceptions).toEqual([]);
    // It isn't taught in this goal's lessons, and what depends on it waits for it to be mastered there.
    expect(at(b.id, after).status).toBe("locked");
    for (let i = 0; i < 6; i++) {
      clock = new Date(clock.getTime() + 60_000);
      store.recordEvidence(vectors, { kind: "explain", score: 1, grader: "llm" });
    }
    expect(at(a.id, vectors).status).toBe("mastered");
    expect(at(b.id, again).status).toBe("mastered");
    expect(at(b.id, after).status).toBe("ready");
  });

  it("isn't taught in the goal that points elsewhere: its lessons go to what is its own", () => {
    const { a, b, vectors, again, after } = two();
    expect(buildBlueprint(store, b.id, clock).focus?.conceptId).toBe(again);
    store.linkSameAs(again, vectors);
    // Strict: what comes next rests on it, so this goal waits for it to be mastered in the other.
    expect(buildBlueprint(store, b.id, clock).focus ?? null).toBeNull();
    expect(buildBlueprint(store, a.id, clock).focus?.conceptId).toBe(vectors);
    // Relaxed: it waits too (as for a topic with its own roadmap), but a concept can be picked to study meanwhile;
    // the linked one, asked for by name, still isn't taught here.
    store.updateGoal(b.id, { mode: "relaxed" });
    expect(buildBlueprint(store, b.id, clock).focus ?? null).toBeNull();
    expect(buildBlueprint(store, b.id, clock, after).focus?.conceptId).toBe(after);
    expect(buildBlueprint(store, b.id, clock, again).focus ?? null).toBeNull();
  });

  it("records what is done on a linked concept where it is studied, and gives it back if that goal goes", () => {
    const { a, b, vectors, again } = two();
    store.linkSameAs(again, vectors);
    // A review problem, a re-answer or a flashcard that still names this goal's concept: it is the other concept's.
    store.recordEvidence(again, { kind: "practice", score: 1, grader: "deterministic", artifactRef: "item:x" });
    store.addMisconception(again, "mixes up rows and columns");
    const card = store.addCard(again, "front", "back");
    expect(store.db.all("SELECT 1 FROM evidence WHERE concept_id = ?", again)).toHaveLength(0);
    expect(store.db.all("SELECT 1 FROM evidence WHERE concept_id = ?", vectors)).toHaveLength(1);
    expect(at(a.id, vectors).openMisconceptions).toEqual(["mixes up rows and columns"]);
    expect(store.db.get<{ concept_id: string }>("SELECT concept_id FROM cards WHERE id = ?", card)!.concept_id).toBe(vectors);
    store.rescoreEvidence(again, "item:x", 0.5);
    expect(store.db.get<{ score: number }>("SELECT score FROM evidence WHERE artifact_ref = 'item:x'")!.score).toBe(0.5);
    store.resolveMisconceptionNamed(again, "mixes up rows and columns");
    expect(at(a.id, vectors).openMisconceptions).toEqual([]);
    // Standing judges the linked concept by the evidence where it is.
    for (let i = 0; i < 6; i++) {
      clock = new Date(clock.getTime() + 60_000);
      store.recordEvidence(again, { kind: "explain", score: 1, grader: "llm" });
    }
    const proven = evidenceMastery(store, clock);
    expect(proven(vectors)).toBe(true);
    expect(proven(again)).toBe(true);
    // The goal it is studied in is deleted: the work comes back with the concept, which is this goal's own again.
    store.deleteGoal(a.id);
    const back = at(b.id, again);
    expect(back.sameAs).toBeUndefined();
    expect(back.mastery.evidenceCount).toBe(7);
    expect(back.status).toBe("mastered");
    expect(store.db.get<{ concept_id: string }>("SELECT concept_id FROM cards WHERE id = ?", card)!.concept_id).toBe(again);
  });

  it("gives back what was earned too, and to the right goal, when the roadmap it was studied in is started over", () => {
    const { a, b, vectors, again, after } = two();
    const c = store.createGoal({ ...GOAL, statement: "A third goal" });
    const third = store.addConcept(c.id, { title: "Vectors, briefly", pack: "math", masteryCriteria: "w" });
    // Mastered, then one slip: held as mastered at about 69%.
    for (let i = 0; i < 8; i++) {
      clock = new Date(clock.getTime() + 60_000);
      store.recordEvidence(vectors, { kind: "explain", score: 1, grader: "llm" });
    }
    clock = new Date(clock.getTime() + 60_000);
    store.recordEvidence(vectors, { kind: "explain", score: 0, grader: "llm" });
    expect(at(a.id, vectors).status).toBe("mastered");
    store.linkSameAs(again, vectors);
    store.linkSameAs(third, vectors);
    expect(at(b.id, again).status).toBe("mastered");
    expect(at(b.id, after).status).toBe("ready");
    // The first goal's roadmap is started over: the first to have shared it takes the work, and the other follows that one.
    store.redoRoadmap(a.id);
    const heir = at(b.id, again);
    expect(heir.sameAs).toBeUndefined();
    expect(heir.mastery.evidenceCount).toBe(9);
    // Still held as mastered: what was earned came with the work.
    expect(heir.status).toBe("mastered");
    expect(at(b.id, after).status).toBe("ready");
    expect(at(c.id, third).sameAs?.conceptId).toBe(again);
    expect(at(c.id, third).status).toBe("mastered");
  });

  it("carries a placement with the work, and never leaves a follower pointing inside its own goal's family", () => {
    const { a, b, vectors, again, after } = two();
    // Placed out of it here, then said to be the other goal's concept: the placement counts there, and so here.
    store.db.run("UPDATE concepts SET placed_at = ? WHERE id = ?", clock.toISOString(), again);
    store.linkSameAs(again, vectors);
    expect(at(a.id, vectors).placed).toBe(true);
    expect(at(b.id, again).status).toBe("mastered");
    // b's topic gets its own roadmap, one of whose concepts is studied as a.vectors; then a.vectors is said to be
    // b's own "again" (after undoing that link): the topic's concept would point at its own family, so it is its own again.
    store.unlinkSameAs(again);
    const sub = store.createSubgoal(after, null);
    const inner = store.addConcept(sub.id, { title: "Vectors inside the topic", pack: "math", masteryCriteria: "i" });
    store.linkSameAs(inner, vectors);
    store.linkSameAs(vectors, again);
    expect(at(sub.id, inner).sameAs).toBeUndefined();
    expect(at(a.id, vectors).sameAs?.conceptId).toBe(again);
  });

  it("refuses links that would tangle: within one goal's family, during a lesson on it, onto a concept with its own roadmap", () => {
    const { a, b, vectors, again, after } = two();
    // A goal and the roadmap of one of its topics are one plan.
    const sub = store.createSubgoal(after, null);
    const inside = store.addConcept(sub.id, { title: "Hidden state", pack: "general", masteryCriteria: "q" });
    expect(() => store.linkSameAs(inside, again)).toThrow(/same goal's roadmaps/);
    expect(store.sameAsCandidates(sub.id).map((g) => g.goal.slug)).toEqual([a.slug]);
    // A lesson under way on it would go on recording here.
    const lesson = store.createSession(b.id, "h", { focus: { conceptId: again } });
    store.updateSession(lesson, { status: "active", startedAt: true });
    expect(() => store.linkSameAs(again, vectors)).toThrow(/lesson on this concept under way/);
    store.updateSession(lesson, { status: "done", endedAt: true });
    store.linkSameAs(again, vectors);
    // Shared, neither end can become a topic with its own roadmap.
    expect(() => store.createSubgoal(vectors, null)).toThrow(/Another goal studies this concept here/);
    expect(() => store.createSubgoal(again, null)).toThrow(/studied in another goal/);
    expect(() => store.setBig(vectors, true)).toThrow(/Another goal studies this concept here/);
    // The concept another pointed to becomes one of that other's own goal: the follower is its own again, not linked inside its goal.
    const z = store.addConcept(b.id, { title: "Matrices, again", pack: "math", masteryCriteria: "m" });
    const c = store.createGoal({ ...GOAL, statement: "A third goal" });
    const third = store.addConcept(c.id, { title: "Vectors, briefly", pack: "math", masteryCriteria: "w" });
    store.unlinkSameAs(again);
    store.linkSameAs(z, vectors); // b.z is studied as a.vectors
    store.linkSameAs(vectors, third); // a.vectors is studied as c.third: b.z follows
    expect(at(b.id, z).sameAs?.conceptId).toBe(third);
    store.linkSameAs(third, again); // c.third is studied as b.again: b.z would point inside its own goal
    expect(at(b.id, z).sameAs).toBeUndefined();
    expect(at(a.id, vectors).sameAs?.conceptId).toBe(again);
  });

  it("can be undone, follows a chain to the concept that is really studied, and refuses what makes no sense", () => {
    const { a, b, vectors, again } = two();
    const c = store.createGoal({ ...GOAL, statement: "A third goal" });
    const third = store.addConcept(c.id, { title: "Vectors, briefly", pack: "math", masteryCriteria: "w" });
    store.linkSameAs(again, vectors);
    // Said to be the same as one that is itself studied elsewhere: it points to where that is studied.
    store.linkSameAs(third, again);
    expect(at(c.id, third).sameAs?.conceptId).toBe(vectors);
    expect(() => store.linkSameAs(again, store.addConcept(b.id, { title: "Other", pack: "math", masteryCriteria: "v" }))).toThrow(/same goal/);
    // Offered: other goals' own concepts, not ones studied elsewhere.
    expect(store.sameAsCandidates(c.id).flatMap((g) => g.concepts.map((x) => x.title)).sort()).toEqual(["Other", "Recurrent networks", "Review: vectors and dot products"]);
    store.unlinkSameAs(again);
    expect(at(b.id, again).sameAs).toBeUndefined();
    expect(() => store.unlinkSameAs(again)).toThrow(/already studied here/);
    // The goal it was studied in goes: the concept is its own goal's again.
    store.deleteGoal(a.id);
    expect(at(c.id, third).sameAs).toBeUndefined();
  });
});

describe("mastery", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString();

  it("has no estimate without evidence", () => {
    expect(computeMastery([], now)).toEqual({ estimate: null, confidence: 0, evidenceCount: 0 });
  });

  it("follows recent graded work: early struggles fade as later answers come in (D92)", () => {
    const answers = (scores: number[], grader: "llm" | "self" = "llm", from = 0) => scores.map((score, i) => ({ score, grader, ts: new Date(now.getTime() - 3_600_000 + (from + i) * 1000).toISOString() }));
    // Two weak lessons, then a strong one: the strong one carries it (an all-time average would say 66%).
    const struggled = answers([0.45, 0.7, 0.3, 0.7, 1, 0.15, 0.6, 0.4, 0.7, 0.5]);
    const then = computeMastery([...struggled, ...answers([0.75, 0.67, 1, 1], "llm", 20)], now);
    expect(then.estimate).toBeGreaterThan(MASTERED.estimate);
    expect(then.estimate).toBeLessThan(0.9);
    // The order is what was answered when, not the order the evidence is handed over in.
    expect(computeMastery([...answers([0.75, 0.67, 1, 1], "llm", 20), ...struggled], now).estimate).toBeCloseTo(then.estimate!, 10);
    // It cuts both ways: after mastery, one answer missed outright shows, and a middling one doesn't undo it.
    const mastered = answers(Array(8).fill(1));
    expect(computeMastery([...mastered, ...answers([0], "llm", 20)], now).estimate).toBeLessThan(MASTERED.estimate);
    expect(computeMastery([...mastered, ...answers([0.5], "llm", 20)], now).estimate).toBeGreaterThan(MASTERED.estimate);
    // How much evidence there is doesn't shrink because the old part counts for less: confidence is as before.
    expect(then.confidence).toBeCloseTo(1 - Math.exp(-(14 * 0.6 * Math.pow(0.5, 1 / 24 / 45)) / 3), 2);
  });

  it("lets self-rated flashcards nudge the estimate, not stand in for graded work", () => {
    const at2 = (i: number) => new Date(now.getTime() - 3_600_000 + i * 1000).toISOString();
    const llm = (scores: number[]) => scores.map((score, i) => ({ score, grader: "llm" as const, ts: at2(i) }));
    const cards = (scores: number[]) => scores.map((score, i) => ({ score, grader: "self" as const, ts: at2(100 + i) }));
    const lesson = llm([0.45, 0.7, 0.3, 0.7, 1]);
    // One card rated Easy and five Good after a 72% lesson: up a little, and short of mastery. (If ratings
    // ranked like graded answers, these six would carry it past 80%.)
    expect(computeMastery([...lesson, ...cards([1, 0.85, 0.85, 0.85, 0.85, 0.85])], now).estimate).toBeCloseTo(0.76, 2);
    // However many are rated Again, they pull a well-evidenced concept down only so far.
    const solid = llm(Array(30).fill(1));
    expect(computeMastery([...solid, ...cards([0])], now).estimate).toBeCloseTo(0.889, 2);
    expect(computeMastery([...solid, ...cards(Array(12).fill(0))], now).estimate).toBeGreaterThan(0.7);
  });

  it("ranks what was recorded at one moment together, whatever order it was written in", () => {
    const exam = (scores: number[]) => scores.map((score) => ({ score, grader: "deterministic" as const, ts: at(0) }));
    expect(computeMastery(exam([1, 0, 0]), now).estimate).toBeCloseTo(1 / 3, 10);
    expect(computeMastery(exam([0, 0, 1]), now).estimate).toBeCloseTo(1 / 3, 10);
  });

  it("holds a mastered concept through one slip, not through a run of them (D92)", () => {
    const mk = (list: [number, "llm" | "deterministic" | "self"][]) => list.map(([score, grader], i) => ({ score, grader, ts: new Date(now.getTime() - 3_600_000 + i * 1000).toISOString() }));
    const held = (list: [number, "llm" | "deterministic" | "self"][]) => stillHeld(computeMastery(mk(list), now), mk(list));
    const perfect: [number, "llm"][] = Array(8).fill([1, "llm"]);
    // One checked problem wrong takes the estimate to about 51%: forgiven. A second isn't.
    expect(held([...perfect, [0, "deterministic"]])).toBe(true);
    expect(held([...perfect, [0, "deterministic"], [0, "deterministic"]])).toBe(false);
    expect(held([...perfect, [0, "llm"], [0, "llm"]])).toBe(false);
    // Middling work for a long time isn't mastery; just under the mark is.
    expect(held([...perfect, ...Array(20).fill([0.5, "llm"])])).toBe(false);
    expect(held([...perfect, ...Array(20).fill([0.7, "llm"])])).toBe(true);
    // Flashcards rated Again aren't slips: they can't take it away by themselves.
    expect(held([...perfect, ...Array(12).fill([0, "self"])])).toBe(true);
    // The status follows what the store remembered; time passing takes confidence, not mastery.
    expect(conceptStatus({ estimate: 0.51, confidence: 0.86, evidenceCount: 9, held: true }, true)).toBe("mastered");
    expect(conceptStatus({ estimate: 0.51, confidence: 0.86, evidenceCount: 9 }, true)).toBe("in_progress");
    expect(conceptStatus({ estimate: 0.9, confidence: 0.3, evidenceCount: 8, held: true }, true)).toBe("mastered");
  });

  it("doesn't hang or misrank on a time it can't read", () => {
    const m = computeMastery([{ score: 1, grader: "llm", ts: "garbage" }, { score: 0, grader: "llm", ts: at(0) }], now);
    // The unreadable one counts as the oldest.
    expect(m.estimate).toBeLessThan(0.5);
  });

  it("remembers that a concept was mastered, and forgets it when recent work falls away", () => {
    const goal = store.createGoal(GOAL);
    const id = store.addConcept(goal.id, { title: "Held", pack: "general", masteryCriteria: "x" });
    const status = () => store.concepts(goal.id).find((c) => c.id === id)!.status;
    // Each answer a minute after the last.
    const answer = (score: number, grader: "llm" | "deterministic") => {
      clock = new Date(clock.getTime() + 60_000);
      store.recordEvidence(id, { kind: "practice", score, grader });
    };
    for (let i = 0; i < 8; i++) answer(1, "llm");
    expect(status()).toBe("mastered");
    answer(0, "deterministic");
    expect(store.concepts(goal.id).find((c) => c.id === id)!.mastery.estimate).toBeLessThan(0.6);
    expect(status()).toBe("mastered");
    answer(0, "deterministic");
    expect(status()).toBe("in_progress");
    // Not held any more: one right answer doesn't restore it; it has to reach the mark again.
    answer(1, "deterministic");
    expect(status()).toBe("in_progress");
    answer(1, "deterministic");
    answer(1, "deterministic");
    expect(status()).toBe("mastered");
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
    // Not the same day (WU1): reviews are a lesson's warm-up, so a card remembered comes back days later.
    expect(new Date(good.due).getTime() - clock.getTime()).toBeGreaterThanOrEqual(2 * 86_400_000);
    expect(store.dueCards(g.id)).toHaveLength(0);
    expect(good.mastery.evidenceCount).toBe(1);
    expect(store.db.get<{ grader: string; score: number }>("SELECT grader, score FROM evidence")).toEqual({ grader: "self", score: 0.85 });

    // Advance past the due date: the card comes back.
    clock = new Date(new Date(good.due).getTime() + 60_000);
    expect(store.dueCards(g.id)).toHaveLength(1);
    const again = store.reviewCard(card, Rating.Again);
    // Forgotten: back the next day, not later the same day.
    expect(new Date(again.due).getTime() - clock.getTime()).toBe(86_400_000);
    expect(store.allCards(g.id)[0]).toMatchObject({ reps: 2 });
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM review_log")!.n).toBe(2);
  });

  it("doesn't add a concept's card twice, as a lesson on it written again would (WU1)", () => {
    const g = store.createGoal(GOAL);
    const c = store.addConcept(g.id, { title: "Commas", pack: "writing", masteryCriteria: "x" });
    const other = store.addConcept(g.id, { title: "Clauses", pack: "writing", masteryCriteria: "x" });
    const first = store.addCard(c, "What are the FANBOYS?", "for, and, nor, but, or, yet, so");
    expect(store.addCard(c, "  what are the FANBOYS? ", "The coordinating conjunctions")).toBe(first);
    // Another concept may ask the same.
    expect(store.addCard(other, "What are the FANBOYS?", "for, and, nor, but, or, yet, so")).not.toBe(first);
    expect(store.allCards(g.id)).toHaveLength(2);
  });

  it("migration 48 removes the copies already made, keeping the one reviewed most, else the older (WU1)", () => {
    const g = store.createGoal(GOAL);
    const c = store.addConcept(g.id, { title: "Commas", pack: "writing", masteryCriteria: "x" });
    const insert = (id: string, front: string, at: string) =>
      store.db.run("INSERT INTO cards (id, concept_id, front, back, fsrs, due, created_at) SELECT ?, concept_id, ?, back, fsrs, due, ? FROM cards LIMIT 1", id, front, at);
    store.addCard(c, "seed", "b");
    insert("a1", "What are the FANBOYS?", "2026-01-01T00:00:00.000Z");
    insert("a2", "what are the fanboys? ", "2026-01-02T00:00:00.000Z");
    insert("b1", "Name four ways to fix a comma splice.", "2026-01-01T00:00:00.000Z");
    insert("b2", "Name four ways to fix a comma splice.", "2026-01-02T00:00:00.000Z");
    store.reviewCard("b2", Rating.Good);
    store.db.raw.exec(MIGRATIONS[47]!);
    const ids = store.allCards(g.id).map((k) => k.id).filter((id) => id.length === 2).sort();
    // The older copy where neither was reviewed; the reviewed copy, though newer, where one was.
    expect(ids).toEqual(["a1", "b2"]);
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM review_log")!.n).toBe(1);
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
