import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGateway, listen, resolveStaticPath } from "./server.ts";

let dir: string;
let server: Server;
let base: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "om-gw-"));
  await mkdir(join(dir, "web", "assets"), { recursive: true });
  await writeFile(join(dir, "web", "index.html"), "<!doctype html><p>index</p>");
  await writeFile(join(dir, "web", "assets", "app.js"), "console.log(1)");
await writeFile(join(dir, "web", "assets", "worker.mjs"), "console.log(1)");
  await writeFile(join(dir, "secret.txt"), "nope");
  server = createGateway({ webDir: join(dir, "web"), home: join(dir, "home"), streamer: { streamSimple: () => (async function* () {})() } });
  base = `http://127.0.0.1:${await listen(server, 0)}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await rm(dir, { recursive: true, force: true });
});

describe("gateway", () => {
  it("reports health", async () => {
    const res = await fetch(`${base}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, runtime: "node" });
  });

  it("returns JSON 404 for unknown API routes", async () => {
    const res = await fetch(`${base}/api/nope`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ ok: false });
  });

  it("serves static assets with a content type", async () => {
    const res = await fetch(`${base}/assets/app.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/javascript");
  });

  it("serves module workers (.mjs) as JavaScript", async () => {
    const res = await fetch(`${base}/assets/worker.mjs`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/javascript");
  });

  it("falls back to index.html for app routes", async () => {
    const res = await fetch(`${base}/goals/linear-algebra`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("index");
  });

  it("404s missing files that have an extension", async () => {
    expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404);
  });

  it("never serves files outside the web dir", async () => {
    const res = await fetch(`${base}/..%2Fsecret.txt`);
    expect(await res.text()).not.toContain("nope");
  });
});

describe("resolveStaticPath", () => {
  it("rejects traversal and null bytes", () => {
    expect(resolveStaticPath("/srv/web", "/../etc/passwd")).toBe("/srv/web/etc/passwd");
    expect(resolveStaticPath("/srv/web", "/%2e%2e/%2e%2e/etc/passwd")).toBe("/srv/web/etc/passwd");
    expect(resolveStaticPath("/srv/web", "/a%00b")).toBeNull();
    expect(resolveStaticPath("/srv/web", "/%E0%A4%A")).toBeNull();
  });
});
