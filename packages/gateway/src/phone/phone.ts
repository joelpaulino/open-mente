import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { extname, join, resolve } from "node:path";
import qrcode from "qrcode-generator";
import nacl from "tweetnacl";
import { resolveStaticPath } from "../server.ts";

/**
 * Answering a lesson's questions from a phone (PH1, D78). The gateway itself only listens on this
 * computer. While a link is open, a second, small server listens on the local network and serves
 * three things: the phone page, the page's own script files, and one encrypted endpoint per link.
 * Nothing else of the app is reachable through it.
 *
 * A link is for one lesson. Its address holds a random id; the key that everything is encrypted
 * with travels only in the QR code (after the "#", which a browser never sends), so someone
 * listening on the network sees neither the questions nor the answers, and can't send any. The
 * first phone to use a link is the only one it answers. What the phone sends is a draft: it shows
 * on the computer, and nothing is graded until the learner submits it there.
 */

/** A question as the phone shows it: no solution, rubric or hint goes with it. */
export interface PhoneQuestion {
  /** Which answer box on the computer it belongs to: "check:0", "item:<id>", "teach". */
  key: string;
  group: string;
  /** Markdown with LaTeX, as the lesson shows it. */
  prompt: string;
  /** Whether a typed answer can be used for it; otherwise it is answered on the computer. */
  typed: boolean;
}

export interface PhoneDraft {
  key: string;
  text: string;
  at: string;
}

interface Link {
  id: string;
  key: Uint8Array;
  sessionId: string;
  title: string;
  expiresAt: number;
  /** The phone it answers: set by the first one that opens it. */
  device: string | null;
  /** The highest request number seen: an old request sent again is refused. */
  seq: number;
  failures: number;
  drafts: Map<string, PhoneDraft>;
  lastSeen: number | null;
}

/** How long a link lives, how much one answer and one request may hold, and how many bad requests end a link. */
const LINK_MS = 3 * 60 * 60 * 1000;
export const ANSWER_CHARS = 8000;
const REQUEST_BYTES = 64 * 1024;
const MAX_FAILURES = 12;

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64url"));

/** This computer's address on the local network: a private IPv4 address of an interface that is up. Null when there is none. */
export function lanAddress(): string | null {
  const found: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) found.push(a.address);
    }
  }
  return found[0] ?? null;
}

/** A QR code as rows of dark and light squares, for the page to draw. */
export function qrModules(text: string): boolean[][] {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".svg": "image/svg+xml", ".png": "image/png" };
const HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

export interface PhoneOptions {
  /** The built web app: the phone page and its script files are served from it. */
  webDir?: string | undefined;
  /** The questions of a lesson, with its title; null when there is no such lesson to answer. */
  questions: (sessionId: string) => { title: string; questions: PhoneQuestion[] } | null;
  /** Where to listen (tests use this computer itself). */
  address?: () => string | null;
}

export class PhoneLinks {
  private links = new Map<string, Link>();
  private server: Server | null = null;
  private listening: { host: string; port: number } | null = null;
  private sweep: ReturnType<typeof setInterval> | null = null;
  private readonly opts: PhoneOptions;
  constructor(opts: PhoneOptions) {
    this.opts = opts;
  }

  /** Open a link for a lesson (ending any earlier one for it) and start listening if not already. */
  async open(sessionId: string): Promise<{ url: string; qr: boolean[][]; expiresAt: string }> {
    const lesson = this.opts.questions(sessionId);
    if (!lesson) throw new Error("This lesson has no questions to answer from a phone.");
    if (!this.opts.webDir) throw new Error("The phone page isn't available in this build.");
    const earlier = this.forSession(sessionId);
    const at = await this.listen();
    const link: Link = { id: b64(randomBytes(16)), key: new Uint8Array(randomBytes(nacl.secretbox.keyLength)), sessionId, title: lesson.title, expiresAt: Date.now() + LINK_MS, device: null, seq: 0, failures: 0, drafts: new Map(), lastSeen: null };
    this.links.set(link.id, link);
    // The earlier link for this lesson stops working; the listener stays, since the new one needs it.
    if (earlier) this.links.delete(earlier.id);
    const url = `http://${at.host}:${at.port}/p/${link.id}#${b64(link.key)}`;
    return { url, qr: qrModules(url), expiresAt: new Date(link.expiresAt).toISOString() };
  }

  /** The link open for a lesson: whether a phone has connected, and the drafts it sent. */
  status(sessionId: string): { open: true; connected: boolean; expiresAt: string; drafts: PhoneDraft[] } | { open: false } {
    const link = this.forSession(sessionId);
    if (!link) return { open: false };
    return { open: true, connected: link.device !== null, expiresAt: new Date(link.expiresAt).toISOString(), drafts: [...link.drafts.values()] };
  }

  close(sessionId: string): void {
    const link = this.forSession(sessionId);
    if (link) this.end(link);
  }

  /** Stop listening and forget every link. */
  shutdown(): void {
    this.links.clear();
    this.stop();
  }

  private forSession(sessionId: string): Link | null {
    for (const l of this.links.values()) if (l.sessionId === sessionId && l.expiresAt > Date.now()) return l;
    return null;
  }

  private end(link: Link): void {
    this.links.delete(link.id);
    // With no link left, nothing listens on the network.
    if (this.links.size === 0) this.stop();
  }

  private stop(): void {
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
    this.server?.close();
    this.server?.closeAllConnections?.();
    this.server = null;
    this.listening = null;
  }

