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
import { lessonQuestions } from "./phone.ts";

let home: string;
let store: Store;
let server: Server;
let phone: PhoneLinks;
let base: string;
let sessionId: string;
const recorded: Record<string, unknown>[] = [];
const json = { "content-type": "application/json" };

const streamer: Streamer = {
  streamSimple: () =>
    (async function* (): AsyncGenerator<StreamEvent> {
      yield { type: "text_delta", delta: "$2 + 2 = 4$" };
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
  sessionId = store.createSession(goal.id, "h", { focus: { title: "Limits" } });
  const lesson = { title: "Limits", intro: "x", sections: [], workedExamples: [], keyIdeas: ["k"], commonMistakes: [], cards: [], checkQuestions: [{ question: "Why does the limit ignore $f(a)$?", rubric: ["near, not at"] }], tooBig: null };
  store.updateSession(sessionId, { status: "active", assets: { lesson, itemIds: [], models: {}, rejectedPractice: 0 } });
  phone = new PhoneLinks({ webDir: join(home, "web"), questions: (id) => lessonQuestions(store, id), address: () => "127.0.0.1" });
  recorded.length = 0;
  setUsageRecorder((call) => void recorded.push(call as unknown as Record<string, unknown>));
  server = createGateway({ store, home, streamer, phone, resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) } as never);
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
  it("names the lesson's questions without what would give the answers away", () => {
    const q = lessonQuestions(store, sessionId)!;
    expect(q).toEqual({
      title: "Limits",
      questions: [
        { key: "check:0", group: "Check", prompt: "Why does the limit ignore $f(a)$?", typed: true, answer: "text", result: null },
        { key: "teach", group: "Teach-back", prompt: expect.stringContaining("Limits"), typed: true, answer: "text", result: null },
      ],
    });
    expect(JSON.stringify(q)).not.toContain("near, not at");
    expect(lessonQuestions(store, "nope")).toBeNull();
    // Once graded on the computer, how it went goes with the question (a score; no feedback or rubric).
    const s = store.session(sessionId);
    store.updateSession(sessionId, { progress: { ...s.progress, checks: [{ index: 0, answer: "x", score: 0.75, feedback: "The rubric says near, not at.", misconception: null }] } });
    const graded = lessonQuestions(store, sessionId)!.questions[0]!;
    expect(graded.result).toEqual({ score: 0.75, correct: null });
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

    expect(await (await fetch(`${base}/api/sessions/${sessionId}/phone`, { method: "DELETE", headers: json, body: "{}" })).json()).toEqual({ open: false });
    await expect(fetch(link.url)).rejects.toThrow();
  });
});
