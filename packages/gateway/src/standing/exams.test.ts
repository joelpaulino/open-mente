import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { StandingExams, originalWorkOnly } from "./exams.ts";
import { Fields } from "./fields.ts";
import { LADDERS } from "./ladders.ts";
import { fieldText } from "./text.ts";
import { standingView } from "./view.ts";

let home: string;
let store: Store;
let clock = new Date("2026-12-01T12:00:00Z");
const now = () => clock;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-exams-"));
  clock = new Date("2026-12-01T12:00:00Z");
  store = new Store(statePath(home), now);
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

const config = ConfigSchema.parse({ models: { primary: "ollama/test" } });
const resolve = async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" });

/** Sorting, syllabus, matching, skill tasks and grading, each answered by its system prompt. */
function model() {
  let grades = 0;
  let tasks = 0;
  const streamer: Streamer = {
    streamSimple: (_m, c) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        const system = c.systemPrompt ?? "";
        const user = String(c.messages[0]!.content);
        let answer: unknown;
        if (system.includes("sort a learner's study concepts")) {
          const n = (user.match(/^\d+\. /gm) ?? []).length;
          answer = { concepts: Array.from({ length: n }, (_, i) => ({ i: i + 1, field: "General", subfield: "Public speaking" })) };
        } else if (system.includes("rung syllabi")) {
          answer = { rungs: LADDERS.practical.rungs.map((r, i) => ({ rung: i + 1, capability: `Can speak at ${r.name} level`, entries: [`Entry ${2 * i + 1}`, `Entry ${2 * i + 2}`] })) };
        } else if (system.includes("match a learner's study concepts")) {
          const n = (user.split("Concepts:")[1]!.match(/^\d+\. /gm) ?? []).length;
          answer = { matches: Array.from({ length: n }, (_, i) => ({ concept: i + 1, full: [Number(/Skill (\d+)/.exec(user.split("Concepts:")[1]!.split("\n").filter((l) => /^\d+\. /.test(l))[i]!)![1])] })) };
        } else if (system.includes("deliberate-practice tasks")) {
          const sub = /Sub-skill: (.+)/.exec(user)![1];
          answer = { items: [{ type: "task", prompt: `Practise ${sub} for ten minutes in front of a mirror (variant ${++tasks}).`, submit: "report", rubric: ["keeps eye contact", "pauses before key points"], solution: "A strong attempt looks like this.", difficulty: 3 }] };
        } else {
          grades++;
          answer = { score: 0.9, feedback: "Second look: solid.", misconception: null };
        }
        yield { type: "text_delta", delta: "```json\n" + JSON.stringify(answer) + "\n```" };
        yield { type: "done", reason: "stop" };
      })(),
  };
  return { streamer, grades: () => grades };
}

/** Four skill concepts; Skill i covers entry i, two entries per rung; all mastered → Practitioner held. */
async function setup() {
  const g = store.createGoal({ kind: "skill", statement: "Speak in public", weeklyHours: 2, targetLevel: "working", mode: "relaxed", language: "en" });
  const ids = [1, 2, 3, 4].map((i) => store.addConcept(g.id, { title: `Skill ${i}`, pack: "general", kind: "skill", masteryCriteria: `Does skill ${i} well` }));
  const m = model();
  await new Fields({ store, streamer: m.streamer, config: async () => config, resolve }).prepare();
  for (const id of ids) for (let k = 0; k < 3; k++) store.recordEvidence(id, { kind: "practice", score: 1, grader: "deterministic" });
  const exams = new StandingExams({ store, streamer: m.streamer, resolve, now });
  const sub = () => standingView(store, clock)[0]!.subfields[0]!;
  return { goal: g, ids, m, exams, sub };
}

async function openExam(t: Awaited<ReturnType<typeof setup>>) {
  return t.exams.create(t.sub().id, config, true);
}

const answer = (itemId: string) =>
  store.recordAttempt(itemId, { kind: "answer", response: "I kept eye contact and paused.", score: 0.7, correct: false, feedback: "ok", grader: "llm", model: "ollama/test" });

