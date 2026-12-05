import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DraftSchema } from "../planner/draft.ts";
import { timeFit } from "../planner/timefit.ts";
import { RoadmapChangeError } from "./roadmap-change.ts";
import { Store, type Goal, type GoalInput } from "./store.ts";

const GOAL: GoalInput = { kind: "competence", statement: "Become competent at linear algebra", weeklyHours: 6, targetLevel: "proficient", mode: "strict", language: "en" };
const DRAFT = DraftSchema.parse({
  summary: "Vectors first, then matrices, then eigen-things, ending with SVD.",
  capstone: { description: "Implement PCA from scratch and explain each step.", rubric: ["Correct SVD", "Clear explanation"] },
  concepts: [
    { key: "vectors", title: "Vectors", masteryCriteria: "Add, scale, dot product", estHours: 3, pack: "math" },
    { key: "matrices", title: "Matrices", masteryCriteria: "Multiply and invert", estHours: 5, pack: "math", prereqs: ["vectors"] },
    { key: "eigen", title: "Eigenvalues", masteryCriteria: "Find eigenpairs of 3x3 matrices", estHours: 6, pack: "math", prereqs: ["matrices"] },
    { key: "svd", title: "The SVD", masteryCriteria: "Compute and read an SVD", estHours: 4, pack: "math", prereqs: ["eigen"] },
  ],
  milestones: [
    { title: "Foundations", conceptKeys: ["vectors", "matrices"], checkpoint: "Compute with vectors and matrices" },
    { title: "Spectral", conceptKeys: ["eigen", "svd"], checkpoint: "Find and interpret eigenpairs" },
  ],
});

let dir: string;
let store: Store;
let goal: Goal;
let clock: Date;
const id = (title: string) => store.concepts(goal.id).find((c) => c.title === title)!.id;
const mid = (title: string) => store.milestones(goal.id).find((m) => m.title === title)!.id;
/** The roadmap as the learner sees it: milestone by milestone. */
const shape = () => store.milestones(goal.id).map((m) => `${m.title}: ${m.conceptIds.map((c) => store.concepts(goal.id).find((x) => x.id === c)!.title).join(", ")}`);
const planned = () => store.currentPlan(goal.id)!.plan.draft;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "openmente-roadmap-"));
  clock = new Date("2026-12-01T15:00:00Z");
  store = new Store(join(dir, "state", "openmente.sqlite"), () => clock);
  goal = store.createGoal(GOAL);
  const plan = store.saveDraftPlan(goal.id, { draft: DRAFT, timeFit: timeFit({ studyHours: 18, weeklyHours: 6, deadline: null, profileWeeklyHours: 6 }), model: "ollama/test", attempts: 1 });
  store.approvePlan(goal.id, plan.id);
});
afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

