import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nacl from "tweetnacl";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PhoneLinks, qrModules, validAnswer, type PhoneQuestion } from "./phone.ts";

let webDir: string;
let phone: PhoneLinks;
let lesson: { title: string; questions: PhoneQuestion[] } | null;

beforeEach(async () => {
  webDir = await mkdtemp(join(tmpdir(), "om-phone-"));
  await mkdir(join(webDir, "assets"));
  await writeFile(join(webDir, "phone.html"), "<!doctype html><title>phone</title>");
  await writeFile(join(webDir, "assets", "phone.js"), "// script");
  await writeFile(join(webDir, "index.html"), "the app itself");
  lesson = {
    title: "Limits",
    questions: [
      { key: "check:0", group: "Check", prompt: "Why does the limit ignore $f(a)$?", typed: true },
      { key: "item:abc", group: "Practice", prompt: "Pick one.", typed: false },
    ],
  };
  phone = new PhoneLinks({ webDir, questions: (id) => (id === "s1" ? lesson : null), address: () => "127.0.0.1" });
});
afterEach(async () => {
  phone.shutdown();
  await rm(webDir, { recursive: true, force: true });
});

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
/** What the phone's page does: seal a request with the key from the QR code, send it, open the reply. */
function client(url: string, device = b64(randomBytes(24))) {
  const { origin, pathname, hash } = new URL(url);
  const key = new Uint8Array(Buffer.from(hash.slice(1), "base64url"));
  let seq = 0;
  const raw = async (request: Record<string, unknown>, withKey = key, as = ++seq) => {
    const nonce = new Uint8Array(randomBytes(24));
    const c = nacl.secretbox(new Uint8Array(Buffer.from(JSON.stringify({ dir: "c", ...request, device, seq: as }))), nonce, withKey);
    return fetch(`${origin}${pathname}/x`, { method: "POST", body: JSON.stringify({ n: b64(nonce), c: b64(c) }) });
  };
  const call = async (request: Record<string, unknown>) => {
    const res = await raw(request);
    if (!res.ok) return { status: res.status };
    const { n, c } = (await res.json()) as { n: string; c: string };
    const plain = nacl.secretbox.open(new Uint8Array(Buffer.from(c, "base64url")), new Uint8Array(Buffer.from(n, "base64url")), key);
    return JSON.parse(Buffer.from(plain!).toString("utf8"));
  };
  return { origin, pathname, key, raw, call, seq: () => seq };
}

