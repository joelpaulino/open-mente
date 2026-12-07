import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context, Model } from "@openclaw/ai";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigSchema, saveConfig } from "../../config.ts";
import type { StreamEvent, Streamer } from "../../models/runtime.ts";
import { createGateway, listen } from "../../server.ts";
import { statePath } from "../../state/db.ts";
import { Store } from "../../state/store.ts";
import { Verifier } from "../../verify/verifier.ts";
import { isTrivialQuantityCheck } from "./items.ts";

// Multiple-choice options keep the order they were written in here: the shuffle (choice.test.ts) would move the keys these tests script.
beforeEach(() => void vi.spyOn(Math, "random").mockReturnValue(0.999));

const ITEMS = [
  // ✓ quantity
  { type: "quantity", prompt: "A ball is dropped from 20 m. How long until it lands? Use g = 9.8 m/s².", answer: "2.02 s", check: "sqrt(2*20*meter/(9.8*meter/second**2))", solution: "$t=\\sqrt{2h/g}$.", hints: [], difficulty: 2 },
  // ✗ quantity: stated answer wrong
  { type: "quantity", prompt: "A car accelerates from rest at 2 m/s² for 5 s. How fast is it going?", answer: "12 m/s", check: "2*meter/second**2 * 5*second", solution: "v = at.", hints: [], difficulty: 1 },
  // ✗ quantity: trivial check
  { type: "quantity", prompt: "What is the molar mass of water?", answer: "18.02 g/mol", check: "18.02*gram/mole", solution: "2(1.008)+16.00", hints: [], difficulty: 1 },
  // ✓ equation (coefficients computed by code)
  { type: "equation", prompt: "Balance the combustion of propane.", reactants: ["C3H8", "O2"], products: ["CO2", "H2O"], solution: "Balance C, then H, then O.", hints: [], difficulty: 2 },
  // ✗ equation: already balanced as written
  { type: "equation", prompt: "Balance HCl + NaOH → NaCl + H2O.", reactants: ["HCl", "NaOH"], products: ["NaCl", "H2O"], solution: "It already is.", hints: [], difficulty: 1 },
  // ✓ choice (independent check agrees)
  { type: "choice", prompt: "Which organelle makes most of a cell's ATP?", options: ["Ribosome", "Mitochondrion", "Golgi apparatus", "Nucleus"], correct: 1, solution: "Mitochondria run cellular respiration.", hints: [], difficulty: 1 },
  // ✗ choice (independent check disagrees: key is wrong)
  { type: "choice", prompt: "What is the SI unit of force?", options: ["Joule", "Watt", "Newton", "Pascal"], correct: 0, solution: "Force is measured in newtons.", hints: [], difficulty: 1 },
  // ✓ short
  { type: "short", prompt: "Explain why ice floats on water.", rubric: ["Ice is less dense than liquid water", "Hydrogen bonds hold ice in an open lattice"], solution: "Ice's lattice is less dense, so it floats.", hints: [], difficulty: 2 },
];

function reply(ctx: Context): string {
  const sys = ctx.systemPrompt ?? "";
  if (sys.includes("personal science tutor")) return "```json\n" + JSON.stringify({ items: ITEMS }) + "\n```";
  if (sys.includes("taking a quiz")) return JSON.stringify({ answers: [1, 2] }); // agrees with #1, disagrees with #2's key
  if (sys.includes("short written answer")) return JSON.stringify({ score: 0.5, feedback: "You named density; why is ice less dense?", misconception: null });
  return "{}";
}
const streamer: Streamer = {
  streamSimple: (_m: Model, ctx: Context) =>
    (async function* (): AsyncGenerator<StreamEvent> {
      yield { type: "text_delta", delta: reply(ctx) };
      yield { type: "done", reason: "stop" };
    })(),
};

let home: string;
let store: Store;
let verifier: Verifier;
let server: Server;
let base: string;
let conceptId: string;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "om-science-"));
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
  store = new Store(statePath(home));
  store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 60 }] });
  const goal = store.createGoal({ kind: "exam", statement: "Pass AP Chemistry", deadline: "2027-05-10", weeklyHours: 4, targetLevel: "working", mode: "relaxed", language: "en" });
  conceptId = store.addConcept(goal.id, { title: "Stoichiometry and kinematics", pack: "science", masteryCriteria: "Solve unit-bearing problems" });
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

const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("science items", () => {
  it("spots checks that just write the answer down", () => {
    expect(isTrivialQuantityCheck("18.02*gram/mole")).toBe(true);
    expect(isTrivialQuantityCheck("molar_mass('H2O')")).toBe(false);
    expect(isTrivialQuantityCheck("sqrt(2*20*meter/(9.8*meter/second**2))")).toBe(false);
    expect(isTrivialQuantityCheck("2*meter/second**2 * 5*second")).toBe(false); // a real computation
    expect(isTrivialQuantityCheck("9.8*meter/second**2")).toBe(true);
  });
});

