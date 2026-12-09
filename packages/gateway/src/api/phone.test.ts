import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nacl from "tweetnacl";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { PhoneLinks } from "../phone/phone.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { setUsageRecorder } from "../usage/scope.ts";
import { lessonQuestions, phoneGrading, phoneQuestions } from "./phone.ts";
import { SessionPreparer } from "../session/prepare.ts";

let home: string;
let store: Store;
let server: Server;
let phone: PhoneLinks;
let base: string;
let sessionId: string;
const recorded: Record<string, unknown>[] = [];
const json = { "content-type": "application/json" };

const streamer: Streamer = {
  streamSimple: (_m, c) =>
    (async function* (): AsyncGenerator<StreamEvent> {
      // The grader answers in its own shape; reading a photo, with what was written.
      const grading = (c.systemPrompt ?? "").includes("grade a learner's short written answer");
      yield { type: "text_delta", delta: grading ? '```json\n{"score": 0.9, "feedback": "Yes: near a, not at a.", "misconception": null}\n```' : "$2 + 2 = 4$" };
      yield { type: "done", reason: "stop", message: { usage: { input: 2000, output: 20, cacheRead: 0, cacheWrite: 0 } } };
    })(),
};

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-phone-api-"));
  await mkdir(join(home, "web", "assets"), { recursive: true });
  await writeFile(join(home, "web", "phone.html"), "<!doctype html><title>phone</title>");
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
  store = new Store(statePath(home));
  const goal = store.createGoal({ kind: "competence", statement: "Learn limits", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
  const conceptId = store.addConcept(goal.id, { title: "Limits", pack: "general", masteryCriteria: "Explains a limit" });
  sessionId = store.createSession(goal.id, "h", { focus: { conceptId, title: "Limits", pack: "general", masteryCriteria: "Explains a limit" } });
  const lesson = { title: "Limits", intro: "x", sections: [], workedExamples: [], keyIdeas: ["k"], commonMistakes: [], cards: [], checkQuestions: [{ question: "Why does the limit ignore $f(a)$?", rubric: ["near, not at"] }, { kind: "choice", question: "Which limit exists?", options: ["A", "B", "C"], correct: 1, mistakes: [null, null, null], rubric: ["the key stays here"] }], tooBig: null };
  store.updateSession(sessionId, { status: "active", assets: { lesson, itemIds: [], models: {}, rejectedPractice: 0 } });
  phone = new PhoneLinks({ webDir: join(home, "web"), questions: (id) => phoneQuestions(store, id), address: () => "127.0.0.1", ...phoneGrading(() => base) });
  recorded.length = 0;
  setUsageRecorder((call) => void recorded.push(call as unknown as Record<string, unknown>));
  server = createGateway({ store, home, streamer, phone, preparer: new SessionPreparer({ store, streamer, home }), resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) } as never);
  base = `http://127.0.0.1:${await listen(server, 0)}`;
});
afterEach(async () => {
  setUsageRecorder(null);
  phone.shutdown();
  await new Promise((done) => server.close(done));
  store.close();
  await rm(home, { recursive: true, force: true });
});

/** Send a photo the way the phone page does. */
async function sendPhoto(url: string, key: string, data: Buffer) {
  const { origin, pathname, hash } = new URL(url);
  const k = new Uint8Array(Buffer.from(hash.slice(1), "base64url"));
  const nonce = new Uint8Array(randomBytes(24));
  const c = nacl.secretbox(new Uint8Array(Buffer.from(JSON.stringify({ dir: "c", op: "photo", key, data: data.toString("base64"), device: "d".repeat(24), seq: Date.now() }))), nonce, k);
  return fetch(`${origin}${pathname}/x`, { method: "POST", body: JSON.stringify({ n: Buffer.from(nonce).toString("base64url"), c: Buffer.from(c).toString("base64url") }) });
}