describe("answering a lesson from a phone (PH1)", () => {
  it("opens a link whose key is only in the part of the address a browser never sends", async () => {
    const link = await phone.open("s1");
    const url = new URL(link.url);
    expect(url.protocol).toBe("http:");
    expect(url.pathname).toMatch(/^\/p\/[A-Za-z0-9_-]{22}$/);
    expect(Buffer.from(url.hash.slice(1), "base64url")).toHaveLength(32);
    // The QR code holds that address: a square of dark and light modules.
    expect(link.qr.length).toBeGreaterThan(20);
    expect(link.qr.every((row) => row.length === link.qr.length)).toBe(true);
    expect(qrModules("x")).not.toEqual(qrModules("y"));
    expect(phone.status("s1")).toMatchObject({ open: true, connected: false, drafts: [] });
    // No lesson to answer: no link.
    await expect(phone.open("nope")).rejects.toThrow(/no questions/);
  });

  it("serves the phone page and its scripts, and nothing else of the app", async () => {
    const { origin, pathname } = client((await phone.open("s1")).url);
    const page = await fetch(`${origin}${pathname}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<title>phone</title>");
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect((await fetch(`${origin}/assets/phone.js`)).status).toBe(200);
    for (const path of ["/", "/index.html", "/api/health", "/api/goals", "/assets/../index.html", "/assets/%2e%2e/index.html", "/assets/..%2findex.html", "/assets/%2e%2e%2findex.html", "/assets/..%2f..%2fetc%2fpasswd", "/p/short", `${pathname}/other`]) {
      expect((await fetch(`${origin}${path}`)).status, path).toBe(404);
    }
    expect((await fetch(`${origin}${pathname}`, { method: "POST" })).status).toBe(404);
  });

  it("gives the questions to the phone that has the key, and takes its answers as drafts", async () => {
    const c = client((await phone.open("s1")).url);
    const opened = await c.call({ op: "open" });
    // The reply says it is the computer's, and which request it answers.
    // No grader or reader given: nothing is gradable here, no photo is read here, and no cost is asked for.
    expect(opened).toEqual({ title: "Limits", questions: lesson!.questions.map((q) => ({ ...q, gradable: false })), drafts: [], photos: [], cost: null, read: false, readCost: null, photoCost: null, dir: "s", re: 1 });
    expect(phone.status("s1")).toMatchObject({ connected: true });
    const sent = await c.call({ op: "answer", key: "check:0", text: "Because the limit is about values near a, not at a." });
    expect(sent.drafts).toMatchObject([{ key: "check:0", text: "Because the limit is about values near a, not at a." }]);
    expect(phone.status("s1")).toMatchObject({ drafts: [{ key: "check:0", text: "Because the limit is about values near a, not at a." }] });
    // A question that isn't typed, or isn't in the lesson, takes no draft; an empty answer takes one back.
    expect(await c.call({ op: "answer", key: "item:abc", text: "B" })).toMatchObject({ error: "unknown_question" });
    expect(await c.call({ op: "answer", key: "check:9", text: "x" })).toMatchObject({ error: "unknown_question" });
    // No longer than a written answer may be on the computer.
    expect((await c.call({ op: "answer", key: "check:0", text: "x".repeat(9000) })).drafts[0].text).toHaveLength(6000);
    expect((await c.call({ op: "answer", key: "check:0", text: "  " })).drafts).toEqual([]);
  });

  it("refuses what wasn't made with the key, what was sent before, and a second phone", async () => {
    const link = await phone.open("s1");
    const c = client(link.url);
    await c.call({ op: "open" });
    // Recorded and sent again: refused.
    expect((await c.raw({ op: "answer", key: "check:0", text: "again" }, c.key, c.seq())).status).toBe(400);
    // Another key: refused, and nothing is learned from the reply.
    const wrong = await c.raw({ op: "open" }, new Uint8Array(randomBytes(32)));
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toBe("Bad request.");
    expect((await fetch(`${c.origin}${c.pathname}/x`, { method: "POST", body: "not json" })).status).toBe(400);
    expect(phone.status("s1")).toMatchObject({ drafts: [] });
    // Someone else who got hold of the code: the link answers the first phone only.
    const other = client(link.url);
    expect(await other.call({ op: "open" })).toMatchObject({ error: "other_device" });
    expect(await other.call({ op: "answer", key: "check:0", text: "theirs" })).toMatchObject({ error: "other_device" });
    expect(phone.status("s1")).toMatchObject({ drafts: [] });
    // The computer's own reply sent back to it, and a sealed message that isn't a request at all: refused.
    const reply = (await (await c.raw({ op: "open" })).json()) as { n: string; c: string };
    expect((await fetch(`${c.origin}${c.pathname}/x`, { method: "POST", body: JSON.stringify(reply) })).status).toBe(400);
    const nonce = new Uint8Array(randomBytes(24));
    const sealedNull = nacl.secretbox(new Uint8Array(Buffer.from("null")), nonce, c.key);
    expect((await fetch(`${c.origin}${c.pathname}/x`, { method: "POST", body: JSON.stringify({ n: b64(nonce), c: b64(sealedNull) }) })).status).toBe(400);
  });

  it("bad requests never end a link (anyone on the network could send them); a flood is told to wait", async () => {
    const c = client((await phone.open("s1")).url);
    await c.call({ op: "open" });
    const statuses: number[] = [];
    for (let i = 0; i < 45; i++) statuses.push((await fetch(`${c.origin}${c.pathname}/x`, { method: "POST", body: "{}" })).status);
    expect(statuses.slice(0, 30).every((x) => x === 400)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    // Still the learner's link.
    expect(phone.status("s1")).toMatchObject({ open: true, connected: true });
    // And the learner's own phone isn't held back by someone else's flood.
    expect((await c.call({ op: "answer", key: "check:0", text: "Still getting through." })).drafts).toMatchObject([{ text: "Still getting through." }]);
  });

  it("ends a link when it is replaced, closed, or its lesson is over (whether or not the phone asks again); then nothing listens", async () => {
    const first = client((await phone.open("s1")).url);
    expect((await first.call({ op: "open" })).title).toBe("Limits");
    // A new link for the same lesson replaces the old one, on the same listener.
    const second = client((await phone.open("s1")).url);
    expect(second.origin).toBe(first.origin);
    expect((await first.raw({ op: "open" })).status).toBe(410);
    // The lesson finished: the phone is told if it asks…
    lesson = null;
    expect(await second.call({ op: "open" })).toMatchObject({ error: "ended" });
    expect(phone.status("s1")).toEqual({ open: false });
    await expect(fetch(`${second.origin}${second.pathname}`)).rejects.toThrow();
    // …and the link ends without it asking: the computer's own look at it is enough.
    lesson = { title: "Limits", questions: [{ key: "check:0", group: "Check", prompt: "Why?", typed: true }] };
    const third = client((await phone.open("s1")).url);
    lesson = null;
    expect(phone.status("s1")).toEqual({ open: false });
    await expect(fetch(`${third.origin}${third.pathname}`)).rejects.toThrow();
    // Closed by the learner.
    lesson = { title: "Limits", questions: [{ key: "check:0", group: "Check", prompt: "Why?", typed: true }] };
    const fourth = client((await phone.open("s1")).url);
    phone.close("s1");
    await expect(fetch(`${fourth.origin}${fourth.pathname}`)).rejects.toThrow();
  });

  it("two opens for one lesson at the same moment leave one link; a listener stopped while starting isn't kept", async () => {
    const twice = new PhoneLinks({ webDir, questions: () => lesson, address: () => "127.0.0.1" });
    const [a, b] = await Promise.all([twice.open("s1"), twice.open("s1")]);
    twice.close("s1");
    await expect(fetch(a.url)).rejects.toThrow();
    await expect(fetch(b.url)).rejects.toThrow();
    const starting = twice.open("s1");
    twice.shutdown();
    await expect(starting).rejects.toThrow();
    const after = await twice.open("s2");
    twice.shutdown();
    await expect(fetch(after.url)).rejects.toThrow();
  });

  it("two links opened at the same moment share one listener, and shutting down closes it", async () => {
    const both = new PhoneLinks({ webDir, questions: () => lesson, address: () => "127.0.0.1" });
    const [a, b] = await Promise.all([both.open("s1"), both.open("s2")]);
    expect(new URL(a.url).origin).toBe(new URL(b.url).origin);
    both.shutdown();
    await expect(fetch(a.url)).rejects.toThrow();
    await expect(fetch(b.url)).rejects.toThrow();
  });

  it("listens only on a local network's address", async () => {
    const wide = new PhoneLinks({ webDir, questions: () => lesson, address: () => "0.0.0.0" });
    await expect(wide.open("s1")).rejects.toThrow(/local network/);
    const out = new PhoneLinks({ webDir, questions: () => lesson, address: () => "8.8.8.8" });
    await expect(out.open("s1")).rejects.toThrow(/local network/);
  });

  it("takes a photo of handwritten work for a question, keeps it until it is read or taken back, and checks what it is (PH2)", async () => {
    const c = client((await phone.open("s1")).url);
    await c.call({ op: "open" });
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(5000)]);
    const sent = await c.call({ op: "photo", key: "check:0", data: jpeg.toString("base64") });
    expect(sent.photos).toMatchObject([{ key: "check:0", bytes: jpeg.length }]);
    expect(phone.status("s1")).toMatchObject({ photos: [{ key: "check:0", bytes: jpeg.length }] });
    expect(phone.photo("s1", "check:0")!.equals(jpeg)).toBe(true);
    // Not a JPEG, too large, for a question that takes none, or not in the lesson: refused.
    expect(await c.call({ op: "photo", key: "check:0", data: Buffer.from("<svg onload=alert(1)>".repeat(20)).toString("base64") })).toMatchObject({ error: "bad_photo" });
    expect(await c.call({ op: "photo", key: "check:0", data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1_010_000)]).toString("base64") })).toMatchObject({ error: "bad_photo" });
    expect(await c.call({ op: "photo", key: "item:abc", data: jpeg.toString("base64") })).toMatchObject({ error: "unknown_question" });
    expect(phone.photo("s1", "check:0")!.equals(jpeg)).toBe(true);
    // A large request that isn't a photo is refused like any bad one.
    expect((await c.raw({ op: "answer", key: "check:0", text: "x".repeat(200_000) })).status).toBe(400);
    // Taken back from the phone, or forgotten by the computer once it was read and confirmed.
    expect((await c.call({ op: "photo", key: "check:0", data: null })).photos).toEqual([]);
    await c.call({ op: "photo", key: "check:0", data: jpeg.toString("base64") });
    phone.discardPhoto("s1", "check:0");
    expect(phone.photo("s1", "check:0")).toBeNull();
    // A link that ends takes its photos with it.
    await c.call({ op: "photo", key: "check:0", data: jpeg.toString("base64") });
    phone.close("s1");
    expect(phone.photo("s1", "check:0")).toBeNull();
  });

  it("takes a choice as one option's number and an order as every event's number once (PH3)", async () => {
    const choose: PhoneQuestion = { key: "item:c", group: "Practice", prompt: "Pick one.", typed: true, answer: "choice", options: ["A", "B", "C"] };
    const order: PhoneQuestion = { key: "item:o", group: "Practice", prompt: "Order them.", typed: true, answer: "order", options: ["1789", "1815", "1848"] };
    expect(["0", "2"].map((t) => validAnswer(choose, t))).toEqual([true, true]);
    expect(["3", "-1", "1.5", "B", "0,1", ""].map((t) => validAnswer(choose, t))).toEqual([false, false, false, false, false, false]);
    expect(["0,1,2", "2,0,1"].map((t) => validAnswer(order, t))).toEqual([true, true]);
    expect(["0,1", "0,0,1", "0,1,3", "0,1,2,3", "a,b,c"].map((t) => validAnswer(order, t))).toEqual([false, false, false, false, false]);
    lesson = { title: "History", questions: [choose, order] };
    const c = client((await phone.open("s1")).url);
    await c.call({ op: "open" });
    expect((await c.call({ op: "answer", key: "item:c", text: "1" })).drafts).toMatchObject([{ key: "item:c", text: "1" }]);
    expect(await c.call({ op: "answer", key: "item:c", text: "7" })).toMatchObject({ error: "bad_answer" });
    expect((await c.call({ op: "answer", key: "item:o", text: "2,0,1" })).drafts).toHaveLength(2);
    // A photo is of written work, not an answer to a choice.
    expect(await c.call({ op: "photo", key: "item:c", data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), randomBytes(500)]).toString("base64") })).toMatchObject({ error: "unknown_question" });
  });

  it("grades an answer submitted on the phone, through the grader it is given, and counts it for the computer (PH4)", async () => {
    const graded: string[] = [];
    const grading = new PhoneLinks({
      webDir,
      questions: () => ({ title: "Limits", questions: [
        { key: "check:0", group: "Check", prompt: "Why?", typed: true, answer: "text", gradable: true, byModel: true },
        { key: "teach", group: "Teach-back", prompt: "Explain it.", typed: true, answer: "text", gradable: false },
      ] }),
      address: () => "127.0.0.1",
      submit: async (_s, q, text) => {
        graded.push(`${q.key}=${text}`);
        if (text === "fail") throw new Error("The grader isn't reachable.");
        return { score: 0.8, correct: null, feedback: "Good: near, not at." };
      },
      gradeCost: async () => ({ low: 0.0002, high: 0.0007 }),
      limits: { gapMs: 0, perQuestion: 2 },
    });
    try {
      const c = client((await grading.open("s1")).url);
      const opened = await c.call({ op: "open" });
      expect(opened.questions.map((q: { gradable: boolean }) => q.gradable)).toEqual([true, false]);
      expect(opened.cost).toEqual({ low: 0.0002, high: 0.0007 });
      expect(await c.call({ op: "submit", key: "check:0", text: "Because the limit looks near a." })).toMatchObject({ ok: true, result: { score: 0.8, feedback: "Good: near, not at." } });
      expect(graded).toEqual(["check:0=Because the limit looks near a."]);
      expect(grading.status("s1")).toMatchObject({ graded: 1 });
      // Not gradable here, empty, or the grader failing: said, and nothing counted.
      expect(await c.call({ op: "submit", key: "teach", text: "x" })).toMatchObject({ error: "unknown_question" });
      expect(await c.call({ op: "submit", key: "check:0", text: "  " })).toMatchObject({ error: "bad_answer" });
      expect(await c.call({ op: "submit", key: "check:0", text: "fail" })).toMatchObject({ error: "grading", message: "The grader isn't reachable." });
      expect(grading.status("s1")).toMatchObject({ graded: 1 });
      // Grading costs: a few tries a question at most (the "fail" above was the second).
      expect(await c.call({ op: "submit", key: "check:0", text: "again" })).toMatchObject({ error: "limit" });
    } finally {
      grading.shutdown();
    }
  });

  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(5000)]);

  it("reads a photo on the phone into its answer, and forgets the photo once that answer is submitted (PH5)", async () => {
    const reads: string[] = [];
    let fails = false;
    const reading = new PhoneLinks({
      webDir,
      questions: () => ({ title: "Limits", questions: [
        { key: "check:0", group: "Check", prompt: "Find the limit.", typed: true, answer: "text", gradable: true, byModel: true },
        { key: "check:1", group: "Check", prompt: "Pick one.", typed: true, answer: "choice", options: ["a", "b"], gradable: true },
        { key: "teach", group: "Teach-back", prompt: "Explain it.", typed: true, answer: "text", gradable: false },
      ] }),
      address: () => "127.0.0.1",
      submit: async () => ({ score: 1, correct: null, feedback: "Yes." }),
      read: async (sessionId, key) => {
        reads.push(`${sessionId}:${key}`);
        if (fails) throw new Error("The model can't see pictures.");
        return { text: "$x^2 - 4 = (x-2)(x+2)$, so the limit is $4$", at: reading.photoAt(sessionId, key) };
      },
      readCost: async () => ({ low: 0.001, high: 0.002 }),
      limits: { gapMs: 0 },
    });
    try {
      const c = client((await reading.open("s1")).url);
      const opened = await c.call({ op: "open" });
      expect(opened).toMatchObject({ read: true, readCost: { low: 0.001, high: 0.002 } });
      // Nothing to read until a photo is sent; never a choice question's.
      expect(await c.call({ op: "read", key: "check:0" })).toMatchObject({ error: "no_photo" });
      expect(await c.call({ op: "read", key: "check:1" })).toMatchObject({ error: "unknown_question" });
      expect(reads).toEqual([]);
      await c.call({ op: "photo", key: "check:0", data: jpeg.toString("base64") });
      expect(await c.call({ op: "read", key: "check:0" })).toMatchObject({ ok: true, text: "$x^2 - 4 = (x-2)(x+2)$, so the limit is $4$" });
      expect(reads).toEqual(["s1:check:0"]);
      // Read, but not yet used: the photo stays, on the computer too.
      expect(reading.photo("s1", "check:0")).not.toBeNull();
      // A reading that fails says why, and grades nothing.
      fails = true;
      expect(await c.call({ op: "read", key: "check:0" })).toMatchObject({ error: "reading", message: "The model can't see pictures." });
      fails = false;
      // Submitting the answer made from it forgets the photo.
      const sent = await c.call({ op: "submit", key: "check:0", text: "$(x-2)(x+2)/(x-2) = x+2$, so $4$" });
      expect(sent).toMatchObject({ ok: true, photos: [] });
      expect(reading.photo("s1", "check:0")).toBeNull();
      // For a draft (the teach-back), sending it does the same; a photo that wasn't read stays when an answer is sent.
      await c.call({ op: "photo", key: "teach", data: jpeg.toString("base64") });
      expect((await c.call({ op: "answer", key: "teach", text: "typed instead" })).photos).toHaveLength(1);
      await c.call({ op: "read", key: "teach" });
      expect((await c.call({ op: "answer", key: "teach", text: "read and fixed" })).photos).toEqual([]);
    } finally {
      reading.shutdown();
    }
  });

  it("doesn't credit a reading to a photo taken again while it was read, nor read two at once (PH5)", async () => {
    let release: () => void = () => {};
    let c: ReturnType<typeof client>;
    const slow = new PhoneLinks({
      webDir,
      questions: () => ({ title: "L", questions: [{ key: "check:0", group: "Check", prompt: "Why?", typed: true, answer: "text", gradable: true }] }),
      address: () => "127.0.0.1",
      submit: async () => ({ score: 1, correct: null, feedback: "Yes." }),
      // The photo is taken again while this one is being read: the reading says which photo it was of, the first.
      read: async (sessionId, key) => {
        const at = slow.photoAt(sessionId, key);
        await new Promise<void>((r) => (release = r));
        return { text: "read", at };
      },
    });
    try {
      c = client((await slow.open("s1")).url);
      await c.call({ op: "open" });
      await c.call({ op: "photo", key: "check:0", data: jpeg.toString("base64") });
      const reading = c.call({ op: "read", key: "check:0" });
      await new Promise((r) => setTimeout(r, 20));
      expect(await c.call({ op: "read", key: "check:0" })).toMatchObject({ error: "busy" });
      await c.call({ op: "photo", key: "check:0", data: jpeg.toString("base64") });
      release();
      expect(await reading).toMatchObject({ ok: true });
      // The answer is sent: the new photo, never read, is kept.
      expect((await c.call({ op: "submit", key: "check:0", text: "read" })).photos).toHaveLength(1);
    } finally {
      slow.shutdown();
    }
  });

  it("doesn't read more photos on the phone than a link allows, nor one taken again in the reading's place", async () => {
    const reading = new PhoneLinks({
      webDir,
      questions: () => ({ title: "L", questions: [{ key: "check:0", group: "Check", prompt: "Why?", typed: true, answer: "text", gradable: true }] }),
      address: () => "127.0.0.1",
      submit: async () => ({ score: 1, correct: null, feedback: "Yes." }),
      read: async (sessionId, key) => ({ text: "read", at: reading.photoAt(sessionId, key) }),
      limits: { gapMs: 0 },
    });
    try {
      const c = client((await reading.open("s1")).url);
      expect(await c.call({ op: "open" })).toMatchObject({ read: true, readCost: null });
      await c.call({ op: "photo", key: "check:0", data: jpeg.toString("base64") });
      await c.call({ op: "read", key: "check:0" });
      // Taken again after it was read: the new photo isn't the one read, so submitting keeps it.
      await new Promise((r) => setTimeout(r, 5));
      await c.call({ op: "photo", key: "check:0", data: jpeg.toString("base64") });
      expect((await c.call({ op: "submit", key: "check:0", text: "read" })).photos).toHaveLength(1);
      for (let i = 1; i < 24; i++) expect(await c.call({ op: "read", key: "check:0" })).toMatchObject({ ok: true });
      expect(await c.call({ op: "read", key: "check:0" })).toMatchObject({ error: "read_limit" });
      // The readings since were of the photo taken again, so sending the answer now forgets it.
      expect((await c.call({ op: "submit", key: "check:0", text: "read" })).photos).toEqual([]);
    } finally {
      reading.shutdown();
    }
  });

  it("submits a photo as it is when the grader can see it, and says so when it can't (PH9)", async () => {
    let sees = true;
    const given: (Buffer | undefined)[] = [];
    const photos = new PhoneLinks({
      webDir,
      questions: () => ({
        title: "L",
        questions: [
          { key: "check:0", group: "Check", prompt: "Why?", typed: true, answer: "text", gradable: true, photo: true },
          { key: "check:1", group: "Check", prompt: "Explain.", typed: true, answer: "text", gradable: true },
        ],
      }),
      address: () => "127.0.0.1",
      submit: async (_s, _q, text, photo) => (given.push(photo), { score: text ? 1 : 0.5, correct: null, feedback: "Half." }),
      read: async () => ({ text: "read", at: null }),
      sees: async () => sees,
      photoCost: async () => ({ usd: 0.001 }),
      limits: { gapMs: 0 },
    });
    try {
      const c = client((await photos.open("s1")).url);
      // Only the question that can be graded from a photo says so, with the cost of doing it.
      const opened = await c.call({ op: "open" });
      expect(opened.questions.map((q: { photo?: boolean }) => q.photo)).toEqual([true, undefined]);
      expect(opened).toMatchObject({ read: true, photoCost: { usd: 0.001 } });
      expect(await c.call({ op: "submit", key: "check:0", photo: true })).toMatchObject({ error: "no_photo" });
      await c.call({ op: "photo", key: "check:0", data: jpeg.toString("base64") });
      await c.call({ op: "photo", key: "check:1", data: jpeg.toString("base64") });
      // Graded from the picture, which is then forgotten.
      const r = await c.call({ op: "submit", key: "check:0", photo: true });
      expect(r).toMatchObject({ ok: true, result: { score: 0.5 } });
      expect(given[0]?.equals(jpeg)).toBe(true);
      expect(r.photos.map((p: { key: string }) => p.key)).toEqual(["check:1"]);
      // Not a question graded that way.
      expect(await c.call({ op: "submit", key: "check:1", photo: true })).toMatchObject({ error: "not_photo" });
      // A grader that can't see: nothing is graded, and the phone isn't offered it or reading.
      sees = false;
      await c.call({ op: "photo", key: "check:0", data: jpeg.toString("base64") });
      expect(await c.call({ op: "submit", key: "check:0", photo: true })).toMatchObject({ error: "no_vision" });
      expect(given).toHaveLength(1);
      const blind = await c.call({ op: "open" });
      expect(blind.questions.map((q: { photo?: boolean }) => q.photo)).toEqual([undefined, undefined]);
      expect(blind).toMatchObject({ read: false, photoCost: null });
    } finally {
      photos.shutdown();
    }
  });

  it("doesn't grade answers from the phone back to back", async () => {
    const spaced = new PhoneLinks({ webDir, questions: () => ({ title: "L", questions: [{ key: "check:0", group: "Check", prompt: "Why?", typed: true, answer: "text", gradable: true }] }), address: () => "127.0.0.1", submit: async () => ({ score: 1, correct: null, feedback: "Yes." }) });
    try {
      const c = client((await spaced.open("s1")).url);
      await c.call({ op: "open" });
      expect(await c.call({ op: "submit", key: "check:0", text: "one" })).toMatchObject({ ok: true });
      expect(await c.call({ op: "submit", key: "check:0", text: "two" })).toMatchObject({ error: "too_soon" });
    } finally {
      spaced.shutdown();
    }
  });

  it("says so when this computer isn't on a local network", async () => {
    const offline = new PhoneLinks({ webDir, questions: () => lesson, address: () => null });
    await expect(offline.open("s1")).rejects.toThrow(/same Wi-Fi/);
  });
});
