import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { handlePhone } from "./api/phone.ts";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { ZodError, z } from "zod";
import { checkLocalRequest, HttpError } from "./api/http.ts";
import { handleLearner, type LearnerDeps } from "./api/learner.ts";
import { handlePlan } from "./api/plan.ts";
import { handlePractice, type PracticeDeps } from "./api/practice.ts";
import { handleWorksheets } from "./api/worksheets.ts";
import { handleSession, type SessionDeps } from "./api/session.ts";
import { handleQueue } from "./api/queue.ts";
import { handleSetup, type SetupDeps } from "./api/setup.ts";
import { handleUsage, type UsageDeps } from "./api/usage.ts";
import { handleArt, type ArtDeps } from "./api/art.ts";
import { handleAssessments, type AssessmentDeps } from "./api/assessments.ts";
import { handleStanding, type StandingDeps } from "./api/standing.ts";
import { handleLibrary } from "./api/library.ts";
import { handleNotes } from "./api/notes.ts";
import { handleSpace } from "./api/space.ts";
import { handleGoalTutor } from "./api/goal-tutor.ts";
import { handleAdvisor } from "./api/advisor.ts";
import { handleDocument } from "./api/document.ts";
import { DRAWINGS_MAX, drawingsIn } from "./draw/drawings.ts";
import { handleExplanations } from "./api/explanations.ts";
import { handleConnections, type ConnectionsApiDeps } from "./api/connections.ts";

export const VERSION = "0.1.0";

export interface GatewayOptions extends SetupDeps, LearnerDeps, PracticeDeps, SessionDeps, UsageDeps, ArtDeps, AssessmentDeps, StandingDeps, ConnectionsApiDeps {
  /** Directory holding the built web UI. When absent, only the API is served. */
  webDir?: string;
  /** Links for answering a lesson from a phone (PH1). Without one, that isn't offered. */
  phone?: import("./phone/phone.ts").PhoneLinks;
  /** How the reader downloads a page (RD1); tests replace it. */
  fetchPage?: import("./library/reader.ts").Fetch;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  // Module workers (pdf.js) are .mjs; browsers refuse a module served with another type.
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

function runtimeName(): string {
  return "Bun" in globalThis ? "bun" : "node";
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": MIME[".json"], "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** Resolve a URL path inside webDir; returns null if it escapes the directory. */
export function resolveStaticPath(webDir: string, urlPath: string): string | null {
  const root = resolve(webDir);
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const target = resolve(root, "." + normalize("/" + decoded));
  return target === root || target.startsWith(root + sep) ? target : null;
}

async function serveStatic(webDir: string, urlPath: string, res: ServerResponse): Promise<void> {
  const candidate = resolveStaticPath(webDir, urlPath);
  if (candidate === null) {
    res.writeHead(400).end("Bad request");
    return;
  }
  let file = candidate;
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) {
    // SPA fallback: unknown routes without a file extension get index.html.
    if (extname(urlPath) !== "") {
      res.writeHead(404).end("Not found");
      return;
    }
    file = join(resolve(webDir), "index.html");
  }
  try {
    const body = await readFile(file);
    const isIndex = file.endsWith("index.html");
    res.writeHead(200, {
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
      "cache-control": isIndex ? "no-store" : "public, max-age=31536000, immutable",
    });
    res.end(body);
  } catch {
    res.writeHead(404).end("Not found");
  }
}

async function handle(opts: GatewayOptions, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (url.pathname === "/api/health") {
    sendJson(res, 200, { ok: true, version: VERSION, runtime: runtimeName() });
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    const blocked = checkLocalRequest(req);
    if (blocked) throw blocked;
    if (url.pathname.startsWith("/api/setup/") && (await handleSetup(opts, req, res, url.pathname))) return;
    // Drawings made by code (LR4): the lines of a lesson's or problem's draw block, drawn. No model, nothing stored.
    if (url.pathname === "/api/drawings" && req.method === "GET") {
      sendJson(res, 200, { drawings: drawingsIn(url.searchParams.get("block") ?? "", DRAWINGS_MAX - drawingsIn(url.searchParams.get("before") ?? "").length) });
      return;
    }
    if (await handlePlan(opts, req, res, url.pathname)) return;
    if (await handlePractice(opts, req, res, url.pathname)) return;
    if (await handleWorksheets(opts, req, res, url.pathname)) return;
    if (await handlePhone(opts, req, res, url.pathname)) return;
    if (await handleSession(opts, req, res, url.pathname)) return;
    if (await handleQueue(opts, req, res, url.pathname)) return;
    if (await handleUsage(opts, req, res, url)) return;
    if (await handleArt(opts, req, res, url.pathname)) return;
    if (await handleAssessments(opts, req, res, url.pathname)) return;
    if (await handleStanding(opts, req, res, url.pathname)) return;
    if (await handleSpace(opts, req, res, url.pathname)) return;
    if (await handleGoalTutor(opts, req, res, url.pathname)) return;
    if (await handleAdvisor(opts, req, res, url.pathname)) return;
    if (await handleDocument(opts, req, res, url.pathname)) return;
    if (await handleLibrary(opts, req, res, url.pathname)) return;
    if (await handleNotes(opts, req, res, url)) return;
    if (await handleExplanations(opts, req, res, url.pathname)) return;
    if (await handleConnections(opts, req, res, url.pathname)) return;
    if (await handleLearner(opts, req, res, url.pathname)) return;
    sendJson(res, 404, { ok: false, error: "not_found" });
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405).end("Method not allowed");
    return;
  }
  if (!opts.webDir) {
    res.writeHead(200, { "content-type": MIME[".html"] });
    res.end("<!doctype html><title>OpenMente</title><p>OpenMente gateway is running. No web UI configured.</p>");
    return;
  }
  await serveStatic(opts.webDir, url.pathname, res);
}

export function createGateway(opts: GatewayOptions): Server {
  return createServer((req, res) => {
    handle(opts, req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.status, { ok: false, error: err.code, message: err.message });
      } else if (err instanceof ZodError) {
        sendJson(res, 400, { ok: false, error: "invalid_request", message: z.prettifyError(err) });
      } else {
        console.error("[gateway] request failed", err);
        sendJson(res, 500, { ok: false, error: "internal", message: "Something went wrong in the gateway." });
      }
    });
  });
}

/** Start listening on 127.0.0.1. Port 0 picks a free port. Resolves with the bound port. */
export function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolvePort, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      if (addr === null || typeof addr === "string") {
        reject(new Error("unexpected server address"));
        return;
      }
      resolvePort(addr.port);
    });
  });
}
