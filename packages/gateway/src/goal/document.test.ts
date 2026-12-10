import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { Streamer } from "../models/runtime.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store, type Goal } from "../state/store.ts";
import { documentForConcept, figuresDir, lessonDocumentTokens, planningSourcesWithDocument } from "./document.ts";

let home: string;
let store: Store;
let server: Server;
let base: string;
let goal: Goal;
const json = { "content-type": "application/json" };
const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: "POST", headers: json, body: JSON.stringify(body) });
const PAGES = [
  "Microeconomics, an introductory course.\nContents: supply and demand, elasticity, market structures.",
  "Chapter 1. Supply and demand\nThe demand curve slopes down: at a lower price, buyers want more. The supply curve slopes up.\nFigure 1: Supply and demand curves crossing at the equilibrium price.",
  "Chapter 2. Elasticity\nPrice elasticity of demand measures how much the quantity demanded responds to a change in price.\nFigure 2: An elastic and an inelastic demand curve.",
  "Chapter 3. Market structures\nPerfect competition, monopoly and oligopoly differ in how many sellers there are.",
];
const image = Buffer.from("ffd8ffe000104a46494600010100000100010000ffd9", "hex");

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-document-"));
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
  store = new Store(statePath(home));
  goal = store.createGoal({ kind: "competence", statement: "Understand introductory microeconomics", weeklyHours: 4, targetLevel: "proficient", mode: "relaxed", language: "en" });
  server = createGateway({ home, store, streamer: { streamSimple: () => (async function* () {})() } as unknown as Streamer });
  base = `http://127.0.0.1:${await listen(server, 0)}`;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  store.close();
  await rm(home, { recursive: true, force: true });
});