describe("changing an approved roadmap (D94)", () => {
  it("adds, moves, renames and re-scopes, and the plan's own record follows", () => {
    const lines = store.changeRoadmap(goal.id, [
      { op: "add", key: "dets", title: "Determinants", masteryCriteria: "Compute 3x3 determinants", estHours: 2, pack: "math", prereqs: [id("Matrices")], milestone: mid("Foundations") },
      { op: "edit", concept: id("Eigenvalues"), title: "Eigenvalues and eigenvectors", estHours: 7, prereqs: ["dets"] },
      { op: "addMilestone", key: "m-apps", title: "Applications", checkpoint: "Use the SVD on real data" },
      { op: "move", concept: id("The SVD"), milestone: "m-apps" },
      { op: "editMilestone", milestone: mid("Spectral"), title: "Eigen-things" },
    ]);
    expect(lines).toEqual([
      'Add "Determinants" to "Foundations" (about 2 h)',
      'Rename "Eigenvalues" to "Eigenvalues and eigenvectors"',
      '"Eigenvalues and eigenvectors": about 7 h (was 6 h)',
      '"Eigenvalues and eigenvectors" now needs first: "Determinants"',
      'New milestone "Applications"',
      'Move "The SVD" to "Applications"',
      'Rename the milestone "Spectral" to "Eigen-things"',
    ]);
    expect(shape()).toEqual(["Foundations: Vectors, Matrices, Determinants", "Eigen-things: Eigenvalues and eigenvectors", "Applications: The SVD"]);
    // The plan (time fit, the plan file, a rebuild) says the same.
    const draft = planned();
    expect(draft.concepts.map((c) => c.title)).toEqual(["Vectors", "Matrices", "Determinants", "Eigenvalues and eigenvectors", "The SVD"]);
    expect(draft.concepts.find((c) => c.key === "eigen")).toMatchObject({ title: "Eigenvalues and eigenvectors", estHours: 7, prereqs: ["dets"] });
    expect(draft.milestones.map((m) => `${m.title}: ${m.conceptKeys.join(",")}`)).toEqual(["Foundations: vectors,matrices,dets", "Eigen-things: eigen", "Applications: svd"]);
    expect(store.currentPlan(goal.id)!.plan.timeFit.studyHours).toBe(21);
    // Lessons follow the new prerequisites.
    expect(store.concepts(goal.id).find((c) => c.title === "Eigenvalues and eigenvectors")!.prereqs).toEqual([id("Determinants")]);
    expect(store.db.get<{ text: string }>("SELECT text FROM journal WHERE goal_id = ? ORDER BY id DESC LIMIT 1", goal.id)!.text).toMatch(/^Roadmap changed: Add "Determinants"/);
  });

  it("removes a concept nothing was done on (what needed it needs what it needed), and marks one as known", () => {
    store.changeRoadmap(goal.id, [{ op: "remove", concept: id("Matrices") }, { op: "known", concept: id("Vectors") }]);
    expect(shape()).toEqual(["Foundations: Vectors", "Spectral: Eigenvalues, The SVD"]);
    const eigen = store.concepts(goal.id).find((c) => c.title === "Eigenvalues")!;
    expect(eigen.prereqs).toEqual([id("Vectors")]);
    expect(store.concepts(goal.id).find((c) => c.title === "Vectors")!.status).toBe("mastered");
    expect(eigen.status).toBe("ready");
    expect(planned().concepts.map((c) => c.key)).toEqual(["vectors", "eigen", "svd"]);
    // A milestone left with nothing in it goes with its last concept.
    const lines = store.changeRoadmap(goal.id, [{ op: "add", key: "n", title: "Norms", masteryCriteria: "Compute vector norms", estHours: 1, milestone: mid("Spectral") }, { op: "move", concept: id("Vectors"), milestone: mid("Spectral"), after: null }]);
    expect(lines.at(-1)).toBe('Remove the milestone "Foundations": nothing is left in it');
    expect(shape()).toEqual(["Spectral: Vectors, Eigenvalues, The SVD, Norms"]);
  });

  it("refuses what would lose work or break the roadmap, and then changes nothing", () => {
    const before = JSON.stringify([shape(), planned()]);
    const refused = (changes: Parameters<Store["changeRoadmap"]>[1]) => {
      try {
        store.changeRoadmap(goal.id, changes);
      } catch (err) {
        expect(err).toBeInstanceOf(RoadmapChangeError);
        expect(JSON.stringify([shape(), planned()])).toBe(before);
        return `${(err as RoadmapChangeError).index}: ${(err as Error).message}`;
      }
      throw new Error("was not refused");
    };
    store.recordEvidence(id("Vectors"), { kind: "explain", score: 0.5, grader: "llm" });
    expect(refused([{ op: "remove", concept: id("Vectors") }])).toMatch(/^0: "Vectors" has work recorded on it/);
    // A studied concept can still be renamed and moved.
    expect(store.changeRoadmap(goal.id, [{ op: "edit", concept: id("Vectors"), title: "Vectors, again" }], { dryRun: true })).toEqual(['Rename "Vectors" to "Vectors, again"']);
    expect(JSON.stringify([shape(), planned()])).toBe(before); // a dry run keeps nothing
    // Order: nothing before what it needs, whichever of the two was moved.
    expect(refused([{ op: "move", concept: id("Eigenvalues"), milestone: mid("Foundations"), after: null }])).toMatch(/^0: "Eigenvalues" would come before "Matrices", which it needs first/);
    expect(refused([{ op: "edit", concept: id("Vectors"), prereqs: [id("The SVD")] }])).toMatch(/cycle/);
    // The first good change of a set isn't kept when a later one fails.
    expect(refused([{ op: "edit", concept: id("Matrices"), estHours: 9 }, { op: "remove", concept: "nothing" }])).toMatch(/^1: There is no concept "nothing"/);
    expect(refused([{ op: "edit", concept: id("Matrices"), title: "Vectors" }])).toMatch(/already has a concept called "Vectors"/);
    expect(refused([{ op: "addMilestone", key: "m", title: "Empty", checkpoint: "Nothing to check" }])).toMatch(/has no concepts/);
    expect(refused([{ op: "remove", concept: id("Matrices") }, { op: "remove", concept: id("The SVD") }])).toMatch(/between 3 and 60 concepts/);
    expect(refused([{ op: "add", key: "x", title: "X", masteryCriteria: "Do the thing", estHours: 2, milestone: mid("Spectral") }])).toMatch(/title must be 2 to 120/);
    // A concept with a roadmap of its own is known when that roadmap is done, not by a mark here.
    store.createSubgoal(id("The SVD"), null);
    expect(refused([{ op: "known", concept: id("The SVD") }])).toMatch(/has a roadmap of its own/);
    expect(refused([{ op: "remove", concept: id("The SVD") }])).toMatch(/has a roadmap of its own/);
    // One another goal studies as its own stays.
    const other = store.createGoal({ ...GOAL, statement: "Another goal" });
    const theirs = store.addConcept(other.id, { title: "Matrices, briefly", pack: "math", masteryCriteria: "m" });
    store.linkSameAs(theirs, id("Matrices"));
    expect(refused([{ op: "remove", concept: id("Matrices") }])).toMatch(/Another goal studies "Matrices"/);
    // Studied once, in another goal: linking doesn't open a way round the work check, and follows no further than proposed.
    const elsewhere = store.addConcept(other.id, { title: "Vectors, there", pack: "math", masteryCriteria: "v" });
    expect(refused([{ op: "sameAs", concept: id("Vectors"), other: elsewhere }, { op: "remove", concept: id("Vectors") }])).toMatch(/^1: "Vectors" is studied in another goal, so it can't be removed here/);
    expect(refused([{ op: "sameAs", concept: id("Eigenvalues"), other: theirs }])).toMatch(/"Matrices, briefly" is itself studied in another goal now/);
    expect(refused([{ op: "studyHere", concept: id("Eigenvalues") }])).toMatch(/already studied here/);
    expect(store.changeRoadmap(goal.id, [{ op: "sameAs", concept: id("Vectors"), other: elsewhere }], { dryRun: true })[0]).toMatch(/^Study "Vectors" once, in "Another goal", where it is "Vectors, there"/);
    expect(store.db.all("SELECT 1 FROM evidence WHERE concept_id = ?", id("Vectors"))).toHaveLength(1); // the dry run moved nothing
  });

  it("drops a lesson prepared from the roadmap as it was, and additions proposed for a higher target", () => {
    store.db.run("INSERT INTO plan_extensions (goal_id, status, target_level, body, created_at) VALUES (?, 'draft', 'expert', '{}', ?)", goal.id, clock.toISOString());
    store.db.run("INSERT INTO sessions (id, goal_id, status, inputs_hash, blueprint, created_at) VALUES ('s1', ?, 'ready', 'h', '{}', ?)", goal.id, clock.toISOString());
    store.changeRoadmap(goal.id, [{ op: "edit", concept: id("Matrices"), estHours: 4 }]);
    expect(store.db.get<{ status: string }>("SELECT status FROM sessions WHERE id = 's1'")!.status).toBe("discarded");
    expect(store.db.get<{ status: string }>("SELECT status FROM plan_extensions WHERE goal_id = ?", goal.id)!.status).toBe("discarded");
  });
});