describe("the computer's side of answering from a phone", () => {
  it("opens a link on a practice page or a worksheet, with its problems (PH7)", async () => {
    const goal = store.createGoal({ kind: "competence", statement: "Algebra", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
    const conceptId = store.addConcept(goal.id, { title: "Linear equations", pack: "math", masteryCriteria: "Solves them" });
    const rest = { solution: "Because.", hints: [], difficulty: 1 };
    const practised = store.addItem(conceptId, "math", "numeric", { type: "numeric", prompt: "Compute 1+1.", answer: "2", check: "1+1", ...rest }, 1, null);
    const onSheet = store.addItem(conceptId, "math", "numeric", { type: "numeric", prompt: "Compute 2+2.", answer: "4", check: "2+2", ...rest }, 1, null);
    const sheet = store.createWorksheet(goal.id, "Friday", [onSheet], 1);

    // The practice page's problems (not the worksheet's), worked out as on the computer; the answer never goes.
    const practice = phoneQuestions(store, `practice:${conceptId}`)!;
    expect(practice.title).toBe("Linear equations");
    expect(practice.questions).toMatchObject([{ key: `item:${practised}`, group: "Practice", prompt: "Compute 1+1.", typed: true, worked: true, gradable: true, result: null }]);
    expect(JSON.stringify(practice)).not.toContain("1+1\"");
    const worksheet = phoneQuestions(store, `worksheet:${sheet.id}`)!;
    expect(worksheet).toMatchObject({ title: "Friday", questions: [{ key: `item:${onSheet}`, group: "Problems" }] });
    expect(phoneQuestions(store, "practice:nope")).toBeNull();
    expect(phoneQuestions(store, "worksheet:nope")).toBeNull();

    // The routes: open, report, close; an unknown page is not found.
    for (const target of [`/api/concepts/${conceptId}/practice`, `/api/worksheets/${sheet.id}`, `/api/worksheets/${sheet.code}`]) {
      const link = await (await fetch(`${base}${target}/phone`, { method: "POST", headers: json, body: "{}" })).json();
      expect(link.url).toMatch(/\/p\/[\w-]+#[\w-]+$/);
      expect(await (await fetch(`${base}${target}/phone`)).json()).toMatchObject({ open: true, connected: false });
      expect((await fetch(`${base}${target}/phone`, { method: "DELETE", headers: json, body: "{}" })).status).toBeLessThan(300);
      expect(await (await fetch(`${base}${target}/phone`)).json()).toEqual({ open: false });
    }
    expect((await fetch(`${base}/api/concepts/nope/practice/phone`)).status).toBe(404);
    expect((await fetch(`${base}/api/worksheets/nope/phone`)).status).toBe(404);
  });

  it("names the lesson's questions without what would give the answers away", () => {
    const q = lessonQuestions(store, sessionId)!;
    expect(q).toEqual({
      title: "Limits",
      questions: [
        { key: "check:0", group: "Check", prompt: "Why does the limit ignore $f(a)$?", typed: true, answer: "text", gradable: true, byModel: true, result: null },
        // Multiple choice (MC2): the options go to the phone, the key doesn't; no model grades it.
        { key: "check:1", group: "Check", prompt: "Which limit exists?", typed: true, answer: "choice", options: ["A", "B", "C"], gradable: true, byModel: false, result: null },
        { key: "teach", group: "Teach-back", prompt: expect.stringContaining("Limits"), typed: true, answer: "text", gradable: false, result: null },
      ],
    });
    expect(JSON.stringify(q)).not.toContain("the key stays here");
    expect(JSON.stringify(q)).not.toContain("correct");
    expect(JSON.stringify(q)).not.toContain("near, not at");
    expect(lessonQuestions(store, "nope")).toBeNull();
    // Once graded on the computer, how it went goes with the question (a score; no feedback or rubric).
    const s = store.session(sessionId);
    store.updateSession(sessionId, { progress: { ...s.progress, checks: [{ index: 0, answer: "x", score: 0.75, feedback: "The rubric says near, not at.", misconception: null }] } });
    const graded = lessonQuestions(store, sessionId)!.questions[0]!;
    // With its feedback (PH4): the learner reads how it went on the phone. The rubric still never goes.
    expect(graded.result).toEqual({ score: 0.75, correct: null, feedback: "The rubric says near, not at." });
    store.updateSession(sessionId, { progress: { ...s.progress, checks: [{ index: 0, answer: "x", score: 0.75, feedback: "Close: say what the limit looks at.", misconception: null }] } });
    expect(JSON.stringify(lessonQuestions(store, sessionId))).not.toContain("near, not at");
  });

  it("opens, reports and closes a link; shows a question's photo, has it read, and forgets it", async () => {
    expect(await (await fetch(`${base}/api/sessions/${sessionId}/phone`)).json()).toEqual({ open: false });
    const link = await (await fetch(`${base}/api/sessions/${sessionId}/phone`, { method: "POST", headers: json, body: "{}" })).json();
    expect(link.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/p\/[\w-]+#[\w-]+$/);
    expect((await fetch(`${base}/api/sessions/nope/phone`)).status).toBe(404);
    // The question's name is written into the address encoded ("check:0" as "check%3A0").
    const photoUrl = `${base}/api/sessions/${sessionId}/phone/photo/${encodeURIComponent("check:0")}`;
    const readUrl = `${base}/api/sessions/${sessionId}/phone/read/${encodeURIComponent("check:0")}`;
    expect((await fetch(photoUrl)).status).toBe(404);
    expect((await fetch(readUrl, { method: "POST", headers: json, body: "{}" })).status).toBe(404);

    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(3000)]);
    expect((await sendPhoto(link.url, "check:0", jpeg)).status).toBe(200);
    const status = await (await fetch(`${base}/api/sessions/${sessionId}/phone`)).json();
    expect(status).toMatchObject({ open: true, connected: true, photos: [{ key: "check:0", bytes: jpeg.length }] });
    const shown = await fetch(`${photoUrl}?at=x`);
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("image/jpeg");
    expect(shown.headers.get("x-content-type-options")).toBe("nosniff");
    expect(shown.headers.get("content-security-policy")).toContain("sandbox");
    expect(Buffer.from(await shown.arrayBuffer()).equals(jpeg)).toBe(true);
    expect((await fetch(photoUrl, { method: "PUT", headers: json, body: "{}" })).status).toBe(405);

    // Read: one call, recorded against this lesson as reading handwriting.
    const read = await (await fetch(readUrl, { method: "POST", headers: json, body: "{}" })).json();
    expect(read).toEqual({ text: "$2 + 2 = 4$", at: status.photos[0].at });
    expect(recorded).toMatchObject([{ sessionId, purpose: "handwriting", role: "tutor", status: "ok" }]);

    // Forgotten only if it is still the photo that was shown; then gone.
    expect((await (await fetch(photoUrl, { method: "DELETE", headers: json, body: JSON.stringify({ at: "another photo" }) })).json()).photos).toHaveLength(1);
    expect((await (await fetch(photoUrl, { method: "DELETE", headers: json, body: JSON.stringify({ at: status.photos[0].at }) })).json()).photos).toEqual([]);
    expect((await fetch(photoUrl)).status).toBe(404);

    // Submit on the phone (PH4): graded through the lesson's own route, saved like an answer given on the computer.
    const { origin, pathname, hash } = new URL(link.url);
    const k = new Uint8Array(Buffer.from(hash.slice(1), "base64url"));
    const nonce = new Uint8Array(randomBytes(24));
    const sealed = nacl.secretbox(new Uint8Array(Buffer.from(JSON.stringify({ dir: "c", op: "submit", key: "check:0", text: "Because the limit looks near a, not at a.", device: "d".repeat(24), seq: Date.now() + 1000 }))), nonce, k);
    const res = await (await fetch(`${origin}${pathname}/x`, { method: "POST", body: JSON.stringify({ n: Buffer.from(nonce).toString("base64url"), c: Buffer.from(sealed).toString("base64url") }) })).json();
    const reply = JSON.parse(Buffer.from(nacl.secretbox.open(new Uint8Array(Buffer.from(res.c, "base64url")), new Uint8Array(Buffer.from(res.n, "base64url")), k)!).toString("utf8"));
    expect(reply).toMatchObject({ ok: true, result: { score: 0.9, correct: null, feedback: "Yes: near a, not at a." } });
    const saved = store.session(sessionId).progress.checks as { index: number; answer: string; score: number }[];
    expect(saved).toMatchObject([{ index: 0, answer: "Because the limit looks near a, not at a.", score: 0.9 }]);
    expect(recorded.some((c) => c.purpose === "grade" && c.sessionId === sessionId)).toBe(true);
    expect((await (await fetch(`${base}/api/sessions/${sessionId}/phone`)).json()).graded).toBe(1);

    expect(await (await fetch(`${base}/api/sessions/${sessionId}/phone`, { method: "DELETE", headers: json, body: "{}" })).json()).toEqual({ open: false });
    await expect(fetch(link.url)).rejects.toThrow();
  });
});