describe("a goal's course document (D97)", () => {
  it("keeps the document page by page and its figures as images, and serves them", async () => {
    expect((await post(`/api/goals/${goal.slug}/figures`, { page: 2, caption: "c", width: 10, height: 10, contentType: "image/jpeg", data: image.toString("base64") })).status).toBe(409); // no document yet
    const saved = await (await post(`/api/goals/${goal.slug}/document`, { title: "Micro 101", pages: PAGES })).json();
    expect(saved.document).toMatchObject({ title: "Micro 101", pages: 4, figures: 0 });
    const fig = (await (await post(`/api/goals/${goal.slug}/figures`, { page: 2, caption: "Figure 1: Supply and demand curves crossing at the equilibrium price.", width: 640, height: 480, contentType: "image/jpeg", data: image.toString("base64") })).json()).figure;
    // The same picture twice is one figure.
    await post(`/api/goals/${goal.slug}/figures`, { page: 2, caption: "again", width: 640, height: 480, contentType: "image/jpeg", data: image.toString("base64") });
    const view = await (await fetch(`${base}/api/goals/${goal.slug}/document`)).json();
    expect(view.figures).toEqual([{ id: fig.id, page: 2, caption: "Figure 1: Supply and demand curves crossing at the equilibrium price.", width: 640, height: 480, image: `/api/figures/${fig.id}/image` }]);
    const got = await fetch(`${base}${fig.image}`);
    expect(got.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await got.arrayBuffer()).equals(image)).toBe(true);
    expect((await (await fetch(`${base}/api/goals/${goal.slug}`)).json()).document).toMatchObject({ pages: 4, figures: 1 });
    expect((await post(`/api/goals/${goal.slug}/figures`, { page: 2, caption: "c", width: 1, height: 1, contentType: "image/gif", data: "AAAA" })).status).toBe(400);
    // A new document replaces the old one and its figures; deleting the goal removes the files.
    await post(`/api/goals/${goal.slug}/document`, { title: "Micro 102", pages: PAGES });
    expect(await stat(join(figuresDir(home), `${fig.id}.jpg`)).catch(() => null)).toBeNull();
    const again = (await (await post(`/api/goals/${goal.slug}/figures`, { page: 3, caption: "Figure 2", width: 10, height: 10, contentType: "image/jpeg", data: image.toString("base64") })).json()).figure;
    expect((await readFile(join(figuresDir(home), `${again.id}.jpg`))).equals(image)).toBe(true);
    await fetch(`${base}/api/goals/${goal.slug}`, { method: "DELETE", headers: json, body: "{}" });
    expect(await stat(join(figuresDir(home), `${again.id}.jpg`)).catch(() => null)).toBeNull();
  });

  it("is what the roadmap is planned from: all of it when it fits, else the opening of every page", async () => {
    store.setSource(goal.id, "notes", "Your document", PAGES[0]!);
    await post(`/api/goals/${goal.slug}/document`, { title: "Micro 101", pages: PAGES });
    const small = planningSourcesWithDocument(store, goal.id);
    expect(small).toHaveLength(1);
    expect(small[0]!.title).toBe("Micro 101 (the learner's course document, 4 pages)");
    expect(small[0]!.text).toContain("[p. 3]\nChapter 2. Elasticity");
    // A long one: every page is there by its opening, the last chapter as much as the first.
    const long = Array.from({ length: 300 }, (_, i) => `Chapter ${i + 1}. Topic number ${i + 1}\n${"Body text of the chapter. ".repeat(60)}`);
    await post(`/api/goals/${goal.slug}/document`, { title: "A long course", pages: long });
    const big = planningSourcesWithDocument(store, goal.id)[0]!;
    expect(big.title).toMatch(/300 pages; the opening of each page is shown/);
    expect(big.text.length).toBeLessThanOrEqual(60_000);
    expect(big.text).toContain("[p. 300] Chapter 300. Topic number 300");
    // No document: the goal's sources as they are.
    const other = store.createGoal({ kind: "competence", statement: "Another", weeklyHours: 4, targetLevel: "proficient", mode: "relaxed", language: "en" });
    expect(planningSourcesWithDocument(store, other.id)).toEqual([]);
  });

  it("gives a lesson the pages about its concept, and their figures by code", async () => {
    await post(`/api/goals/${goal.slug}/document`, { title: "Micro 101", pages: PAGES });
    for (const [page, caption] of [[2, "Figure 1: Supply and demand curves crossing at the equilibrium price."], [3, "Figure 2: An elastic and an inelastic demand curve."]] as const) {
      await post(`/api/goals/${goal.slug}/figures`, { page, caption, width: 10 + page, height: 10, contentType: "image/jpeg", data: Buffer.concat([image, Buffer.from([page])]).toString("base64") });
    }
    const forElasticity = documentForConcept(store, goal.id, { title: "Price elasticity of demand", masteryCriteria: "Compute and interpret elasticity" })!;
    expect(forElasticity.prompt).toContain("<<<page 3\nChapter 2. Elasticity");
    expect(forElasticity.prompt).not.toContain("Market structures\nPerfect competition");
    expect(forElasticity.prompt).toContain('F1: page 3, "Figure 2: An elastic and an inelastic demand curve."');
    expect(forElasticity.figures.map((f) => [f.code, f.page])).toContainEqual(["F1", 3]);
    // The estimate before a lesson counts those pages by their length (about four characters a token), for the concepts still ahead.
    expect(lessonDocumentTokens(store, goal.id)).toBe(0); // no roadmap yet: nothing ahead
    const c = store.addConcept(goal.id, { title: "Price elasticity of demand", pack: "general", masteryCriteria: "Compute and interpret elasticity" });
    expect(lessonDocumentTokens(store, goal.id)).toBe(Math.ceil(forElasticity.prompt.length / 4));
    // A concept the document says nothing of adds nothing; one studied elsewhere or already mastered isn't counted.
    store.addConcept(goal.id, { title: "Photosynthesis", pack: "general", masteryCriteria: "Describe the light reactions" });
    expect(lessonDocumentTokens(store, goal.id)).toBe(Math.ceil(forElasticity.prompt.length / 2 / 4));
    store.db.run("UPDATE concepts SET placed_at = '2026-12-01T00:00:00.000Z' WHERE id = ?", c);
    expect(lessonDocumentTokens(store, goal.id)).toBe(0);
    // Nothing in the document about it: nothing is said.
    expect(documentForConcept(store, goal.id, { title: "Photosynthesis", masteryCriteria: "Describe the light reactions" })).toBeNull();
    // A formula's LaTeX command names (\\left, \\right) aren't words of the criteria: a page full of "right" isn't about it.
    await post(`/api/goals/${goal.slug}/document`, { title: "Directions", pages: ["Turn right, right again, then right, right, right and right.", "Nothing here."] });
    expect(documentForConcept(store, goal.id, { title: "Photosynthesis", masteryCriteria: "Evaluates $\\left( 1 + \\frac{r}{n} \\right)^n$" })).toBeNull();
    expect(documentForConcept(store, goal.id, { title: "Photosynthesis", masteryCriteria: "Says which way is right" })).not.toBeNull();
  });
});
