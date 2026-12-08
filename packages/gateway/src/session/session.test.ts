import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context, Model } from "@openclaw/ai";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigSchema, loadConfig, saveConfig } from "../config.ts";
import { UsageLedger } from "../usage/ledger.ts";
import { setUsageRecorder } from "../usage/scope.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { Verifier } from "../verify/verifier.ts";
import { buildBlueprint, inputsHash, nextSlot } from "./blueprint.ts";
import { SessionPreparer } from "./prepare.ts";
import { SessionScheduler } from "./scheduler.ts";

const LESSON = {
  title: "The chain rule",
  intro: "Composite functions are everywhere; the chain rule differentiates them.",
  sections: [{ heading: "Idea", body: "If $y = f(g(x))$ then $y' = f'(g(x))\\,g'(x)$." }],
  workedExamples: [
    { problem: "Differentiate $\\sin(x^2)$.", steps: "Outer cos, inner 2x.", answer: "2*x*cos(x^2)", check: "diff(sin(x**2), x)", variables: ["x"] },
    // Wrong stated answer: must be dropped by the verifier.
    { problem: "Differentiate $e^{3x}$.", steps: "Outer exp, inner 3x (but the stated answer forgets the 3).", answer: "e^(3x)", check: "diff(exp(3*x), x)", variables: ["x"] },
  ],
  keyIdeas: ["Multiply by the inner derivative"],
  commonMistakes: ["Forgetting the inner derivative"],
  cards: [
    { front: "Chain rule for f(g(x))?", back: "f'(g(x))·g'(x)" },
    { front: "d/dx sin(3x)?", back: "3cos(3x)" },
  ],
  checkQuestions: [
    { question: "Why do we multiply by the inner derivative?", rubric: ["Mentions rate of change of the inner function", "Links to composition"] },
    { question: "When does the chain rule apply?", rubric: ["A function inside another"] },
    // Multiple choice (MC2): its key is proved by the math checker, and an independent model must pick it too.
    {
      kind: "choice",
      question: "What is the derivative of $\\sin(3x)$?",
      options: ["$3\\cos(3x)$", "$\\cos(3x)$", "$3\\sin(3x)$", "$-3\\cos(3x)$"],
      values: ["3*cos(3*x)", "cos(3*x)", "3*sin(3*x)", "-3*cos(3*x)"],
      correct: 0,
      mistakes: [null, "This forgets the inner derivative.", "This doesn't differentiate the sine.", "This takes the sign from the cosine's derivative."],
      rubric: ["chain rule"],
      check: "diff(sin(3*x), x)",
      variables: ["x"],
    },
  ],
};
// Options keep the order they were written in: the shuffle (choice.test.ts) would move the key this file scripts.
beforeEach(() => void vi.spyOn(Math, "random").mockReturnValue(0.999));

const ITEMS = [1, 2, 3, 4, 5, 6, 7].map((k) => ({
  type: "expression",
  prompt: `Differentiate $\\sin(${k}x)$ (variant ${k}).`,
  answer: `${k}*cos(${k}*x)`,
  variables: ["x"],
  check: `diff(sin(${k}*x), x)`,
  solution: `Chain rule: $${k}\\cos(${k}x)$.`,
  hints: [],
  difficulty: 1,
}));

const calls: string[] = [];
function reply(ctx: Context): string {
  const sys = ctx.systemPrompt ?? "";
  if (sys.includes("writing the explanation for one lesson")) return "```json\n" + JSON.stringify(LESSON) + "\n```";
  if (sys.includes("You write practice problems")) return "```json\n" + JSON.stringify({ items: ITEMS }) + "\n```";
  if (sys.includes("grade a learner's short written answer")) {
    // An answer given again, better this time.
    if (JSON.stringify(ctx.messages).includes("(second try)")) return JSON.stringify({ score: 0.9, feedback: "Yes." });
    return JSON.stringify({ score: 0.5, feedback: "Good start — what happens to the inner function's rate?", misconception: "thinks the inner function's rate doesn't matter" });
  }
  if (sys.includes("taking a quiz")) return JSON.stringify({ answers: [0] });
  if (sys.includes("name the misconceptions")) return JSON.stringify({ misconceptions: ["forgets to multiply by the inner derivative"] });
  return "Think of it as rates multiplying: if $g$ changes 3× as fast, so does $f(g)$.";
}
const streamer: Streamer = {
  streamSimple: (_m: Model, ctx: Context) =>
    (async function* (): AsyncGenerator<StreamEvent> {
      calls.push((ctx.systemPrompt ?? "").slice(0, 40));
      yield { type: "text_delta", delta: reply(ctx) };
      yield { type: "done", reason: "stop" };
    })(),
};

