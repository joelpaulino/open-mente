import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { Verifier } from "../verify/verifier.ts";
import { shareOut } from "./worksheets.ts";

// Each call writes more problems than asked, all different, one of them wrong (its check disagrees).
let call = 0;
const streamer: Streamer = {
  streamSimple: () =>
    (async function* (): AsyncGenerator<StreamEvent> {
      const n = ++call * 10;
      const items = [1, 2, 3, 4].map((k) => ({ type: "numeric", prompt: `Compute $${n + k} + ${k}$.`, answer: String(n + 2 * k), check: `${n + k} + ${k}`, solution: "Add them.", hints: [], difficulty: 1 }));
      items.push({ type: "numeric", prompt: `Compute $${n} \\times 2$.`, answer: String(n * 2 + 1), check: `${n} * 2`, solution: "Double.", hints: [], difficulty: 1 });
      yield { type: "text_delta", delta: "```json\n" + JSON.stringify({ items }) + "\n```" };
      yield { type: "done", reason: "stop" };
    })(),
};

let home: string;
let store: Store;
let verifier: Verifier;
let server: Server;
let base: string;
let slug: string;
let adding: string;
let taking: string;
let topic: string;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "om-sheet-"));
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
  store = new Store(statePath(home));
  store.saveProfile({ name: "Maya", language: "en", timezone: "UTC", grade: "2", slots: [{ weekday: 1, start: "18:00", minutes: 60 }] });
  const goal = store.createGoal({ kind: "competence", statement: "Arithmetic", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
  slug = goal.slug;
  adding = store.addConcept(goal.id, { title: "Adding", pack: "math", masteryCriteria: "Add two numbers" });
  taking = store.addConcept(goal.id, { title: "Taking away", pack: "math", masteryCriteria: "Subtract two numbers" });
  topic = store.addConcept(goal.id, { title: "Speaking up", pack: "general", masteryCriteria: "Say it aloud" });
  verifier = new Verifier();
  server = createGateway({ home, store, streamer, verifier });
  base = `http://127.0.0.1:${await listen(server, 0)}`;
}, 180_000);
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await verifier.close();
  store.close();
  await rm(home, { recursive: true, force: true });
});

const send = (method: string, path: string, body?: unknown) => fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const done = (sse: string) => JSON.parse(/event: done\ndata: (.*)\n/.exec(sse)![1]!);

