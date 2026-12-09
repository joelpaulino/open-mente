import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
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

// Each call writes five problems, all different, one of them wrong (its check disagrees). `failAt`: the call that fails.
let call = 0;
let failAt = 0;
/** What each call was asked. */
const asked: string[] = [];
const streamer: Streamer = {
  streamSimple: (_model, context) =>
    (async function* (): AsyncGenerator<StreamEvent> {
      asked.push(JSON.stringify(context.messages));
      const n = ++call * 10;
      if (call === failAt) throw new Error("the model is unavailable");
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
let paper: string;
/** Folders the gateway asked the file manager to show. */
const revealed: string[] = [];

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
  paper = store.addConcept(goal.id, { title: "Doubling on paper", pack: "math", masteryCriteria: "Double a number" });
  verifier = new Verifier();
  server = createGateway({ home, store, streamer, verifier, reveal: async (dir) => void revealed.push(dir) });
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

  it("is worded as asked: names and places, the mathematics unchanged (WS8)", async () => {
    const wording = "Use the names Ana, Kofi and Mei; set the problems at a market in Accra.";
    const from = asked.length;
    const { worksheet } = done(await (await send("POST", `/api/goals/${slug}/worksheets`, { conceptIds: [taking], count: 3, wording })).text());
    expect(worksheet.items.length).toBeGreaterThan(0);
    const prompts = asked.slice(from);
    expect(prompts.length).toBeGreaterThan(0);
    for (const p of prompts) expect(p).toContain("Ana, Kofi and Mei");
    expect(prompts[0]).toMatch(/It is about wording only/);
    // Not asked: nothing said of wording.
    const before = asked.length;
    done(await (await send("POST", `/api/goals/${slug}/worksheets`, { conceptIds: [taking], count: 3 })).text());
    expect(asked.slice(before).some((p) => p.includes("Word the problems this way"))).toBe(false);
    expect((await send("POST", `/api/goals/${slug}/worksheets`, { conceptIds: [taking], count: 3, wording: "x".repeat(501) })).status).toBe(400);
  });

  it("deleted, its problems go back to practice, what was answered still counts, and its PDFs go too", async () => {
    // Its PDFs, saved under its code; another worksheet's stays.
    const { code } = (await (await send("GET", `/api/worksheets/${id}`)).json()).worksheet;
    const dir = join(home, "workspace", "goals", slug, "worksheets");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `adding-${code}.pdf`), "%PDF-");
    await writeFile(join(dir, `old-title-${code}.pdf`), "%PDF-");
    await writeFile(join(dir, "friday-quiz-ZZZZZ.pdf"), "%PDF-");
    expect((await send("DELETE", `/api/worksheets/${id}`)).status).toBe(200);
    expect((await send("GET", `/api/worksheets/${id}`)).status).toBe(404);
    expect(await readdir(dir)).toEqual(["friday-quiz-ZZZZZ.pdf"]);
    const practice = await (await send("GET", `/api/concepts/${adding}/practice`)).json();
    expect(practice.items).toHaveLength(3);
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM evidence WHERE concept_id = ?", adding)!.n).toBe(2);
  });

  it("writes a big worksheet a few problems at a time, and says so when fewer came through than asked", async () => {
    const before = call;
    const { worksheet } = done(await (await send("POST", `/api/goals/${slug}/worksheets`, { conceptIds: [taking], count: 20 })).text());
    expect(worksheet.items).toHaveLength(20);
    expect(worksheet).not.toHaveProperty("asked");
    expect(call - before).toBeGreaterThanOrEqual(5); // four good problems a call: never one call for all twenty
    expect(new Set(worksheet.items.map((i: { prompt: string }) => i.prompt)).size).toBe(20);
    // A writer that stops giving anything usable: what was made is kept, and the page is told how many were asked for.
    const short = store.db.tx(() => store.createWorksheet(store.getGoal(slug).id, "Short", [store.addItem(adding, "math", "numeric", { type: "numeric", prompt: "Compute $1 + 1$.", answer: "2", check: "1 + 1", solution: "Add them.", hints: [], difficulty: 1 }, 1, null)], 5));
    expect((await (await send("GET", `/api/worksheets/${short.id}`)).json()).worksheet.asked).toBe(5);
  });

  it("keeps nothing when it can't be finished: a failure on a later concept leaves no stray problems", async () => {
    const items = () => store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM items")!.n;
    const sheets = () => store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM worksheets")!.n;
    const [had, sheetsBefore] = [items(), sheets()];
    failAt = call + 3; // the first concept is written (two calls), then the second concept's writer fails
    const sse = await (await send("POST", `/api/goals/${slug}/worksheets`, { conceptIds: [adding, taking], count: 10 })).text();
    failAt = 0;
    expect(sse).toContain("event: error");
    expect(sse).not.toContain("event: done");
    expect([items(), sheets()]).toEqual([had, sheetsBefore]);
  });

  it("gives every concept chosen a problem, or refuses", async () => {
    const res = await send("POST", `/api/goals/${slug}/worksheets`, { conceptIds: [adding, taking], count: 3 });
    expect(res.status).toBe(200);
    expect(done(await res.text()).worksheet.items.map((i: { concept: string }) => i.concept)).toEqual(["Adding", "Adding", "Taking away"]);
    const third = store.addConcept(store.getGoal(slug).id, { title: "Doubles on paper", pack: "math", masteryCriteria: "Double a number" });
    const fourth = store.addConcept(store.getGoal(slug).id, { title: "Halving", pack: "math", masteryCriteria: "Halve a number" });
    expect((await send("POST", `/api/goals/${slug}/worksheets`, { conceptIds: [adding, taking, third, fourth], count: 3 })).status).toBe(400);
  });

  it("a worksheet whose problems are all gone goes with them", async () => {
    const goalId = store.getGoal(slug).id;
    const gone = store.addConcept(goalId, { title: "Counting on", pack: "math", masteryCriteria: "Count on" });
    const w = store.db.tx(() => store.createWorksheet(goalId, "Soon empty", [store.addItem(gone, "math", "numeric", { type: "numeric", prompt: "Compute $2 + 2$.", answer: "4", check: "2 + 2", solution: "Add them.", hints: [], difficulty: 1 }, 1, null)]));
    store.db.run("DELETE FROM concepts WHERE id = ?", gone);
    expect((await (await send("GET", `/api/goals/${slug}/worksheets`)).json()).worksheets.some((x: { id: string }) => x.id === w.id)).toBe(false);
    expect((await send("GET", `/api/worksheets/${w.id}`)).status).toBe(404);
  });

  it("as a PDF: the file itself, or saved in the goal's folder and shown there; no model is called", async () => {
    const [w] = (await (await send("GET", `/api/goals/${slug}/worksheets`)).json()).worksheets;
    const before = call;
    const file = await send("GET", `/api/worksheets/${w.id}/pdf`);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("application/pdf");
    expect(file.headers.get("content-disposition")).toMatch(new RegExp(`filename=".+-${w.code}\\.pdf"`));
    expect(Buffer.from(await file.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
    const saved = await (await send("POST", `/api/worksheets/${w.id}/pdf`, {})).json();
    expect(saved).toMatchObject({ file: expect.stringMatching(new RegExp(`-${w.code}\\.pdf$`)), shown: true, plainMath: false });
    expect(revealed.at(-1)).toBe(join(home, "workspace", "goals", slug, "worksheets"));
    expect((await readFile(join(revealed.at(-1)!, saved.file))).subarray(0, 5).toString()).toBe("%PDF-");
    expect(call).toBe(before);
    expect((await send("GET", "/api/worksheets/nope/pdf")).status).toBe(404);
  });

  it("results from paper: a mark made by hand is the problem's first answer, counts in full, and is kept as marked by hand", async () => {
    const goalId = store.getGoal(slug).id;
    const add = (k: number) => store.addItem(paper, "math", "numeric", { type: "numeric", prompt: `Compute $${k} + ${k}$.`, answer: String(2 * k), check: `${k} + ${k}`, solution: "Add them.", hints: [], difficulty: 1 }, 1, null);
    const [a, b, c, d] = [1, 2, 3, 4].map(add) as [string, string, string, string];
    const w = store.db.tx(() => store.createWorksheet(goalId, "On paper", [a, b, c, d]));
    const other = add(5); // of the same concept, but not on the worksheet
    const before = call;

    expect((await send("POST", `/api/worksheets/${w.id}/marks`, { marks: [{ itemId: other, mark: "right" }] })).status).toBe(404);
    expect((await send("POST", `/api/worksheets/${w.id}/marks`, { marks: [{ itemId: a, mark: "perfect" }] })).status).toBe(400);
    expect((await send("POST", `/api/worksheets/${w.id}/marks`, { marks: [] })).status).toBe(400);
    expect((await send("POST", `/api/worksheets/nope/marks`, { marks: [{ itemId: a, mark: "right" }] })).status).toBe(404);
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM evidence WHERE concept_id = ?", paper)!.n).toBe(0);

    const first = await (await send("POST", `/api/worksheets/${w.id}/marks`, { marks: [{ itemId: a, mark: "right" }, { itemId: b, mark: "partly" }, { itemId: c, mark: "wrong" }] })).json();
    expect(first).toMatchObject({ recorded: 3, skipped: 0, worksheet: { result: { problems: 4, answered: 3, right: 1 } } });
    expect(first.worksheet.items[0].attempts[0]).toMatchObject({ kind: "answer", correct: true, feedback: "Marked by hand from paper: right." });
    expect(store.db.all<{ score: number; grader: string; weight: number; note: string }>("SELECT score, grader, weight, note FROM evidence WHERE concept_id = ? ORDER BY score DESC", paper)).toEqual([
      { score: 1, grader: "deterministic", weight: 1, note: "marked by hand" },
      { score: 0.5, grader: "deterministic", weight: 1, note: "marked by hand" },
      { score: 0, grader: "deterministic", weight: 1, note: "marked by hand" },
    ]);

    // A problem answered already keeps its first answer: a second mark, or a mark after an answer here, changes nothing.
    await send("POST", `/api/items/${d}/attempt`, { response: "8" });
    const again = await (await send("POST", `/api/worksheets/${w.id}/marks`, { marks: [{ itemId: a, mark: "wrong" }, { itemId: d, mark: "wrong" }] })).json();
    expect(again).toMatchObject({ recorded: 0, skipped: 2, worksheet: { result: { problems: 4, answered: 4, right: 2 } } });
    expect(store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM evidence WHERE concept_id = ?", paper)!.n).toBe(4);
    expect(store.item(a).attempts).toHaveLength(1);

    // Multiple choice answered here counts half (a guess can be right); marked by hand it counts in full: the marker saw the work.
    const pick = () => store.addItem(paper, "math", "choice", { type: "choice", prompt: "Simplify $6/8$.", options: ["$3/4$", "$4/3$", "$1/4$"], values: ["3/4", "4/3", "1/4"], correct: 0, mistakes: [null, "Upside down.", "Subtracted."], check: "Rational(6, 8)", solution: "Halve both.", hints: [], difficulty: 1 }, 1, null);
    const [onScreen, byHand] = [pick(), pick()];
    const w2 = store.db.tx(() => store.createWorksheet(goalId, "Choices", [onScreen, byHand]));
    expect(await (await send("POST", `/api/items/${onScreen}/attempt`, { response: "0" })).json()).toMatchObject({ counted: true });
    await send("POST", `/api/worksheets/${w2.id}/marks`, { marks: [{ itemId: byHand, mark: "right" }] });
    const weight = (item: string) => store.db.get<{ weight: number }>("SELECT weight FROM evidence WHERE artifact_ref = ?", `item:${item}`)!.weight;
    expect([weight(onScreen), weight(byHand)]).toEqual([0.5, 1]);
    expect(call).toBe(before); // no model is called
  });

  it("says what making one would take: more for more concepts, and for more problems", async () => {
    const tokens = async (q: string) => ((await (await send("GET", `/api/goals/${slug}/worksheets/estimate?${q}`)).json()).estimate as { tokens: [number, number] } | null)?.tokens[1] ?? null;
    const [small, wide, big] = [await tokens("concepts=1&count=5"), await tokens("concepts=3&count=5"), await tokens("concepts=1&count=20")];
    expect(small).not.toBeNull();
    expect(wide!).toBeGreaterThan(small!);
    expect(big!).toBeGreaterThan(small!);
  });
});