let home: string;
let store: Store;
let verifier: Verifier;
let preparer: SessionPreparer;
let server: Server;
let base: string;
let ledger: UsageLedger;
let goalSlug: string;
let chain: string;
const kicked: string[] = [];
// Tuesday 2026-12-01 17:00 in Los Angeles; study slot Tuesdays 19:00 for 60 min.
const NOW = new Date("2026-12-02T01:00:00Z");

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "om-session-"));
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
  store = new Store(statePath(home));
  store.saveProfile({ name: null, language: "en", timezone: "America/Los_Angeles", slots: [{ weekday: 2, start: "19:00", minutes: 60 }] });
  const goal = store.createGoal({ kind: "competence", statement: "Calculus refresh", weeklyHours: 1, targetLevel: "working", mode: "strict", language: "en" });
  goalSlug = goal.slug;
  const basics = store.addConcept(goal.id, { title: "Derivative basics", pack: "math", masteryCriteria: "Differentiate polynomials" });
  chain = store.addConcept(goal.id, { title: "The chain rule", pack: "math", masteryCriteria: "Differentiate compositions" });
  store.addPrereq(basics, chain);
  for (let i = 0; i < 4; i++) store.recordEvidence(basics, { kind: "problem", score: 1, grader: "deterministic" });
  ledger = new UsageLedger(store.db, { config: () => loadConfig(home) });
  setUsageRecorder(ledger.recorder);
  verifier = new Verifier();
  preparer = new SessionPreparer({ store, streamer, verifier, home, now: () => NOW });
  const scheduler = { kick: (id: string) => kicked.push(id) } as unknown as SessionScheduler;
  server = createGateway({ home, store, streamer, verifier, preparer, scheduler });
  base = `http://127.0.0.1:${await listen(server, 0)}`;
}, 180_000);
afterAll(async () => {
  setUsageRecorder(null);
  await new Promise((r) => server.close(r));
  await verifier.close();
  store.close();
  await rm(home, { recursive: true, force: true });
});

const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const sseDone = (text: string) => JSON.parse(/event: done\ndata: (.*)\n/.exec(text)![1]!);

describe("blueprint", () => {
  it("finds the next study time in the learner's time zone", () => {
    const slot = nextSlot(store.getProfile(), NOW)!;
    expect(slot).toEqual({ start: "2026-12-02T03:00:00.000Z", minutes: 60 }); // 19:00 PST today
    // A slot that started 20 minutes ago still counts; one that started an hour ago rolls to next week.
    expect(nextSlot(store.getProfile(), new Date("2026-12-02T03:20:00Z"))!.start).toBe("2026-12-02T03:00:00.000Z");
    expect(nextSlot(store.getProfile(), new Date("2026-12-02T04:00:00Z"))!.start).toBe("2026-12-09T03:00:00.000Z");
  });

  it("focuses on the frontier and budgets the session", () => {
    const bp = buildBlueprint(store, store.getGoal(goalSlug).id, NOW);
    expect(bp.focus?.title).toBe("The chain rule");
    expect(bp.plan.reviewsMin + bp.plan.learnMin + bp.plan.checkMin + bp.plan.practiceMin).toBe(60);
    expect(bp.practiceCount).toBeGreaterThanOrEqual(3);
    expect(inputsHash(store, bp)).toBe(inputsHash(store, buildBlueprint(store, bp.goalId, NOW)));
  });
});