describe("worksheets (D103, WS1)", { timeout: 180_000 }, () => {
  let id: string;

  it("shares the problems out over the concepts", () => {
    expect(shareOut(10, 3)).toEqual([4, 3, 3]);
    expect(shareOut(5, 2)).toEqual([3, 2]);
    expect(shareOut(3, 6)).toEqual([1, 1, 1, 0, 0, 0]);
  });

  it("refuses what can't be on a worksheet", async () => {
    expect((await send("POST", `/api/goals/${slug}/worksheets`, { conceptIds: [], count: 5 })).status).toBe(400);
    expect((await send("POST", `/api/goals/${slug}/worksheets`, { conceptIds: [adding], count: 50 })).status).toBe(400);
    expect((await send("POST", `/api/goals/${slug}/worksheets`, { conceptIds: ["nope"], count: 5 })).status).toBe(404);
    // A concept with no practice of its own.
    expect((await send("POST", `/api/goals/${slug}/worksheets`, { conceptIds: [topic], count: 5 })).status).toBe(409);
    expect((await send("GET", "/api/worksheets/nope")).status).toBe(404);
    expect((await (await send("GET", `/api/goals/${slug}/worksheets`)).json()).worksheets).toEqual([]);
  });

  it("makes a fixed set of proven problems, concept by concept, in order", async () => {
    const sse = await (await send("POST", `/api/goals/${slug}/worksheets`, { conceptIds: [adding, taking], count: 5 })).text();
    expect(sse).toContain("event: progress");
    const { worksheet, asked, rejected } = done(sse);
    id = worksheet.id;
    expect(asked).toBe(5);
    expect(rejected).toBe(2); // each concept's wrong problem was thrown out by the checker
    expect(worksheet).toMatchObject({ title: "Adding and 1 more", band: "k2", goal: { slug }, result: { problems: 5, answered: 0, right: 0 } });
    expect(worksheet.code).toMatch(/^[A-Z2-9]{5}$/);
    expect(worksheet.items.map((i: { concept: string }) => i.concept)).toEqual(["Adding", "Adding", "Adding", "Taking away", "Taking away"]);
    // As on the practice page: no answer before it is attempted.
    expect(JSON.stringify(worksheet.items)).not.toContain('"answer"');
    expect(JSON.stringify(worksheet.items)).not.toContain('"check"');
    // Found by its code too (it is printed on the sheet), in either case.
    expect((await (await send("GET", `/api/worksheets/${worksheet.code.toLowerCase()}`)).json()).worksheet.id).toBe(id);
  });

  it("its problems are answered on the worksheet, not on the practice page, and count as practice does", async () => {
    const practice = await (await send("GET", `/api/concepts/${adding}/practice`)).json();
    expect(practice.items).toEqual([]);
    const { worksheet } = await (await send("GET", `/api/worksheets/${id}`)).json();
    const [first, second] = worksheet.items;
    const sum = /\$(\d+) \+ (\d+)\$/.exec(first.prompt)!.slice(1).reduce((a: number, b: string) => a + Number(b), 0);
    const right = await (await send("POST", `/api/items/${first.id}/attempt`, { response: String(sum) })).json();
    expect(right).toMatchObject({ correct: true, counted: true });
    await send("POST", `/api/items/${second.id}/attempt`, { response: "0" });
    const after = (await (await send("GET", `/api/worksheets/${id}`)).json()).worksheet;
    expect(after.result).toEqual({ problems: 5, answered: 2, right: 1 });
    expect(after.items[0].solution).toBe("Add them."); // shown once attempted
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM evidence WHERE concept_id = ?", adding)!.n).toBe(2);
    expect((await (await send("GET", `/api/goals/${slug}/worksheets`)).json()).worksheets).toMatchObject([{ id, title: "Adding and 1 more", problems: 5, answered: 2, right: 1 }]);
  });

  it("a second worksheet on the same concept is given new problems, and a title when one is asked for", async () => {
    const { worksheet } = done(await (await send("POST", `/api/goals/${slug}/worksheets`, { conceptIds: [adding], count: 3, title: " Friday quiz " })).text());
    expect(worksheet.title).toBe("Friday quiz");
    const before = (await (await send("GET", `/api/worksheets/${id}`)).json()).worksheet.items.map((i: { prompt: string }) => i.prompt);
    expect(worksheet.items.some((i: { prompt: string }) => before.includes(i.prompt))).toBe(false);
    expect((await (await send("GET", `/api/goals/${slug}/worksheets`)).json()).worksheets.map((w: { title: string }) => w.title)).toEqual(["Friday quiz", "Adding and 1 more"]);
  });

  it("removed, its problems go back to practice and what was answered still counts", async () => {
    expect((await send("DELETE", `/api/worksheets/${id}`)).status).toBe(200);
    expect((await send("GET", `/api/worksheets/${id}`)).status).toBe(404);
    const practice = await (await send("GET", `/api/concepts/${adding}/practice`)).json();
    expect(practice.items).toHaveLength(3);
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM evidence WHERE concept_id = ?", adding)!.n).toBe(2);
  });

  it("says what making one would take, by how many concepts it covers", async () => {
    const one = await (await send("GET", `/api/goals/${slug}/worksheets/estimate?concepts=1`)).json();
    const three = await (await send("GET", `/api/goals/${slug}/worksheets/estimate?concepts=3`)).json();
    expect(one).toHaveProperty("estimate");
    expect(three).toHaveProperty("estimate");
  });
});