  private async listen(): Promise<{ host: string; port: number }> {
    if (this.listening) return this.listening;
    const host = (this.opts.address ?? lanAddress)();
    if (!host) throw new Error("This computer isn't on a local network. Connect it to the same Wi-Fi as your phone.");
    const server = createServer((req, res) => {
      this.handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500, HEADERS);
        res.end();
      });
    });
    await new Promise<void>((done, fail) => {
      server.once("error", fail);
      // Only on the local network's own address, and a port the system picks.
      server.listen(0, host, () => done());
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Couldn't start listening for your phone.");
    this.server = server;
    this.listening = { host, port: address.port };
    this.sweep = setInterval(() => {
      for (const l of [...this.links.values()]) if (l.expiresAt <= Date.now()) this.end(l);
    }, 60_000);
    this.sweep.unref();
    return this.listening;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? "/", "http://phone").pathname;
    const page = /^\/p\/([A-Za-z0-9_-]{16,32})$/.exec(path);
    const box = /^\/p\/([A-Za-z0-9_-]{16,32})\/x$/.exec(path);
    const webDir = this.opts.webDir!;
    if (req.method === "GET" && page) {
      // The page is the same for every link and holds nothing of the lesson: what it shows comes encrypted.
      const html = await readFile(join(resolve(webDir), "phone.html")).catch(() => null);
      if (!html) return void res.writeHead(404, HEADERS).end("Not found");
      return void res.writeHead(200, { ...HEADERS, "content-type": MIME[".html"]! }).end(html);
    }
    if (req.method === "GET" && path.startsWith("/assets/")) {
      const file = resolveStaticPath(webDir, path);
      const body = file ? await readFile(file).catch(() => null) : null;
      if (!body) return void res.writeHead(404, HEADERS).end("Not found");
      return void res.writeHead(200, { ...HEADERS, "cache-control": "public, max-age=3600", "content-type": MIME[extname(path)] ?? "application/octet-stream" }).end(body);
    }
    if (req.method === "POST" && box) {
      const link = this.links.get(box[1]!);
      if (!link || link.expiresAt <= Date.now()) return void res.writeHead(410, HEADERS).end("This link has ended.");
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > REQUEST_BYTES) return void res.writeHead(413, HEADERS).end("Too large.");
        chunks.push(chunk as Buffer);
      }
      const reply = this.answer(link, Buffer.concat(chunks).toString("utf8"));
      if (!reply) {
        // Not made with this link's key (or sent before): after a few of these the link ends, once this reply has gone out.
        const last = ++link.failures >= MAX_FAILURES;
        return void res.writeHead(400, HEADERS).end("Bad request.", () => last && this.end(link));
      }
      return void res.writeHead(200, { ...HEADERS, "content-type": "application/json" }).end(reply.body, () => reply.over && this.end(link));
    }
    res.writeHead(404, HEADERS).end("Not found");
  }

  /** Decrypt one request, act on it, and encrypt the reply (`over`: the link ends with it). Null when the request wasn't made with the link's key. */
  private answer(link: Link, body: string): { body: string; over?: boolean } | null {
    let request: { device?: unknown; seq?: unknown; op?: unknown; key?: unknown; text?: unknown };
    try {
      const { n, c } = JSON.parse(body) as { n: string; c: string };
      const nonce = unb64(n);
      if (nonce.length !== nacl.secretbox.nonceLength) return null;
      const plain = nacl.secretbox.open(unb64(c), nonce, link.key);
      if (!plain) return null;
      request = JSON.parse(Buffer.from(plain).toString("utf8"));
    } catch {
      return null;
    }
    const seal = (value: unknown, over = false) => {
      const nonce = new Uint8Array(randomBytes(nacl.secretbox.nonceLength));
      return { body: JSON.stringify({ n: b64(nonce), c: b64(nacl.secretbox(new Uint8Array(Buffer.from(JSON.stringify(value), "utf8")), nonce, link.key)) }), over };
    };
    const device = typeof request.device === "string" && request.device.length >= 16 && request.device.length <= 64 ? request.device : null;
    const seq = typeof request.seq === "number" && Number.isSafeInteger(request.seq) ? request.seq : -1;
    if (!device) return null;
    if (link.device !== null) {
      const a = Buffer.from(link.device);
      const b = Buffer.from(device);
      // The link answers the first phone only: a second one that got hold of the code is told so.
      if (a.length !== b.length || !timingSafeEqual(a, b)) return seal({ error: "other_device" });
    }
    // A request already seen is refused: recording one and sending it again does nothing.
    if (seq <= link.seq) return null;
    link.device = device;
    link.seq = seq;
    link.lastSeen = Date.now();
    const lesson = this.opts.questions(link.sessionId);
    // The lesson is over: the phone is told, and the link ends with this reply.
    if (!lesson) return seal({ error: "ended" }, true);
    if (request.op === "open") {
      return seal({ title: lesson.title, questions: lesson.questions, drafts: [...link.drafts.values()] });
    }
    if (request.op === "answer") {
      const question = lesson.questions.find((q) => q.key === request.key);
      if (!question || !question.typed || typeof request.text !== "string") return seal({ error: "unknown_question" });
      const text = request.text.slice(0, ANSWER_CHARS);
      if (text.trim()) link.drafts.set(question.key, { key: question.key, text, at: new Date().toISOString() });
      else link.drafts.delete(question.key);
      return seal({ ok: true, drafts: [...link.drafts.values()] });
    }
    return seal({ error: "unknown" });
  }
}