describe("a study session", { timeout: 180_000 }, () => {
  let sessionId: string;

  it("prepares a lesson with checked worked examples and verified practice", async () => {
    const sse = await (await post(`/api/goals/${goalSlug}/session/prepare`)).text();
    expect(sse).toContain('"stage":"lesson"');
    expect(sse).toContain('"stage":"practice"');
    const { session } = sseDone(sse);
    sessionId = session.id;
    expect(session.status).toBe("ready");
    expect(session.lesson.workedExamples).toHaveLength(1); // the wrong one was dropped
    expect(session.lesson.workedExamples[0].verified).toBe(true);
    expect(session.lesson.checkQuestions[0].rubric).toBeUndefined(); // hidden until answered
    expect(session.items.length).toBe(session.blueprint.practiceCount);
    expect(JSON.stringify(session.items)).not.toContain('"check"');
    // Interleaving: two problems on the earlier concept (Derivative basics, already studied).
    expect(session.reviewConcept?.title).toBe("Derivative basics");
    expect(session.reviewItems).toHaveLength(2);
  });

  it("is idempotent: asking again returns the same fresh session", async () => {
    const { session } = sseDone(await (await post(`/api/goals/${goalSlug}/session/prepare`)).text());
    expect(session.id).toBe(sessionId);
  });

  it("runs: start, check understanding, practice, ask the tutor", async () => {
    expect((await post(`/api/sessions/${sessionId}/check`, { index: 0, answer: "x" })).status).toBe(409); // not started
    const started = await (await post(`/api/sessions/${sessionId}/start`)).json();
    expect(started.session.status).toBe("active");

    // Going back keeps the furthest step reached, so the stepper can go forward again.
    await post(`/api/sessions/${sessionId}/step`, { step: "practice" });
    await post(`/api/sessions/${sessionId}/step`, { step: "learn" });
    const current = await (await fetch(`${base}/api/goals/${goalSlug}/session`)).json();
    expect(current.session.progress).toMatchObject({ step: "learn", reached: "practice" });

    const check = await (await post(`/api/sessions/${sessionId}/check`, { index: 0, answer: "Because the inner function scales things." })).json();
    expect(check).toMatchObject({ counted: true, result: { score: 0.5 } });
    expect(check.rubric).toHaveLength(2);

    // A second opinion on the explanation: replaces the score once; a second one is refused.
    const appeal = await (await post(`/api/sessions/${sessionId}/check-appeal`, { index: 0, reason: "I named the inner rate." })).json();
    expect(appeal.result).toMatchObject({ index: 0, appeal: { originalScore: 0.5, reason: "I named the inner rate." } });
    expect((await post(`/api/sessions/${sessionId}/check-appeal`, { index: 0 })).status).toBe(409);
    // Answered again after seeing the rubric: the latest answer is the one that counts (D92), and it gets no second opinion.
    await post(`/api/sessions/${sessionId}/check`, { index: 1, answer: "When functions are nested." });
    const again = await (await post(`/api/sessions/${sessionId}/check`, { index: 1, answer: "A function inside another, like sin(3x)." })).json();
    expect(again).toMatchObject({ counted: true, result: { resubmitted: true } });
    expect((await post(`/api/sessions/${sessionId}/check-appeal`, { index: 1 })).status).toBe(409);

    // Multiple choice: the options show and the key doesn't; graded by the key (no model), it says which
    // mistake a wrong pick is, counts half, and takes no second opinion.
    const before = (await (await fetch(`${base}/api/goals/${goalSlug}/session`)).json()).session.lesson.checkQuestions[2];
    expect(before).toEqual({ question: "What is the derivative of $\\sin(3x)$?", kind: "choice", options: ["$3\\cos(3x)$", "$\\cos(3x)$", "$3\\sin(3x)$", "$-3\\cos(3x)$"] });
    expect((await post(`/api/sessions/${sessionId}/check`, { index: 2, answer: "the first one" })).status).toBe(422);
    expect((await post(`/api/sessions/${sessionId}/check`, { index: 2, answer: "7" })).status).toBe(422);
    const graders = calls.length;
    const picked = await (await post(`/api/sessions/${sessionId}/check`, { index: 2, answer: "1" })).json();
    expect(picked).toMatchObject({ counted: true, correctIndex: 0, result: { score: 0, model: null, misconception: null, feedback: "Not quite. This forgets the inner derivative. The answer is: $3\\cos(3x)$" } });
    expect(calls.length).toBe(graders);
    expect(store.db.get("SELECT kind, grader, weight, score FROM evidence WHERE artifact_ref = ?", `check:${sessionId}:2`)).toEqual({ kind: "problem", grader: "deterministic", weight: 0.5, score: 0 });
    expect((await post(`/api/sessions/${sessionId}/check-appeal`, { index: 2 })).status).toBe(409);
    // Picked again, right this time, with the key in view: the first pick is the one that counts.
    expect(await (await post(`/api/sessions/${sessionId}/check`, { index: 2, answer: "0" })).json()).toMatchObject({ result: { score: 1, resubmitted: true } });
    expect(store.db.get("SELECT weight, score FROM evidence WHERE artifact_ref = ?", `check:${sessionId}:2`)).toEqual({ weight: 0.5, score: 0 });
    expect((await (await fetch(`${base}/api/goals/${goalSlug}/session`)).json()).session.lesson.checkQuestions[2]).toMatchObject({ kind: "choice", correctIndex: 0 });

    const state = await (await fetch(`${base}/api/goals/${goalSlug}/session`)).json();
    const [first, second] = state.session.items;
    await post(`/api/items/${first.id}/attempt`, { response: "cos(x) + 1" }); // wrong for every variant
    await post(`/api/items/${second.id}/attempt`, { response: "nonsense+" });

    const ask = await (await post(`/api/sessions/${sessionId}/ask`, { question: "Why multiply?" })).text();
    expect(ask).toContain("event: delta");
    expect(store.tutorMessages(sessionId).map((m) => m.role)).toEqual(["user", "assistant"]);

    // Asking about a highlighted passage: it's kept with the question, as a quote.
    await (await post(`/api/sessions/${sessionId}/ask`, { question: "Can you explain this?", quote: "the inner function\nscales things" })).text();
    expect(store.tutorMessages(sessionId).at(-2)!.text).toBe("Can you explain this?\n\n> the inner function\n> scales things");

    // The tutor beside practice, outside a lesson (PT2): streamed the same way; nothing is kept; a concept of another goal is refused.
    const keptBefore = store.tutorMessages(sessionId).length;
    const beside = await (await post(`/api/goals/${goalSlug}/practice/ask`, { question: "Where do I start?", quote: "Differentiate $\\sin(3x)$.", about: "problem", conceptId: chain, history: [{ role: "user", text: "hi" }, { role: "assistant", text: "hello" }] })).text();
    expect(beside).toContain("event: delta");
    expect(beside).toContain("event: done");
    expect(store.tutorMessages(sessionId).length).toBe(keptBefore);
    expect((await post(`/api/goals/${goalSlug}/practice/ask`, { question: "x", conceptId: "no-such-concept" })).status).toBe(404);
    expect((await post(`/api/goals/no-such-goal/practice/ask`, { question: "x" })).status).toBe(404);

    const evidence = store.db.all<{ kind: string; grader: string }>("SELECT kind, grader FROM evidence WHERE concept_id = ? ORDER BY id", chain);
    expect(evidence[0]).toEqual({ kind: "explain", grader: "llm" });
  });

  it("completes: diagnoses mistakes, adds flashcards, journals, and queues the next session", async () => {
    const r = await (await post(`/api/sessions/${sessionId}/complete`, { reflection: "Rates multiply." })).json();
    expect(r.summary).toMatchObject({ concept: "The chain rule", cardsAdded: 2, check: 67 }); // two written answers at 50%, and the multiple-choice one as last answered
    expect(r.summary.newMisconceptions).toEqual(["forgets to multiply by the inner derivative"]);
    // Where the concept stands afterwards, so the page can say whether the roadmap moves on; and the lesson counts on the roadmap.
    const stands = store.concepts(store.getGoal(goalSlug).id).find((c) => c.id === chain)!;
    expect(r.summary.standing).toEqual({ estimate: stands.mastery.estimate, mastered: stands.status === "mastered" });
    expect(stands.lessons).toBe(1);
    const open = store.concepts(store.getGoal(goalSlug).id).find((c) => c.id === chain)!.openMisconceptions;
    expect(open).toContain("forgets to multiply by the inner derivative");
    expect(open).toContain("thinks the inner function's rate doesn't matter");
    expect(store.allCards(store.getGoal(goalSlug).id)).toHaveLength(2);
    expect(kicked).toEqual([store.getGoal(goalSlug).id]);
    const journal = await readFile(join(home, "workspace", "goals", goalSlug, "journal", "2026-12-01.md"), "utf8").catch(async () =>
      // The journal's files are named by the day in the learner's time zone (the profile above), not UTC's.
      readFile(join(home, "workspace", "goals", goalSlug, "journal", new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()) + ".md"), "utf8"),
    );
    expect(journal).toMatch(/Lesson on The chain rule/);
  });

  it("is read again as it was taken once finished, at no cost (LS1)", async () => {
    const before = calls.length;
    const list = await (await fetch(`${base}/api/goals/${goalSlug}/lessons`)).json();
    expect(list.lessons).toEqual([expect.objectContaining({ id: sessionId, conceptId: chain, title: "The chain rule" })]);
    const r = await (await fetch(`${base}/api/sessions/${sessionId}`)).json();
    expect(r.session.status).toBe("done");
    expect(r.session.lesson.workedExamples.length).toBeGreaterThan(0);
    // The answers given, and each question's answer now that it was answered.
    expect(r.session.progress.checks.length).toBeGreaterThan(0);
    expect(r.goal).toEqual({ slug: goalSlug, statement: expect.any(String) });
    expect(calls.length).toBe(before);
    // Not a lesson under way, nor one that doesn't exist.
    expect((await fetch(`${base}/api/sessions/nope`)).status).toBe(404);
  });

  it("bills every model call of the session to its goal and session", async () => {
    await ledger.flush();
    const calls = ledger.calls({ sessionId }, 100);
    expect(new Set(calls.map((c) => c.purpose))).toEqual(new Set(["lesson", "answer_check", "practice", "grade", "tutor", "diagnose"]));
    expect(calls.every((c) => c.goalId === store.getGoal(goalSlug).id && !c.background)).toBe(true);
    expect(calls.find((c) => c.purpose === "practice")).toMatchObject({ role: "drill", priceSource: "local", costUsd: 0 });
    const state = await (await fetch(`${base}/api/goals/${goalSlug}/session`)).json();
    expect(state.session?.usage?.calls ?? calls.length).toBe(calls.length);
  });

  it("rebuilds a prepared session when the learner's state changes", async () => {
    const { session: a } = sseDone(await (await post(`/api/goals/${goalSlug}/session/prepare`)).text());
    expect(a.status).toBe("ready");
    store.addMisconception(chain, "mixes up sine and cosine derivatives");
    const view = await (await fetch(`${base}/api/goals/${goalSlug}/session`)).json();
    expect(view.session.fresh).toBe(false);
    expect((await post(`/api/sessions/${a.id}/start`)).status).toBe(409);
    const { session: b } = sseDone(await (await post(`/api/goals/${goalSlug}/session/prepare`)).text());
    expect(b.id).not.toBe(a.id);
    expect(store.session(a.id).status).toBe("discarded");
    expect(b.blueprint.remediation).toContain("mixes up sine and cosine derivatives");
  });

  it("keeps a prepared lesson when the estimate moves a little, and says it is another lesson on the concept", async () => {
    const goal = store.getGoal(goalSlug);
    const { session: a } = sseDone(await (await post(`/api/goals/${goalSlug}/session/prepare`)).text());
    // One lesson was finished on this concept before (above): this one is the second.
    expect(a.prior).toMatchObject({ lessons: 1 });
    const fifth = () => Math.round(store.concepts(goal.id).find((c) => c.id === chain)!.mastery.estimate! * 5);
    const fresh = async () => (await (await fetch(`${base}/api/goals/${goalSlug}/session`)).json()).session.fresh as boolean;
    const was = fifth();
    // Flashcards rated before the lesson is started are evidence for its own concept: here they move its estimate by a fifth, then two.
    const up = was <= 2;
    for (let i = 0; i < 40 && fifth() === was; i++) store.recordEvidence(chain, { kind: "review", score: up ? 1 : 0, grader: "self" });
    expect(Math.abs(fifth() - was)).toBe(1);
    expect(await fresh()).toBe(true);
    for (let i = 0; i < 40 && Math.abs(fifth() - was) < 2; i++) store.recordEvidence(chain, { kind: "review", score: up ? 1 : 0, grader: "self" });
    expect(await fresh()).toBe(true);
    // A shift that big is another matter: the lesson's practice would be pitched wrong.
    for (let i = 0; i < 80 && Math.abs(fifth() - was) < 3; i++) store.recordEvidence(chain, { kind: "review", score: up ? 1 : 0, grader: "self" });
    if (Math.abs(fifth() - was) >= 3 && store.concepts(goal.id).find((c) => c.id === chain)!.status !== "mastered") expect(await fresh()).toBe(false);
  });

  it("doesn't hand back a session that went stale while a background preparation was running", async () => {
    const goalId = store.getGoal(goalSlug).id;
    const background = preparer.prepare(goalId); // e.g. the scheduler
    await new Promise((r) => setTimeout(r, 5)); // its inputs are fixed once it starts
    store.addMisconception(chain, "forgets the outer derivative");
    const s = await preparer.ensure(goalId); // the learner clicks "Start session" meanwhile
    expect(preparer.isFresh(s)).toBe(true);
    expect(s.blueprint).toMatchObject({ remediation: expect.arrayContaining(["forgets the outer derivative"]) });
    await background.catch(() => {});
  });

  it("rates due flashcards at the goal level", async () => {
    const goal = store.getGoal(goalSlug);
    const due = store.dueCards(goal.id);
    expect(due.length).toBeGreaterThan(0);
    const r = await (await post(`/api/goals/${goalSlug}/reviews`, { cardId: due[0]!.id, rating: 3 })).json();
    expect(r.dueCards.length).toBe(due.length - 1);
  });
});

