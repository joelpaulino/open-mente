import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { Model } from "@openclaw/ai";
import type { ModelTarget, StreamEvent, Streamer } from "../models/runtime.ts";
import { resolveProvider } from "../models/providers.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store, type GoalInput } from "../state/store.ts";
import { DraftSchema, extractJson, orderedConcepts, validateDraft, type Draft } from "./draft.ts";
import { generatePlan, PlannerError } from "./planner.ts";
import { ExtensionSchema, headroom, validateExtension } from "./extend.ts";
import { plannerUserPrompt } from "./prompt.ts";
import { buildBlueprint } from "../session/blueprint.ts";
import { evidenceMastery, topicsAbove } from "../standing/view.ts";
import { timeFit } from "./timefit.ts";

const DRAFT: Draft = DraftSchema.parse({
  summary: "Vectors first, then matrices, then eigen-things, ending with SVD.",
  capstone: { description: "Implement PCA from scratch and explain each step.", rubric: ["Correct SVD", "Clear explanation"] },
  concepts: [
    { key: "eigen", title: "Eigenvalues", masteryCriteria: "Find eigenpairs of 3x3 matrices", estHours: 6, pack: "math", prereqs: ["matrices"] },
    { key: "vectors", title: "Vectors", masteryCriteria: "Add, scale, dot product", estHours: 3, pack: "math" },
    { key: "matrices", title: "Matrices", masteryCriteria: "Multiply and invert", estHours: 5, pack: "math", prereqs: ["vectors"] },
  ],
  milestones: [
    { title: "Foundations", conceptKeys: ["vectors", "matrices"], checkpoint: "Compute with vectors and matrices" },
    { title: "Spectral", conceptKeys: ["eigen"], checkpoint: "Find and interpret eigenpairs" },
  ],
});

const GOAL: GoalInput = {
  kind: "competence",
  statement: "Become competent at linear algebra",
  weeklyHours: 6,
  targetLevel: "proficient",
  mode: "strict",
  language: "en",
};

describe("draft validation", () => {
  it("accepts a sound draft and orders prerequisites first", () => {
    expect(validateDraft(DRAFT)).toEqual([]);
    expect(orderedConcepts(DRAFT).map((c) => c.key)).toEqual(["vectors", "matrices", "eigen"]);
  });

  it("reports unknown, self and cyclic prerequisites", () => {
    const bad = structuredClone(DRAFT);
    bad.concepts[1]!.prereqs = ["eigen"]; // vectors needs eigen → cycle
    bad.concepts[0]!.prereqs.push("nope");
    const problems = validateDraft(bad);
    expect(problems.some((p) => p.includes('"nope"'))).toBe(true);
    expect(problems.some((p) => p.startsWith("Prerequisites form a cycle"))).toBe(true);
  });

  it("reports milestone coverage and ordering problems", () => {
    const bad = structuredClone(DRAFT);
    bad.milestones = [
      { title: "A", conceptKeys: ["eigen", "vectors"], checkpoint: "x x x x x" },
      { title: "B", conceptKeys: ["vectors"], checkpoint: "y y y y y" },
    ];
    const problems = validateDraft(bad);
    expect(problems).toContain('Concept "vectors" appears in more than one milestone.');
    expect(problems).toContain('Concept "matrices" is not in any milestone.');
  });

  it("parses leniently: coerces numbers, defaults unknown packs, normalizes keys", () => {
    const d = DraftSchema.parse({
      ...DRAFT,
      concepts: DRAFT.concepts.map((c, i) => (i === 0 ? { ...c, key: "Eigen", estHours: "6", pack: "astrology", extra: 1 } : c)),
      milestones: [{ ...DRAFT.milestones[0]!, conceptKeys: ["vectors", "matrices"] }, { ...DRAFT.milestones[1]!, conceptKeys: ["eigen"] }],
    });
    expect(d.concepts[0]).toMatchObject({ key: "eigen", estHours: 6, pack: "general" });
  });
});

const EXTENSION = ExtensionSchema.parse({
  summary: "Proofs and abstract vector spaces, on top of the computational core.",
  concepts: [
    { key: "spaces", title: "Abstract vector spaces", masteryCriteria: "Prove a set is a subspace", estHours: 6, pack: "math", prereqs: ["matrices"] },
    { key: "svd", title: "Singular value decomposition", masteryCriteria: "Derive and apply the SVD", estHours: 8, pack: "math", prereqs: ["eigen", "spaces"] },
  ],
  milestones: [{ title: "Beyond computation", conceptKeys: ["spaces", "svd"], checkpoint: "Prove and apply SVD facts" }],
  capstone: { description: "Prove the spectral theorem and use the SVD for PCA.", rubric: ["Correct proof", "Working PCA"] },
});

