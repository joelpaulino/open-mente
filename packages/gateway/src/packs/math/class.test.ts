import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { statePath } from "../../state/db.ts";
import { Store } from "../../state/store.ts";
import { hasProgramming } from "./pack.ts";

let home: string;
let store: Store;
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "om-class-"));
  store = new Store(statePath(home));
  store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [] });
});
afterAll(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

const goal = (statement: string) => store.createGoal({ kind: "competence", statement, weeklyHours: 2, targetLevel: "working", mode: "relaxed", language: "en" });
const concept = { title: "Root finding", masteryCriteria: "Finds roots by bisection." };

describe("whether a math class has programming in it, from what the class says of itself (CK6, CK7)", () => {
  it("is read from its syllabus", () => {
    const g = goal("Numerical analysis");
    expect(hasProgramming(g, concept, store.classSays(g.id))).toBe(false);
    store.setSource(g.id, "syllabus", "MATH 340 syllabus", "Weekly labs: implement each method in Python and compare its error with the theory.");
    expect(hasProgramming(g, concept, store.classSays(g.id))).toBe(true);
  });
  it("is read from its roadmap: a concept taught as programming, or one that says so", () => {
    const g = goal("Discrete mathematics");
    store.addConcept(g.id, { title: "Graphs and trees", pack: "math", masteryCriteria: "Counts paths." });
    expect(hasProgramming(g, concept, store.classSays(g.id))).toBe(false);
    store.addConcept(g.id, { title: "Recursion", pack: "programming", masteryCriteria: "Writes recursive functions." });
    expect(hasProgramming(g, concept, store.classSays(g.id))).toBe(true);
  });
  it("isn't read into a syllabus that only speaks of linear programming or an IB program", () => {
    const g = goal("Optimisation");
    store.setSource(g.id, "syllabus", "Course outline", "Linear programming, the simplex method, duality. Part of the IB program.");
    store.addConcept(g.id, { title: "Dynamic programming", pack: "math", masteryCriteria: "Sets up a recurrence." });
    expect(hasProgramming(g, concept, store.classSays(g.id))).toBe(false);
  });
});