describe("scheduler", () => {
  it("prepares only before an upcoming study time, and not when a fresh session exists", () => {
    const goalId = store.getGoal(goalSlug).id;
    const sched = new SessionScheduler(store, preparer, () => NOW);
    expect(sched.due()).toEqual([]); // the fresh session from the previous test is ready
    store.discardUnstartedSessions(goalId);
    expect(sched.due()).toEqual([goalId]);
    // Two days before the next slot: too early.
    const early = new SessionScheduler(store, preparer, () => new Date("2026-12-07T03:00:00Z"));
    expect(early.due()).toEqual([]);
  });
});

describe("studying a concept of your choosing", () => {
  it("relaxed goals start a session on any concept, which stays about it; strict goals keep their locks", async () => {
    const relaxed = store.createGoal({ kind: "competence", statement: "Linear algebra, my way", weeklyHours: 1, targetLevel: "working", mode: "relaxed", language: "en" });
    const first = store.addConcept(relaxed.id, { title: "Vectors", pack: "math", masteryCriteria: "Add vectors" });
    const later = store.addConcept(relaxed.id, { title: "Eigenvalues", pack: "math", masteryCriteria: "Find eigenvalues" });
    store.addPrereq(first, later);
    expect(store.concepts(relaxed.id).find((c) => c.id === later)!.status).toBe("locked"); // "Not yet"

    // Two requests at once (a double click, a remount) build one session, not two.
    const before = calls.length;
    const [x, y] = await Promise.all([1, 2].map(async () => sseDone(await (await post(`/api/goals/${relaxed.slug}/session/prepare`, { conceptId: later })).text()).session));
    expect(x.id).toBe(y.id);
    const lessonCalls = calls.slice(before).length;
    const { session } = sseDone(await (await post(`/api/goals/${relaxed.slug}/session/prepare`, { conceptId: later })).text());
    expect(session.id).toBe(x.id);
    expect(calls.length - before).toBe(lessonCalls); // the third request reused it
    expect(session.blueprint.focus.conceptId).toBe(later);
    expect(session.blueprint.chosen).toBe(true);
    expect(session.lesson).not.toBeNull();
    // Still fresh: a plain prepare (the background scheduler's) keeps it rather than switching back to "Up next".
    const again = sseDone(await (await post(`/api/goals/${relaxed.slug}/session/prepare`)).text()).session;
    expect(again.id).toBe(session.id);
    // Choosing another concept replaces the unstarted session.
    const other = sseDone(await (await post(`/api/goals/${relaxed.slug}/session/prepare`, { conceptId: first })).text()).session;
    expect(other.id).not.toBe(session.id);
    expect(other.blueprint.focus.conceptId).toBe(first);

    // H1: a focus in the learner's words is kept with the session; the same request reuses it, a new one replaces it.
    const focused = sseDone(await (await post(`/api/goals/${relaxed.slug}/session/prepare`, { conceptId: first, context: "Use NumPy; skip proofs" })).text()).session;
    expect(focused.blueprint).toMatchObject({ chosen: true, context: "Use NumPy; skip proofs" });
    expect(focused.id).not.toBe(other.id);
    expect(sseDone(await (await post(`/api/goals/${relaxed.slug}/session/prepare`, { conceptId: first })).text()).session.id).toBe(focused.id);
    expect(sseDone(await (await post(`/api/goals/${relaxed.slug}/session/prepare`)).text()).session.id).toBe(focused.id);
    // A prepared session that goes out of date is rebuilt with the same concept and focus.
    store.addMisconception(first, "Thinks vectors are just lists");
    const rebuilt = sseDone(await (await post(`/api/goals/${relaxed.slug}/session/prepare`)).text()).session;
    expect(rebuilt.id).not.toBe(focused.id);
    expect(rebuilt.blueprint).toMatchObject({ chosen: true, context: "Use NumPy; skip proofs", focus: { conceptId: first } });
    const refocused = sseDone(await (await post(`/api/goals/${relaxed.slug}/session/prepare`, { context: "More geometry" })).text()).session;
    expect(refocused.id).not.toBe(rebuilt.id);
    expect(refocused.blueprint.context).toBe("More geometry");

    const strict = store.createGoal({ kind: "competence", statement: "Linear algebra, in order", weeklyHours: 1, targetLevel: "working", mode: "strict", language: "en" });
    const a = store.addConcept(strict.id, { title: "Vectors", pack: "math", masteryCriteria: "Add vectors" });
    const b = store.addConcept(strict.id, { title: "Eigenvalues", pack: "math", masteryCriteria: "Find eigenvalues" });
    store.addPrereq(a, b);
    const refused = await post(`/api/goals/${strict.slug}/session/prepare`, { conceptId: b });
    expect(refused.status).toBe(409);
    expect((await post(`/api/goals/${strict.slug}/session/prepare`, { conceptId: "nope" })).status).toBe(404);
  });
});

