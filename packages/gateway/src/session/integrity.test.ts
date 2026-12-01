import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "@openclaw/ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Assessments, needsPledge } from "../assessment/assessments.ts";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { NO_OUTSIDE_HELP_REPLY, SAFE_FALLBACK } from "./integrity.ts";
import { missedStudyTimes } from "./missed.ts";
import { SessionPreparer } from "./prepare.ts";

let home: string;
let store: Store;
let server: Server;
let base: string;
let calls: string[];
/** Tutor drafts in order, and the reviewer's verdicts in order. */
let drafts: string[];
let verdicts: boolean[];

const streamer: Streamer = {
  streamSimple: (_m, c: Context) =>
    (async function* (): AsyncGenerator<StreamEvent> {
      const sys = c.systemPrompt ?? "";
      if (sys.includes("You review a tutor's reply")) {
        calls.push("check");
        yield { type: "text_delta", delta: JSON.stringify({ ghostwritten: verdicts.shift() ?? false, reason: "It wrote the thesis." }) };
      } else {
        calls.push(sys.includes("GRADED work") ? (sys.includes("rejected your previous reply") ? "tutor:retry" : "tutor:graded") : "tutor");
        yield { type: "text_delta", delta: drafts.shift() ?? "An explanation." };
      }
      yield { type: "done", reason: "stop" };
    })(),
};

beforeEach(async () => {
  calls = [];
  drafts = [];
  verdicts = [];
  home = await mkdtemp(join(tmpdir(), "om-integrity-"));
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
  store = new Store(statePath(home));
  const preparer = new SessionPreparer({ store, streamer, home, resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) });
  server = createGateway({ home, store, streamer, preparer });
  base = `http://127.0.0.1:${await listen(server, 0)}`;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  store.close();
  await rm(home, { recursive: true, force: true });
});