describe("science practice", { timeout: 180_000 }, () => {
  let items: { id: string; type: string; options?: string[]; reactants?: string[]; coefficients?: number[] }[];

  it("keeps only proven problems: units checked, equations balanced by code, multiple choice cross-checked", async () => {
    const sse = await (await post(`/api/concepts/${conceptId}/practice`, { count: 8 })).text();
    const done = JSON.parse(/event: done\ndata: (.*)\n/.exec(sse)![1]!);
    items = done.items;
    expect(items.map((i) => i.type)).toEqual(["quantity", "equation", "choice", "short"]);
    expect(sse).toMatch(/stated answer 12 m\/s != computed 10/);
    expect(sse).toMatch(/restates the answer/);
    expect(sse).toMatch(/already balanced/);
    expect(sse).toMatch(/independent check chose a different answer/);
    // Before an attempt: options and species are shown; keys, checks and coefficients aren't.
    expect(items[2]!.options).toHaveLength(4);
    expect(items[1]!.reactants).toEqual(["C3H8", "O2"]);
    const raw = JSON.stringify(items);
    for (const secret of ['"answer"', '"check"', '"correct"', '"coefficients"', '"rubric"', '"solution"']) expect(raw).not.toContain(secret);
  });

  it("grades each type and records evidence with the right grader", async () => {
    const [quantity, equation, choice, short] = items;
    const missingUnit = await (await post(`/api/items/${quantity!.id}/attempt`, { response: "2.02" })).json();
    expect(missingUnit).toMatchObject({ correct: false, score: 0.5, counted: true });
    expect(missingUnit.feedback).toMatch(/needs a unit/);
    expect(missingUnit.item.answer).toBe("2.02 s");

    const balanced = await (await post(`/api/items/${equation!.id}/attempt`, { response: "1, 5, 3, 4" })).json();
    expect(balanced).toMatchObject({ correct: true });
    expect(balanced.item.coefficients).toEqual([1, 5, 3, 4]);

    const picked = await (await post(`/api/items/${choice!.id}/attempt`, { response: "3" })).json();
    expect(picked).toMatchObject({ correct: false });
    expect(picked.feedback).toMatch(/Mitochondrion/);
    expect(picked.item.correctIndex).toBe(1);

    const written = await (await post(`/api/items/${short!.id}/attempt`, { response: "Because ice is less dense." })).json();
    expect(written).toMatchObject({ score: 0.5, grader: "llm" });
    expect(written.item.rubric).toHaveLength(2);

    const evidence = store.db.all<{ kind: string; score: number; grader: string }>("SELECT kind, score, grader FROM evidence ORDER BY id");
    expect(evidence).toEqual([
      { kind: "problem", score: 0.5, grader: "deterministic" },
      { kind: "problem", score: 1, grader: "deterministic" },
      { kind: "problem", score: 0, grader: "deterministic" },
      { kind: "explain", score: 0.5, grader: "llm" },
    ]);
  });
});

describe("temperatures and significant figures (S4)", { timeout: 180_000 }, () => {
  const grade = (response: string, expected: string, sig: number | null = null) =>
    verifier.call<{ correct: boolean; score: number; feedback: string }>("om_grade_quantity", [response, expected, 0.01, sig]);
  const check = (code: string, stated: string) => verifier.call<{ ok: boolean; reason: string | null }>("om_check_quantity", [code, stated, 0.01]);

  it("reads °C and °F as temperatures (not coulombs), accepts kelvin, and compares in degrees", async () => {
    expect(await grade("25 °C", "25 °C")).toMatchObject({ correct: true });
    expect(await grade("298.15 K", "25 °C")).toMatchObject({ correct: true });
    expect(await grade("77 °F", "25 °C")).toMatchObject({ correct: true });
    expect((await grade("28 °C", "25 °C")).correct).toBe(false); // 1% of 298 K would have allowed this
    expect((await grade("25 C", "25 °C")).correct).toBe(false); // bare C is coulombs
    // Review of #28: kelvin rounding near 0 °C, other spellings, a bare ° in the expected scale.
    expect(await grade("0 °C", "273 K")).toMatchObject({ correct: true });
    expect(await grade("278 K", "5 °C")).toMatchObject({ correct: true });
    for (const r of ["25 ºC", "25 ℃", "25 deg C", "25°"]) expect((await grade(r, "25 °C")).correct).toBe(true);
    expect(await grade("77°", "77 °F")).toMatchObject({ correct: true });
    expect((await grade("30 °C", "25 °C")).feedback).toMatch(/30 °C/);
  });

  it("lets generated checks compute temperatures", async () => {
    expect(await check("celsius(100)", "373.15 K")).toMatchObject({ ok: true });
    expect(await check("fahrenheit(212)", "100 °C")).toMatchObject({ ok: true });
    expect((await check("celsius(90)", "100 °C")).ok).toBe(false);
    expect((await check("celsius(30)", "301 K")).ok).toBe(false); // compared in degrees, like grading
    expect((await check("7*kelvin", "5 K")).ok).toBe(false); // a temperature change in K stays strict
    expect((await check("6*kelvin", "4.2 K")).ok).toBe(false);
    expect((await check("5*kelvin", "5 K")).ok).toBe(true);
    expect((await check("celsius(90)", "100 °C")).reason).toMatch(/computed 90 °C/);
  });

  it("grades significant figures when the problem asks for them", async () => {
    expect(await grade("0.0250 g", "0.025 g", 3)).toMatchObject({ correct: true, score: 1 });
    expect(await grade("0.025 g", "0.025 g", 3)).toMatchObject({ correct: false, score: 0.75, feedback: expect.stringMatching(/3 significant figures \(you gave 2\)/) });
    expect(await grade("2.50e3 J", "2500 J", 3)).toMatchObject({ correct: true });
    expect(await grade("2500 J", "2500 J")).toMatchObject({ correct: true }); // not asked: any precision
    expect(await grade("300. m", "300 m", 3)).toMatchObject({ correct: true }); // a trailing point makes zeros significant
  });
});