describe("extension validation (G2)", () => {
  it("accepts additions that build on existing concepts", () => {
    expect(validateExtension(DRAFT, EXTENSION)).toEqual([]);
  });

  it("rejects reused keys or titles, existing concepts in new milestones, and unknown prerequisites", () => {
    const bad = structuredClone(EXTENSION);
    bad.concepts[0]!.key = "vectors";
    bad.concepts[1]!.title = "Eigenvalues";
    const problems = validateExtension(DRAFT, bad);
    expect(problems.some((p) => p.includes('"vectors" is already a concept'))).toBe(true);
    expect(problems.some((p) => p.includes('"Eigenvalues" is already in the roadmap'))).toBe(true);

    const bad2 = structuredClone(EXTENSION);
    bad2.milestones[0]!.conceptKeys.push("eigen");
    expect(validateExtension(DRAFT, bad2).some((p) => p.includes("an existing concept"))).toBe(true);

    const bad3 = structuredClone(EXTENSION);
    bad3.concepts[1]!.prereqs = ["nope"];
    expect(validateExtension(DRAFT, bad3).some((p) => p.includes('"nope"'))).toBe(true);
  });

  it("rejects a title twice within the additions, and a roadmap too full to extend", () => {
    const dup = structuredClone(EXTENSION);
    dup.concepts[1]!.title = "abstract vector spaces";
    expect(validateExtension(DRAFT, dup).some((p) => p.includes("appears twice"))).toBe(true);
    expect(headroom(DRAFT)).toEqual({ concepts: 57, milestones: 14 });
    const full = { ...DRAFT, concepts: Array.from({ length: 58 }, (_, i) => ({ ...DRAFT.concepts[1]!, key: `c${i}`, title: `C${i}`, prereqs: [] })) };
    expect(headroom(full)).toBeNull();
  });
});

describe("extractJson", () => {
  it("handles fenced blocks, bare objects and thinking tags", () => {
    expect(extractJson('Here:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('<think>{"no":1}</think> Sure! {"a":2} thanks')).toEqual({ a: 2 });
    expect(() => extractJson("no json here")).toThrow(/no JSON/);
    expect(() => extractJson("```json\n{bad}\n```")).toThrow(/doesn't parse/);
  });
});

describe("time fit", () => {
  const today = new Date("2026-12-01T12:00:00Z");
  it("projects a finish date without a deadline", () => {
    const tf = timeFit({ studyHours: 48, weeklyHours: 6, deadline: null, profileWeeklyHours: 6, today });
    expect(tf).toMatchObject({ totalHours: 60, weeks: 10, fit: "no_deadline", overcommitted: false });
    expect(tf.projectedFinish).toBe("2027-02-09");
  });
  it("classifies on track, tight and infeasible, and flags overcommitment", () => {
    const fit = (studyHours: number) => timeFit({ studyHours, weeklyHours: 6, deadline: "2027-02-09", profileWeeklyHours: 4, today }).fit;
    expect(fit(30)).toBe("on_track");
    expect(fit(46)).toBe("tight");
    expect(fit(80)).toBe("infeasible");
    const tf = timeFit({ studyHours: 80, weeklyHours: 6, deadline: "2027-02-09", profileWeeklyHours: 4, today });
    expect(tf.requiredWeeklyHours).toBeGreaterThan(6);
    expect(tf.overcommitted).toBe(true);
  });
});

describe("planner prompt", () => {
  it("includes sources as authoritative anchors and learner feedback", () => {
    const goal = { ...GOAL, id: "g", learnerId: "l", slug: "g", kind: "course" as const, why: null, deadline: "2027-05-14", selfEstimate: null, selfEstimateNote: null, targetNote: null, integrity: "feedback" as const, status: "active" as const, createdAt: "", updatedAt: "" };
    const p = plannerUserPrompt({ goal, profile: null, sources: [{ kind: "syllabus", title: "Course syllabus", text: "Unit 1: Renaissance" }], feedback: "fewer concepts" });
    expect(p).toContain("If a syllabus is given it is authoritative");
    expect(p).toContain("Unit 1: Renaissance");
    expect(p).toContain("asked for these changes: fewer concepts");
    const fromNotes = plannerUserPrompt({ goal: { ...goal, kind: "competence" }, profile: null, sources: [{ kind: "notes", title: "Your document", text: "Chapter 1: Vectors" }] });
    expect(fromNotes).toContain("a document of their own to build from");
    expect(fromNotes).toContain("Chapter 1: Vectors");
  });
});

/** A streamer that answers each successive call with the next scripted reply. */
function scripted(replies: string[]): Streamer & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    streamSimple: (_model: Model, ctx) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        const content = ctx.messages[0]!.content;
        calls.push(typeof content === "string" ? content : "");
        yield { type: "thinking_start" };
        yield { type: "text_delta", delta: replies[calls.length - 1] ?? "{}" };
        yield { type: "done", reason: "stop" };
      })(),
  };
}

const resolve = async (): Promise<ModelTarget> => ({ provider: resolveProvider("ollama")!, modelId: "test", apiKey: "local" });