describe("standing exams (K3)", () => {
  it("is ready for the rung held, and only that", async () => {
    const t = await setup();
    expect(t.sub().standing).toMatchObject({ held: 1, examined: null });
    expect(t.exams.ready(t.sub())).toEqual({ rung: 1, name: "Practitioner" });
    expect(originalWorkOnly("academic", 5)).toBe(true);
    expect(originalWorkOnly("practical", 3)).toBe(false);
  });

  it("is closed-book: refuses to start without the pledge", async () => {
    const t = await setup();
    await expect(t.exams.create(t.sub().id, config, false)).rejects.toThrow(/closed-book/);
  });

  it("opens with exam rules and a deadline, then passes with second opinions and confirms the rung", async () => {
    const t = await setup();
    const exam = await openExam(t);
    expect(exam).toMatchObject({ status: "open", rung: 1, rungName: "Practitioner", subfieldName: "Public speaking" });
    expect(exam.minutes).toBeGreaterThanOrEqual(10);
    expect(new Date(exam.deadline!).getTime() - new Date(exam.openedAt!).getTime()).toBe(exam.minutes * 60_000);
    const items = t.exams.itemIds(exam.id);
    expect(items).toHaveLength(4); // 2 from the rung, 2 from below
    expect(store.item(items[0]!).examOpen).toBe(true);

    for (const id of items) expect(answer(id).counted).toBe(false); // held back while it's open
    const done = await t.exams.finish(exam.id, config);
    expect(t.m.grades()).toBe(4); // every model-graded answer got a second look, after closing
    expect(done.result).toMatchObject({ passed: true, late: 0, secondOpinions: 4 });
    expect(done.score).toBeCloseTo(0.9);
    expect(store.item(items[0]!).attempts[0]!.appeal?.reason).toMatch(/Automatic second opinion/);

    const sub = t.sub();
    expect(sub.standing).toMatchObject({ held: 1, examined: 1 });
    expect(fieldText(standingView(store, clock)[0]!)!.summary).toMatch(/practitioner level in Public speaking \(examined\)/i);
    expect(t.exams.ready(sub)).toMatchObject({ rung: null, reason: expect.stringMatching(/examined/) });
    expect(t.exams.calibration()).toEqual({ examined: 1, passed: 1 });
    await expect(t.exams.finish(exam.id, config)).rejects.toThrow(/isn't open/);
  });

  it("counts answers after the deadline as unanswered", async () => {
    const t = await setup();
    const exam = await openExam(t);
    const items = t.exams.itemIds(exam.id);
    answer(items[0]!);
    clock = new Date(new Date(exam.deadline!).getTime() + 60_000);
    for (const id of items.slice(1)) answer(id);
    const done = await t.exams.finish(exam.id, config);
    expect(done.result).toMatchObject({ passed: false, late: 3, secondOpinions: 1 });
    expect(done.score).toBeCloseTo(0.9 / 4);
    expect(t.sub().standing).toMatchObject({ examined: null });
    expect(t.exams.calibration()).toEqual({ examined: 1, passed: 0 });
  });

  it("doesn't count answers given after finishing, even across a crash retry", async () => {
    const t = await setup();
    const exam = await openExam(t);
    const items = t.exams.itemIds(exam.id);
    answer(items[0]!);
    // Finish closes it; a crash during scoring reopens it, and a later answer must not count.
    store.db.run("UPDATE standing_exams SET status = 'grading', closed_at = ? WHERE id = ?", clock.toISOString(), exam.id);
    StandingExams.recoverInterrupted(store);
    clock = new Date(clock.getTime() + 60_000);
    answer(items[1]!);
    const done = await t.exams.finish(exam.id, config);
    expect(done.result).toMatchObject({ late: 1, secondOpinions: 1 });
    expect(done.result!.concepts.filter((c) => c.answered)).toHaveLength(1);
  });

  it("replaces an open exam with a new one, and recovers from a crash", async () => {
    const t = await setup();
    const first = await openExam(t);
    const second = await openExam(t);
    expect(t.exams.get(first.id).status).toBe("abandoned");
    store.db.run("UPDATE standing_exams SET status = 'grading' WHERE id = ?", second.id);
    StandingExams.recoverInterrupted(store);
    expect(t.exams.get(second.id).status).toBe("open");
  });
});