describe("a check question answered again", { timeout: 180_000 }, () => {
  it("counts by its latest answer, and a clean one clears the misunderstanding the first showed (D92)", async () => {
    const relaxed = store.createGoal({ kind: "competence", statement: "Answer again", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
    const concept = store.addConcept(relaxed.id, { title: "The chain rule again", pack: "math", masteryCriteria: "Explains it" });
    const { session } = sseDone(await (await post(`/api/goals/${relaxed.slug}/session/prepare`)).text());
    await post(`/api/sessions/${session.id}/start`);
    const ref = `check:${session.id}:0`;
    const counted = () => store.db.all<{ score: number }>("SELECT score FROM evidence WHERE concept_id = ? AND artifact_ref = ?", concept, ref);
    await post(`/api/sessions/${session.id}/check`, { index: 0, answer: "Because the inner function scales things." });
    expect(counted()).toEqual([{ score: 0.5 }]);
    expect(store.concepts(relaxed.id)[0]!.openMisconceptions).toHaveLength(1);
    const firstAt = store.db.get<{ ts: string }>("SELECT ts FROM evidence WHERE concept_id = ? AND artifact_ref = ?", concept, ref)!.ts;
    await new Promise((r) => setTimeout(r, 15));
    const again = await (await post(`/api/sessions/${session.id}/check`, { index: 0, answer: "The rates multiply. (second try)" })).json();
    expect(again.result).toMatchObject({ score: 0.9, resubmitted: true });
    // Still one piece of evidence, now with the latest grade, at the time of the first answer (it doesn't jump ahead of work done since); the concept's score follows it.
    const when = store.db.get<{ ts: string }>("SELECT ts FROM evidence WHERE concept_id = ? AND artifact_ref = ?", concept, ref)!.ts;
    expect(counted()).toEqual([{ score: 0.9 }]);
    expect(when).toBe(firstAt);
    expect(store.concepts(relaxed.id)[0]!.mastery.estimate).toBeCloseTo(0.9, 5);
    expect(store.concepts(relaxed.id)[0]!.openMisconceptions).toHaveLength(0);
  });
});