describe("generatePlan", () => {
  const goal = { ...GOAL, id: "g", learnerId: "l", slug: "g", why: null, deadline: null, selfEstimate: null, selfEstimateNote: null, targetNote: null, integrity: "feedback" as const, status: "active" as const, createdAt: "", updatedAt: "" };
  const config = ConfigSchema.parse({ models: { primary: "ollama/test" } });

  it("returns a validated draft with time fit", async () => {
    const stages: string[] = [];
    const r = await generatePlan({
      streamer: scripted(["```json\n" + JSON.stringify(DRAFT) + "\n```"]),
      config,
      goal,
      profile: null,
      sources: [],
      resolve,
      onProgress: (p) => stages.push(p.stage),
    });
    expect(r.attempts).toBe(1);
    expect(r.draft.concepts).toHaveLength(3);
    expect(r.timeFit.studyHours).toBe(14);
    expect(stages).toContain("thinking");
    expect(stages.at(-1)).toBe("checking");
  });

  it("is told what the learner's other goals contain, and its 'same as' marks are settled by code (D93)", async () => {
    const others = [
      { code: "S1", conceptId: "c-vectors", title: "Review: vectors and dot products", goal: "Understand sequence transduction", standing: "in progress, 40%" },
      { code: "S2", conceptId: "c-nets", title: "A neural network as a function", goal: "Understand sequence transduction", standing: "not started" },
    ];
    const marked = structuredClone(DRAFT) as Draft & { concepts: { sameAs?: unknown }[] };
    marked.concepts[1]!.sameAs = "s1"; // vectors: a real code, whatever its case
    marked.concepts[2]!.sameAs = "S9"; // matrices: a code that was never given
    const streamer = scripted(["```json\n" + JSON.stringify(marked) + "\n```"]);
    const r = await generatePlan({ streamer, config, goal, profile: null, sources: [], resolve, others });
    expect(streamer.calls[0]).toContain('In the goal "Understand sequence transduction":\nS1: "Review: vectors and dot products"; in progress, 40%');
    expect(streamer.calls[0]).toContain("A concept is studied once.");
    const by = new Map(r.draft.concepts.map((c) => [c.key, c.sameAs ?? null]));
    expect(by.get("vectors")).toEqual({ conceptId: "c-vectors", title: "Review: vectors and dot products", goal: "Understand sequence transduction" });
    expect(by.get("matrices")).toBeNull();
    expect(by.get("eigen")).toBeNull();
    // What is studied in the other goal takes its hours there: 14 h less the 3 h of vectors.
    expect(r.timeFit.studyHours).toBe(11);
    // With nothing to point at, nothing is said about it and no mark survives.
    const alone = scripted(["```json\n" + JSON.stringify(marked) + "\n```"]);
    const plain = await generatePlan({ streamer: alone, config, goal, profile: null, sources: [], resolve });
    expect(alone.calls[0]).not.toContain("studied once");
    expect(plain.draft.concepts.every((c) => !c.sameAs)).toBe(true);
    // A mark written out in full by the model (not a code from the list) isn't taken, and one concept there is one here.
    const forged = structuredClone(DRAFT) as Draft & { concepts: { sameAs?: unknown }[] };
    forged.concepts[0]!.sameAs = { conceptId: "c-nets", title: "x", goal: "y" };
    forged.concepts[1]!.sameAs = "S1";
    forged.concepts[2]!.sameAs = "S1";
    const again = await generatePlan({ streamer: scripted(["```json\n" + JSON.stringify(forged) + "\n```"]), config, goal, profile: null, sources: [], resolve, others });
    expect(again.draft.concepts.filter((c) => c.sameAs).map((c) => c.key)).toEqual(["vectors"]);
    // An extension is never another goal's.
    const ext = ExtensionSchema.shape.concepts.parse([{ ...forged.concepts[1], sameAs: "S1" }]);
    expect(ext[0]!.sameAs).toBeNull();
  });

  it("feeds problems back to the model and accepts the repaired draft", async () => {
    const broken = structuredClone(DRAFT);
    broken.concepts[0]!.prereqs = ["missing"];
    const s = scripted([JSON.stringify(broken), JSON.stringify(DRAFT)]);
    const r = await generatePlan({ streamer: s, config, goal, profile: null, sources: [], resolve });
    expect(r.attempts).toBe(2);
    expect(s.calls[1]).toContain('prerequisite "missing", which is not a concept key');
  });

  it("gives up with the remaining problems after the repair budget", async () => {
    const err = await generatePlan({ streamer: scripted(["nope", "nope", "nope"]), config, goal, profile: null, sources: [], resolve }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlannerError);
    expect((err as PlannerError).problems[0]).toMatch(/no JSON/);
  });
});