function activeSession(integrity: "feedback" | "no_outside_help") {
  const goal = store.createGoal({ kind: "course", statement: "Writing 101", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en", integrity });
  store.addConcept(goal.id, { title: "Thesis statements", pack: "writing", masteryCriteria: "Write an arguable thesis" });
  const id = store.createSession(goal.id, "h", { goalId: goal.id, focus: null, remediation: [], minutes: 60, plan: {}, practiceCount: 0, mode: "relaxed", nextSlot: null });
  store.updateSession(id, { status: "active", startedAt: true, assets: { lesson: null, itemIds: [], models: {}, rejectedPractice: 0 } });
  return { goal, id };
}

const ask = async (id: string, question: string, graded?: boolean) => {
  const text = await (await fetch(`${base}/api/sessions/${id}/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question, ...(graded === undefined ? {} : { graded }) }) })).text();
  return [...text.matchAll(/event: delta\ndata: (.*)\n/g)].map((m) => JSON.parse(m[1]!).text).join("");
};

describe("graded work", () => {
  it("a 'no outside help' course: declines without calling a model, and journals it", async () => {
    const { goal, id } = activeSession("no_outside_help");
    expect(await ask(id, "Can you fix my thesis for the essay due Friday?", true)).toBe(NO_OUTSIDE_HELP_REPLY);
    expect(calls).toEqual([]);
    expect(store.journal(goal.id).at(-1)?.text).toMatch(/allows no outside help/);
  });

  it("checks a reply about graded work and rewrites it once if it does the work", async () => {
    const { goal, id } = activeSession("feedback");
    drafts = ["Here's your thesis: ...", "What's the one claim your essay defends? Try writing it as a sentence someone could disagree with."];
    verdicts = [true, false];
    const reply = await ask(id, "Write my thesis for the graded essay.", true);
    expect(reply).toMatch(/What's the one claim/);
    expect(calls).toEqual(["tutor:graded", "check", "tutor:retry", "check"]);
    expect(store.journal(goal.id).at(-1)?.text).toMatch(/graded work.*rewritten once/);
  });

  it("falls back to a safe reply if the rewrite still does the work", async () => {
    const { id } = activeSession("feedback");
    verdicts = [true, true];
    expect(await ask(id, "Solve problem 3 of the homework.", true)).toBe(SAFE_FALLBACK);
  });

  it("a reviewer reply without a verdict blocks the draft instead of passing it", async () => {
    const { id } = activeSession("feedback");
    drafts = ["Here's your thesis: ..."];
    const broken: Streamer = {
      streamSimple: (m, c) =>
        (c.systemPrompt ?? "").includes("You review a tutor's reply")
          ? (async function* (): AsyncGenerator<StreamEvent> {
              calls.push("check");
              yield { type: "text_delta", delta: JSON.stringify({ reason: "It writes the thesis." }) };
              yield { type: "done", reason: "stop" };
            })()
          : streamer.streamSimple(m, c),
    };
    await new Promise((r) => server.close(r));
    server = createGateway({ home, store, streamer: broken, preparer: new SessionPreparer({ store, streamer: broken, home }) });
    base = `http://127.0.0.1:${await listen(server, 0)}`;
    const reply = await ask(id, "Write my thesis for the graded essay.", true);
    expect(reply).not.toContain("Here's your thesis");
    expect(store.tutorMessages(id).map((m) => m.text).join(" ")).not.toContain("Here's your thesis");
  });

  it("ordinary questions stream as before, unchecked", async () => {
    const { id } = activeSession("feedback");
    expect(await ask(id, "What's a thesis?")).toBe("An explanation.");
    expect(calls).toEqual(["tutor"]);
  });
});

describe("pledge", () => {
  it("is required for strict goals and 'no outside help' courses", async () => {
    const strict = store.createGoal({ kind: "competence", statement: "Stats", weeklyHours: 2, targetLevel: "working", mode: "strict", language: "en" });
    const relaxed = store.createGoal({ kind: "competence", statement: "Stats 2", weeklyHours: 2, targetLevel: "working", mode: "relaxed", language: "en" });
    expect(needsPledge(strict)).toBe(true);
    expect(needsPledge(relaxed)).toBe(false);
    const a = new Assessments({ store, streamer });
    await expect(a.create(strict, "diagnostic", null, ConfigSchema.parse({}))).rejects.toThrow(/answer on your own/);
  });
});

describe("missed study times", () => {
  it("counts study times in the last two weeks with no session started around them", () => {
    store.saveProfile({ name: null, language: "en", timezone: "America/New_York", slots: [{ weekday: 1, start: "18:00", minutes: 60 }] });
    const goal = store.createGoal({ kind: "competence", statement: "Stats", weeklyHours: 1, targetLevel: "working", mode: "strict", language: "en" });
    store.db.run("UPDATE goals SET created_at = '2026-11-01T00:00:00Z' WHERE id = ?", goal.id);
    // Mondays 18:00 New York = 23:00 UTC: Nov 23 and Nov 30 are in the window before Dec 2.
    const id = store.createSession(goal.id, "h", {});
    store.db.run("UPDATE sessions SET started_at = '2026-11-23T23:05:00Z' WHERE id = ?", id);
    const r = missedStudyTimes(store, goal.id, new Date("2026-12-02T12:00:00Z"));
    expect(r).toEqual({ missed: 1, scheduled: 2, nudge: false });
  });

  it("counts any goal's session, waits out the grace period, and doesn't double-count across DST", () => {
    store.saveProfile({ name: null, language: "en", timezone: "America/New_York", slots: [{ weekday: 0, start: "18:00", minutes: 60 }] });
    const a = store.createGoal({ kind: "competence", statement: "A", weeklyHours: 1, targetLevel: "working", mode: "strict", language: "en" });
    const b = store.createGoal({ kind: "competence", statement: "B", weeklyHours: 1, targetLevel: "working", mode: "strict", language: "en" });
    store.db.run("UPDATE goals SET created_at = '2026-10-01T00:00:00Z'");
    // Sundays 18:00 New York around the Nov 1 fall-back: Oct 25 (22:00 UTC), Nov 1 and Nov 8 (23:00 UTC).
    const id = store.createSession(b.id, "h", {});
    store.db.run("UPDATE sessions SET started_at = '2026-11-01T23:10:00Z' WHERE id = ?", id); // studied goal B in the Nov 1 slot
    const r = missedStudyTimes(store, a.id, new Date("2026-11-09T04:30:00Z")); // Nov 8, 23:30 local
    expect(r).toEqual({ missed: 1, scheduled: 2, nudge: false }); // Oct 25 is outside the window; Nov 1 kept (any goal); Nov 8 missed, counted once
  });
});
