import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nacl from "tweetnacl";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PhoneLinks, qrModules, type PhoneQuestion } from "./phone.ts";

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
    const c = nacl.secretbox(new Uint8Array(Buffer.from(JSON.stringify({ ...request, device, seq: as }))), nonce, withKey);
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
    for (const path of ["/", "/index.html", "/api/health", "/api/goals", "/assets/../index.html", "/assets/%2e%2e/index.html", "/p/short", `${pathname}/other`]) {
      expect((await fetch(`${origin}${path}`)).status, path).toBe(404);
    }
    expect((await fetch(`${origin}${pathname}`, { method: "POST" })).status).toBe(404);
  });

  it("gives the questions to the phone that has the key, and takes its answers as drafts", async () => {
    const c = client((await phone.open("s1")).url);
    const opened = await c.call({ op: "open" });
    expect(opened).toEqual({ title: "Limits", questions: lesson!.questions, drafts: [] });
    expect(phone.status("s1")).toMatchObject({ connected: true });
    const sent = await c.call({ op: "answer", key: "check:0", text: "Because the limit is about values near a, not at a." });
    expect(sent.drafts).toMatchObject([{ key: "check:0", text: "Because the limit is about values near a, not at a." }]);
    expect(phone.status("s1")).toMatchObject({ drafts: [{ key: "check:0", text: "Because the limit is about values near a, not at a." }] });
    // A question that isn't typed, or isn't in the lesson, takes no draft; an empty answer takes one back.
    expect(await c.call({ op: "answer", key: "item:abc", text: "B" })).toEqual({ error: "unknown_question" });
    expect(await c.call({ op: "answer", key: "check:9", text: "x" })).toEqual({ error: "unknown_question" });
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
    expect(await other.call({ op: "open" })).toEqual({ error: "other_device" });
    expect(await other.call({ op: "answer", key: "check:0", text: "theirs" })).toEqual({ error: "other_device" });
    expect(phone.status("s1")).toMatchObject({ drafts: [] });
  });

  it("ends a link after too many bad requests, when it is closed, and when the lesson is over; then nothing listens", async () => {
    const c = client((await phone.open("s1")).url);
    await c.call({ op: "open" });
    for (let i = 0; i < 12; i++) await fetch(`${c.origin}${c.pathname}/x`, { method: "POST", body: "{}" });
    expect(phone.status("s1")).toEqual({ open: false });
    await expect(fetch(`${c.origin}${c.pathname}`)).rejects.toThrow();

    const again = client((await phone.open("s1")).url);
    expect((await again.call({ op: "open" })).title).toBe("Limits");
    // A new link for the same lesson replaces the old one.
    const third = client((await phone.open("s1")).url);
    expect((await again.raw({ op: "open" })).status).toBe(410);
    // The lesson finished: the phone is told, and the link is gone.
    lesson = null;
    expect(await third.call({ op: "open" })).toEqual({ error: "ended" });
    expect(phone.status("s1")).toEqual({ open: false });
    await expect(fetch(`${third.origin}${third.pathname}`)).rejects.toThrow();
  });

  it("says so when this computer isn't on a local network", async () => {
    const offline = new PhoneLinks({ webDir, questions: () => lesson, address: () => null });
    await expect(offline.open("s1")).rejects.toThrow(/same Wi-Fi/);
  });
});