describe("plan API and approval", () => {
  let home: string;
  let store: Store;
  let server: Server;
  let base: string;
  let replies: string[];

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "om-plan-"));
    await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
    store = new Store(statePath(home));
    store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 360 }] });
    replies = [JSON.stringify(DRAFT)];
    const streamer = scripted(replies);
    server = createGateway({ home, store, streamer });
    base = `http://127.0.0.1:${await listen(server, 0)}`;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    store.close();
    await rm(home, { recursive: true, force: true });
  });

  const post = (path: string, body: unknown, method = "POST") =>
    fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("generates a draft over SSE, approves it into concepts and milestones, and renders PLAN.md", async () => {
    const goal = store.createGoal(GOAL);
    const sse = await (await post(`/api/goals/${goal.slug}/plan`, {})).text();
    expect(sse).toContain("event: progress");
    const done = /event: done\ndata: (.*)\n/.exec(sse);
    expect(done).not.toBeNull();
    const { plan } = JSON.parse(done![1]!);
    expect(plan.status).toBe("draft");

    const current = await (await fetch(`${base}/api/goals/${goal.slug}/plan`)).json();
    expect(current.plan.id).toBe(plan.id);

    // Rejected over the wire: put aside, nothing approved, the plan file no longer says a draft is waiting; then built again.
    expect((await post(`/api/goals/${goal.slug}/plan/${plan.id}/reject`, {})).status).toBe(200);
    expect((await (await fetch(`${base}/api/goals/${goal.slug}/plan`)).json()).plan ?? null).toBeNull();
    expect(store.concepts(goal.id)).toHaveLength(0);
    expect((await post(`/api/goals/${goal.slug}/plan/${plan.id}/reject`, {})).status).toBe(409);
    expect((await post(`/api/goals/${goal.slug}/plan/${plan.id}/approve`, {})).status).toBe(409);
    store.db.run("UPDATE plans SET status = 'draft' WHERE id = ?", plan.id);

    const approved = await post(`/api/goals/${goal.slug}/plan/${plan.id}/approve`, {});
    expect(approved.status).toBe(200);
    const concepts = store.concepts(goal.id);
    expect(concepts.map((c) => c.title)).toEqual(["Vectors", "Matrices", "Eigenvalues"]);
    expect(concepts[0]!.status).toBe("ready");
    expect(store.milestones(goal.id).map((m) => m.title)).toEqual(["Foundations", "Spectral"]);

    const md = await readFile(join(home, "workspace", "goals", goal.slug, "PLAN.md"), "utf8");
    expect(md).toContain("## Milestone 1: Foundations");
    expect(md).toContain("**Checkpoint:** Find and interpret eigenpairs");
    expect(md).toContain("## Capstone");
    expect(md).toMatch(/About 17\.5 hours in total/);

    // A goal with a roadmap can't be re-planned or re-approved (yet).
    expect((await post(`/api/goals/${goal.slug}/plan`, {})).status).toBe(409);
    expect((await post(`/api/goals/${goal.slug}/plan/${plan.id}/approve`, {})).status).toBe(409);
  });

  it("approving a roadmap links what was planned as the same as another goal's concept, if that concept is still there (D93)", () => {
    const first = store.createGoal({ ...GOAL, statement: "The first goal" });
    const theirs = store.addConcept(first.id, { title: "Review: vectors and dot products", pack: "math", masteryCriteria: "x" });
    store.recordEvidence(theirs, { kind: "explain", score: 0.4, grader: "llm" });
    const goal = store.createGoal(GOAL);
    const draft = structuredClone(DRAFT);
    draft.concepts.find((c) => c.key === "vectors")!.sameAs = { conceptId: theirs, title: "Review: vectors and dot products", goal: "The first goal" };
    draft.concepts.find((c) => c.key === "eigen")!.sameAs = { conceptId: "gone", title: "Deleted since", goal: "A goal that was deleted" };
    const plan = store.saveDraftPlan(goal.id, { draft, timeFit: timeFit({ studyHours: 11, weeklyHours: 6, deadline: null, profileWeeklyHours: 6 }), model: "ollama/test", attempts: 1 });
    // The draft's time fit leaves out what is studied elsewhere: 14 h less the 3 h and the 6 h marked.
    expect(store.currentPlan(goal.id)!.plan.timeFit.studyHours).toBe(5);
    store.approvePlan(goal.id, plan.id);
    const made = store.concepts(goal.id);
    const vectors = made.find((c) => c.title === "Vectors")!;
    expect(vectors.sameAs).toMatchObject({ conceptId: theirs, goalSlug: first.slug });
    expect(vectors.status).toBe("in_progress");
    expect(vectors.mastery.estimate).toBeCloseTo(0.4, 5);
    // The one whose concept is gone is an ordinary concept of this goal, hours and all.
    expect(made.find((c) => c.title === "Eigenvalues")!.sameAs).toBeUndefined();
    expect(store.currentPlan(goal.id)!.plan.timeFit.studyHours).toBe(11);
    // Its lessons start with what is its own.
    expect(buildBlueprint(store, goal.id, new Date()).focus ?? null).toBeNull(); // strict: matrices waits for vectors, studied in the first goal
  });

  it("rejects a draft: it is put aside and the goal has no roadmap to review; an approved roadmap can't be rejected", () => {
    const goal = store.createGoal(GOAL);
    const plan = store.saveDraftPlan(goal.id, { draft: DRAFT, timeFit: timeFit({ studyHours: 14, weeklyHours: 6, deadline: null, profileWeeklyHours: 6 }), model: "ollama/test", attempts: 1 });
    expect(() => store.rejectDraft(goal.id, plan.id + 99)).toThrow(/not found/i);
    store.rejectDraft(goal.id, plan.id);
    expect(store.currentPlan(goal.id)).toBeUndefined();
    expect(store.concepts(goal.id)).toHaveLength(0);
    expect(() => store.rejectDraft(goal.id, plan.id)).toThrow(/Only a draft/);
    const next = store.saveDraftPlan(goal.id, { draft: DRAFT, timeFit: timeFit({ studyHours: 14, weeklyHours: 6, deadline: null, profileWeeklyHours: 6 }), model: "ollama/test", attempts: 1 });
    store.approvePlan(goal.id, next.id);
    expect(() => store.rejectDraft(goal.id, next.id)).toThrow(/Only a draft/);
  });

  it("raises the target of a started goal: proposes additions, then appends them and keeps history (G2)", async () => {
    const goal = store.createGoal(GOAL);
    const plan = store.saveDraftPlan(goal.id, { draft: DRAFT, timeFit: timeFit({ studyHours: 14, weeklyHours: 6, deadline: null, profileWeeklyHours: 6 }), model: "ollama/test", attempts: 1 });
    store.approvePlan(goal.id, plan.id);
    const vectors = store.concepts(goal.id).find((c) => c.title === "Vectors")!;
    store.recordEvidence(vectors.id, { kind: "problem", score: 1, grader: "deterministic" });

    // Only a higher target.
    expect((await post(`/api/goals/${goal.slug}/plan/extend`, { targetLevel: "working" })).status).toBe(400);

    replies.splice(0, replies.length, JSON.stringify(EXTENSION), JSON.stringify(EXTENSION));
    // A proposal can be discarded; nothing changes.
    const first = JSON.parse(/event: done\ndata: (.*)\n/.exec(await (await post(`/api/goals/${goal.slug}/plan/extend`, { targetLevel: "expert" })).text())![1]!).extension;
    expect((await post(`/api/goals/${goal.slug}/plan/extend/${first.id}`, {}, "DELETE")).status).toBe(200);
    expect((await (await fetch(`${base}/api/goals/${goal.slug}`)).json()).extension).toBeNull();
    expect((await post(`/api/goals/${goal.slug}/plan/extend/${first.id}/approve`, {})).status).toBe(409);

    const sse = await (await post(`/api/goals/${goal.slug}/plan/extend`, { targetLevel: "expert", targetNote: "prove things" })).text();
    const { extension } = JSON.parse(/event: done\ndata: (.*)\n/.exec(sse)![1]!);
    expect(extension).toMatchObject({ status: "draft", targetLevel: "expert", addedHours: 14 });
    // Nothing changes until it's approved.
    const pending = await (await fetch(`${base}/api/goals/${goal.slug}`)).json();
    expect(pending.extension.id).toBe(extension.id);
    expect(pending.goal.targetLevel).toBe("proficient");
    expect(store.concepts(goal.id)).toHaveLength(3);

    expect((await post(`/api/goals/${goal.slug}/plan/extend/${extension.id}/approve`, {})).status).toBe(200);
    const concepts = store.concepts(goal.id);
    expect(concepts.map((c) => c.title)).toEqual(["Vectors", "Matrices", "Eigenvalues", "Abstract vector spaces", "Singular value decomposition"]);
    expect(concepts[0]!.id).toBe(vectors.id);
    expect(concepts[0]!.mastery.evidenceCount).toBe(1);
    expect(store.milestones(goal.id).map((m) => m.title)).toEqual(["Foundations", "Spectral", "Beyond computation"]);
    expect(store.getGoal(goal.id)).toMatchObject({ targetLevel: "expert", targetNote: "prove things" });
    const merged = store.currentPlan(goal.id)!.plan;
    expect(merged.draft.concepts).toHaveLength(5);
    expect(merged.draft.capstone.description).toContain("spectral theorem");
    expect(merged.timeFit.studyHours).toBe(28);
    // SVD needs Eigenvalues (existing) and Abstract vector spaces (new).
    const svd = concepts.find((c) => c.title === "Singular value decomposition")!;
    expect(svd.status).toBe("locked");
    const summary = await (await fetch(`${base}/api/goals/${goal.slug}`)).json();
    expect(summary.extension).toBeNull();
    expect(store.journal(goal.id).some((j) => j.text.startsWith("Target raised from proficient to expert"))).toBe(true);
    expect(await readFile(join(home, "workspace", "goals", goal.slug, "PLAN.md"), "utf8")).toContain("Beyond computation");
    expect((await post(`/api/goals/${goal.slug}/plan/extend`, { targetLevel: "expert" })).status).toBe(400); // already expert
  });

  it("lowers the target: suggests what the lower level doesn't need, then makes it optional, keeping it (G2b)", async () => {
    const goal = store.createGoal(GOAL);
    const plan = store.saveDraftPlan(goal.id, { draft: DRAFT, timeFit: timeFit({ studyHours: 14, weeklyHours: 6, deadline: null, profileWeeklyHours: 6 }), model: "ollama/test", attempts: 1 });
    store.approvePlan(goal.id, plan.id);
    const byTitle = (t: string) => store.concepts(goal.id).find((c) => c.title === t)!;
    store.recordEvidence(byTitle("Eigenvalues").id, { kind: "problem", score: 0.5, grader: "deterministic" });

    expect((await post(`/api/goals/${goal.slug}/plan/lower`, { targetLevel: "expert" })).status).toBe(400);
    // Vectors (1) is suggested too, but Matrices still needs it, so code drops it.
    // Scripted replies go by call number: the suggestion, then the later raise.
    replies.splice(0, replies.length, JSON.stringify({ summary: "Working level stops before eigen-things.", beyond: [{ n: 3, reason: "beyond working" }, { n: 1 }] }), JSON.stringify(EXTENSION));
    const suggestion = await (await post(`/api/goals/${goal.slug}/plan/lower`, { targetLevel: "working" })).json();
    expect(suggestion.beyond.map((b: { title: string }) => b.title)).toEqual(["Eigenvalues"]);
    expect(store.getGoal(goal.id).targetLevel).toBe("proficient"); // nothing changes yet

    // A required concept can't build on an optional one.
    const bad = await post(`/api/goals/${goal.slug}/plan/lower/apply`, { targetLevel: "working", conceptIds: [byTitle("Vectors").id] });
    expect(bad.status).toBe(400);
    expect((await bad.json()).message).toContain('needed by "Matrices"');

    const all = store.concepts(goal.id).map((c) => c.id);
    expect((await (await post(`/api/goals/${goal.slug}/plan/lower/apply`, { targetLevel: "working", conceptIds: all })).json()).message).toContain("at least one concept required");

    expect((await post(`/api/goals/${goal.slug}/plan/lower/apply`, { targetLevel: "working", targetNote: null, conceptIds: [byTitle("Eigenvalues").id] })).status).toBe(200);
    // A milestone whose required concepts are all mastered passes; when raising makes Eigenvalues required, it opens again.
    const spectral = store.milestones(goal.id).find((m) => m.title === "Spectral")!;
    store.db.run("UPDATE milestones SET passed_at = ? WHERE id = ?", "2026-12-01T00:00:00Z", spectral.id);
    const eigen = byTitle("Eigenvalues");
    expect(eigen).toMatchObject({ optional: true });
    expect(eigen.mastery.evidenceCount).toBe(1);
    expect(store.getGoal(goal.id).targetLevel).toBe("working");
    expect(store.currentPlan(goal.id)!.plan.timeFit.studyHours).toBe(8);
    expect(await readFile(join(home, "workspace", "goals", goal.slug, "PLAN.md"), "utf8")).toContain("plus 1 optional, beyond your target");
    const summary = await (await fetch(`${base}/api/goals/${goal.slug}`)).json();
    expect(summary.concepts.find((c: { title: string }) => c.title === "Eigenvalues").optional).toBe(true);

    // Raising the target again makes it required again.
    const { extension } = JSON.parse(/event: done\ndata: (.*)\n/.exec(await (await post(`/api/goals/${goal.slug}/plan/extend`, { targetLevel: "expert" })).text())![1]!);
    await post(`/api/goals/${goal.slug}/plan/extend/${extension.id}/approve`, {});
    expect(byTitle("Eigenvalues").optional).toBe(false);
    expect(store.milestones(goal.id).find((m) => m.title === "Spectral")!.passedAt).toBeNull();
    expect(store.journal(goal.id).some((j) => j.text.includes("1 optional concept is required again"))).toBe(true);
  });

  it("breaks a concept down into a sub-goal whose roadmap carries the concept's progress (H2)", async () => {
    const goal = store.createGoal({ ...GOAL, mode: "relaxed" });
    const plan = store.saveDraftPlan(goal.id, { draft: DRAFT, timeFit: timeFit({ studyHours: 14, weeklyHours: 6, deadline: null, profileWeeklyHours: 6 }), model: "ollama/test", attempts: 1 });
    store.approvePlan(goal.id, plan.id);
    const of = (t: string) => store.concepts(goal.id).find((c) => c.title === t)!;

    const res = await post(`/api/concepts/${of("Matrices").id}/subgoal`, { context: "Lean on NumPy" });
    expect(res.status).toBe(201);
    const sub = (await res.json()) as { goal: { id: string; slug: string; statement: string; context: string; mode: string; targetNote: string }; ancestors: { statement: string }[] };
    expect(sub.goal).toMatchObject({ statement: "Matrices", context: "Lean on NumPy", mode: "relaxed", targetNote: "Multiply and invert" });
    expect(sub.ancestors.map((a) => a.statement)).toEqual([GOAL.statement]);
    expect((await post(`/api/concepts/${of("Matrices").id}/subgoal`, {})).status).toBe(409); // one per concept
    // Not planned yet: the concept waits as before, and shows where it's studied.
    expect(of("Matrices")).toMatchObject({ status: "locked", subgoal: { statement: "Matrices", planned: false, total: 0 } });
    // The parent now has something that can't be rebuilt away, and can't be studied in its own sessions.
    expect(store.hasProgress(goal.id)).toBe(true);

    // The sub-goal gets its own roadmap (two concepts, 9 hours).
    const subDraft = DraftSchema.parse({
      summary: "Matrix arithmetic, then inverses and what they mean.",
      capstone: { description: "Solve a system three ways.", rubric: ["Correct", "Explained"] },
      concepts: [
        { key: "mult", title: "Matrix multiplication", masteryCriteria: "Multiply matrices", estHours: 4, pack: "math" },
        { key: "inv", title: "Inverses", masteryCriteria: "Invert 2x2 and 3x3", estHours: 5, pack: "math", prereqs: ["mult"] },
        { key: "apps", title: "Systems as matrices", masteryCriteria: "Write a system as Ax = b", estHours: 3, pack: "math", prereqs: ["mult"] },
      ],
      milestones: [{ title: "Matrices", conceptKeys: ["mult", "inv", "apps"], checkpoint: "Multiply, invert, solve" }],
    });
    const sp = store.saveDraftPlan(sub.goal.id, { draft: subDraft, timeFit: timeFit({ studyHours: 12, weeklyHours: 6, deadline: null, profileWeeklyHours: 6 }), model: "ollama/test", attempts: 1 });
    store.approvePlan(sub.goal.id, sp.id);
    expect(of("Matrices").subgoal).toMatchObject({ planned: true, mastered: 0, total: 3 });
    // The parent's time counts the sub-goal's hours (12) in place of the concept's estimate (5): 3 + 12 + 6.
    expect(store.currentPlan(goal.id)!.plan.timeFit.studyHours).toBe(21);

    // Progress rolls up: in progress with some mastered, mastered when all are; then what builds on it opens.
    const master = (id: string) => {
      for (let i = 0; i < 4; i++) store.recordEvidence(id, { kind: "problem", score: 1, grader: "deterministic" });
    };
    master(of("Vectors").id);
    const subConcepts = store.concepts(sub.goal.id);
    master(subConcepts[0]!.id);
    expect(of("Matrices").status).toBe("in_progress");
    expect(of("Eigenvalues").status).toBe("locked");
    // The frontier is inside the sub-goal: the parent's own sessions don't skip ahead, and the sub-goal's teach it.
    expect(buildBlueprint(store, goal.id, new Date()).focus).toBeNull();
    expect(buildBlueprint(store, goal.id, new Date(), of("Matrices").id).focus).toBeNull(); // not studied here
    expect(buildBlueprint(store, sub.goal.id, new Date()).focus?.title).toBe("Inverses");
    // Standing reads the same roll-up (H4): the topic isn't proven by its own (absent) evidence, but by its roadmap's.
    expect(evidenceMastery(store, new Date())(of("Matrices").id)).toBe(false);
    for (const c of subConcepts.slice(1)) master(c.id);
    expect(evidenceMastery(store, new Date())(of("Matrices").id)).toBe(true);
    // A topic and its roadmap's concepts are one piece of work: standing, exams and connections count them once.
    expect(topicsAbove(store)(subConcepts[0]!.id)).toEqual([of("Matrices").id]);
    expect(topicsAbove(store)(of("Vectors").id)).toEqual([]);
    expect(of("Matrices")).toMatchObject({ status: "mastered", subgoal: { mastered: 3, total: 3 } });
    expect(of("Eigenvalues").status).toBe("ready");

    // A mastered concept doesn't get a roadmap of its own.
    expect(() => store.createSubgoal(of("Vectors").id, null)).toThrow(/mastered/);
    // Nesting stops at three levels below the top goal.
    let at = sub.goal.id;
    let topic = store.addConcept(at, { title: "Level 1 topic", pack: "math", masteryCriteria: "Do it well" });
    for (let depth = 2; depth <= 3; depth++) {
      at = store.createSubgoal(topic, null).id;
      topic = store.addConcept(at, { title: `Level ${depth} topic`, pack: "math", masteryCriteria: "Do it well" });
    }
    expect(() => store.createSubgoal(topic, null)).toThrow(/3 levels/);

    // Deleting the top goal takes its sub-goals with it.
    expect((await post(`/api/goals/${goal.slug}`, {}, "DELETE")).status).toBe(200);
    expect(store.listGoals()).toHaveLength(0);
  });

  it("keeps a big topic out of this goal's sessions until it has a roadmap, or is studied as one concept (H3)", async () => {
    const goal = store.createGoal({ ...GOAL, mode: "relaxed" });
    const draft = structuredClone(DRAFT);
    draft.concepts.find((c) => c.key === "vectors")!.big = true;
    const plan = store.saveDraftPlan(goal.id, { draft, timeFit: timeFit({ studyHours: 14, weeklyHours: 6, deadline: null, profileWeeklyHours: 6 }), model: "ollama/test", attempts: 1 });
    store.approvePlan(goal.id, plan.id);
    const vectors = store.concepts(goal.id).find((c) => c.title === "Vectors")!;
    expect(vectors).toMatchObject({ big: true, status: "ready" });
    // The frontier is a big topic: no session of its own here, and relaxed mode doesn't skip past it.
    expect(buildBlueprint(store, goal.id, new Date()).focus).toBeNull();
    expect(buildBlueprint(store, goal.id, new Date(), vectors.id).focus).toBeNull();
    // "Study it as one concept" turns that off.
    const res = await post(`/api/concepts/${vectors.id}/size`, { big: false });
    expect(res.status).toBe(200);
    expect(buildBlueprint(store, goal.id, new Date()).focus?.title).toBe("Vectors");
  });

  it("strict mode: a milestone made of big topics holds the next one only until they're mastered in their roadmaps (H3)", () => {
    const goal = store.createGoal({ ...GOAL, mode: "strict" });
    const draft = structuredClone(DRAFT);
    for (const c of draft.concepts) if (c.key !== "eigen") c.big = true;
    const plan = store.saveDraftPlan(goal.id, { draft, timeFit: timeFit({ studyHours: 14, weeklyHours: 6, deadline: null, profileWeeklyHours: 6 }), model: "ollama/test", attempts: 1 });
    store.approvePlan(goal.id, plan.id);
    const of = (t: string) => store.concepts(goal.id).find((c) => c.title === t)!;
    const master = (id: string) => {
      for (let i = 0; i < 4; i++) store.recordEvidence(id, { kind: "problem", score: 1, grader: "deterministic" });
    };
    for (const title of ["Vectors", "Matrices"]) {
      const sub = store.createSubgoal(of(title).id, null);
      master(store.addConcept(sub.id, { title: `${title} basics`, pack: "math", masteryCriteria: "Do it well" }));
    }
    expect(of("Matrices").status).toBe("mastered");
    // "Foundations" has nothing its checkpoint could ask: once its topics are mastered, "Spectral" opens.
    expect(of("Eigenvalues")).toMatchObject({ status: "ready", gatedBy: null });
  });

  it("remembers that a big topic is studied as one concept, across a rebuild (H3)", () => {
    const goal = store.createGoal({ ...GOAL, mode: "relaxed" });
    const draft = structuredClone(DRAFT);
    draft.concepts.find((c) => c.key === "vectors")!.big = true;
    const plan = store.saveDraftPlan(goal.id, { draft, timeFit: timeFit({ studyHours: 14, weeklyHours: 6, deadline: null, profileWeeklyHours: 6 }), model: "ollama/test", attempts: 1 });
    store.approvePlan(goal.id, plan.id);
    store.setBig(store.concepts(goal.id).find((c) => c.title === "Vectors")!.id, false);
    expect(store.concepts(goal.id).find((c) => c.title === "Vectors")).toMatchObject({ big: false, oneConcept: true });
    const reopened = store.reopenPlan(goal.id);
    store.approvePlan(goal.id, reopened.id);
    expect(store.concepts(goal.id).find((c) => c.title === "Vectors")!.big).toBe(false);
  });

  it("tells a sub-goal's planner where it sits and what the learner asked for (H2)", () => {
    const goal = { ...GOAL, id: "g", learnerId: "l", slug: "g", why: null, deadline: null, selfEstimate: null, selfEstimateNote: null, targetNote: null, integrity: "feedback" as const, status: "active" as const, createdAt: "", updatedAt: "", context: "Lean on NumPy" };
    const p = plannerUserPrompt({ goal, profile: null, sources: [], parent: { path: ["Become a quant"], title: "Calculus for quants", criteria: "Optimize in several variables", earlier: ["Probability"], later: ["Python"] } });
    expect(p).toContain("one topic of a larger goal: Become a quant");
    expect(p).toContain('the item "Calculus for quants", mastered when: Optimize in several variables');
    expect(p).toContain("come before it in that roadmap (assume the learner has them; don't re-teach them): Probability");
    expect(p).toContain("don't cover them): Python");
    expect(p).not.toContain("Don't assume any background");
    expect(p).toContain('"Lean on NumPy"');
  });

  it("starts a roadmap over at any time: says what goes, removes it, and leaves the goal free to change (D58)", async () => {
    const goal = store.createGoal({ ...GOAL, mode: "relaxed" });
    const plan = store.saveDraftPlan(goal.id, { draft: DRAFT, timeFit: timeFit({ studyHours: 14, weeklyHours: 6, deadline: null, profileWeeklyHours: 6 }), model: "ollama/test", attempts: 1 });
    store.approvePlan(goal.id, plan.id);
    const of = (t: string) => store.concepts(goal.id).find((c) => c.title === t)!;
    store.recordEvidence(of("Vectors").id, { kind: "problem", score: 1, grader: "deterministic" });
    const sub = store.createSubgoal(of("Matrices").id, null);
    store.addConcept(sub.id, { title: "Inverses", pack: "math", masteryCriteria: "Invert" });
    // Started: the goal itself can't change.
    expect((await post(`/api/goals/${goal.slug}`, { statement: "Learn Spanish", rebuild: true }, "PATCH")).status).toBe(409);

    const info = await (await fetch(`${base}/api/goals/${goal.slug}/plan/redo`)).json();
    expect(info.impact).toMatchObject({ concepts: 4, withProgress: 1, subgoals: ["Matrices"] }); // the sub-goal's concept counts
    expect(info.estimate.tokens[1]).toBeGreaterThan(0);
    expect((await post(`/api/goals/${goal.slug}/plan/redo`, {})).status).toBe(400); // must be confirmed

    expect((await post(`/api/goals/${goal.slug}/plan/redo`, { confirm: true })).status).toBe(200);
    expect(store.concepts(goal.id)).toHaveLength(0);
    expect(store.currentPlan(goal.id)).toBeUndefined();
    expect(store.listGoals().map((g) => g.statement)).toEqual([GOAL.statement]); // the sub-goal went with it
    expect(store.journal(goal.id).some((j) => j.text.startsWith("Roadmap started over: 4 concepts removed (1 with graded work"))).toBe(true);
    // Back to no roadmap: every setting can change, and the next roadmap is planned from them.
    expect((await post(`/api/goals/${goal.slug}`, { statement: "Learn Spanish", targetLevel: "expert" }, "PATCH")).status).toBe(200);
    expect((await post(`/api/goals/${goal.slug}/plan`, {})).status).toBe(200);
    expect((await post(`/api/goals/${goal.slug}/plan/redo`, { confirm: true })).status).toBe(200); // a draft counts as a roadmap to start over
    expect((await post(`/api/goals/${goal.slug}/plan/redo`, { confirm: true })).status).toBe(404);
  });

  it("stores a syllabus as the goal's anchor", async () => {
    const goal = store.createGoal({ ...GOAL, kind: "course", deadline: "2027-05-14" });
    expect((await post(`/api/goals/${goal.slug}/sources`, { kind: "syllabus", text: "short" }, "PUT")).status).toBe(400);
    const res = await post(`/api/goals/${goal.slug}/sources`, { kind: "syllabus", text: "Unit 1: Early Renaissance\nUnit 2: High Renaissance" }, "PUT");
    expect(res.status).toBe(200);
    expect(store.sources(goal.id)).toHaveLength(1);
    expect(await readFile(join(home, "workspace", "goals", goal.slug, "GOAL.md"), "utf8")).toContain("## Course syllabus");
  });

  it("reports planner failure as an SSE error, not a crash", async () => {
    replies.splice(0, 1, "garbage", "garbage", "garbage");
    const goal = store.createGoal(GOAL);
    const sse = await (await post(`/api/goals/${goal.slug}/plan`, {})).text();
    expect(sse).toContain("event: error");
    expect(sse).toContain("stronger planner model");
  });
});
