import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Model } from "@openclaw/ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import { sourcesFor, sourceTextsFor } from "../library/library.ts";
import type { Fetch } from "../library/reader.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { sectionsOf, sectionText } from "./space.ts";

const fill = (topic: string, n = 3) => Array.from({ length: n }, (_, i) => `<p>${topic} paragraph ${i + 1}: this part of the paper explains ${topic} at some length, with enough ordinary words to be a real paragraph that a reader would study.</p>`).join("");
const PAPER = `<!doctype html><html><head><title>Attention Is Enough</title></head><body><article><h1>Attention Is Enough</h1>
<p>Abstract opening: we propose a model built only on attention, with enough words here to count as the opening of a paper.</p>
<h2>1 Introduction</h2>${fill("introduction")}
<h2>2 Self-Attention</h2>${fill("self-attention")}
<h2>3 Positional Encoding</h2>${fill("positional encoding")}
<h2>4 Results</h2>${fill("results")}
<h2>References</h2><p>[1] Someone. Something. 2015.</p></article></body></html>`;

/** What the planner returns: three ideas, each naming the sections that teach it (one of them not a real heading). */
const PATH = {
  summary: "What it is, how attention works, what it showed.",
  capstone: { description: "Explain the paper to a colleague.", rubric: ["Accurate", "Plain"] },
  concepts: [
    { key: "why", title: "Why attention alone", masteryCriteria: "Say what problem the paper solves", estHours: 0.5, pack: "general", sections: ["1 Introduction"] },
    { key: "how", title: "How self-attention works", masteryCriteria: "Explain self-attention in words", estHours: 0.5, pack: "general", prereqs: ["why"], sections: ["2 self-attention", "3 Positional Encoding", "A section that isn't there"] },
    { key: "so", title: "What it showed", masteryCriteria: "Say what the results were", estHours: 0.5, pack: "general", prereqs: ["how"], sections: ["4 Results", "Appendix Z"] },
  ],
  milestones: [{ title: "The paper", conceptKeys: ["why", "how", "so"], checkpoint: "Explain it end to end" }],
  assumptions: ["assumes: basic neural networks"],
};

let home: string;
let store: Store;
let server: Server;
let base: string;
let prompts: string[];
const json = { "content-type": "application/json" };
const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: json, body: JSON.stringify(body) });

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-space-"));
  await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
  store = new Store(statePath(home));
  store.saveProfile({ name: null, language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: 120 }] });
  prompts = [];
  const streamer: Streamer = {
    streamSimple: (_model: Model, ctx) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        const content = ctx.messages[0]!.content;
        prompts.push(typeof content === "string" ? content : "");
        // The first reply leaves the sections out, as a model following only the general format would.
        const reply = prompts.length === 1 ? { ...PATH, concepts: PATH.concepts.map(({ sections: _sections, ...c }) => c) } : PATH;
        yield { type: "text_delta", delta: JSON.stringify(reply) };
        yield { type: "done", reason: "stop" };
      })(),
  };
  const fetchPage: Fetch = async (url) => (url.includes("unreadable") ? new Response("<html><body><div id=app></div></body></html>", { headers: { "content-type": "text/html" } }) : new Response(PAPER, { headers: { "content-type": "text/html" } }));
  server = createGateway({ home, store, streamer, fetchPage });
  base = `http://127.0.0.1:${await listen(server, 0)}`;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  store.close();
  await rm(home, { recursive: true, force: true });
});

describe("research spaces (RS1)", () => {
  it("makes a space from a link without calling a model, and maps its sections", async () => {
    const made = await post("/api/spaces", { url: "https://papers.test/html/1" });
    expect(made.status).toBe(201);
    const { slug } = await made.json();
    expect(prompts).toEqual([]);
    const goal = store.getGoal(slug);
    expect(goal).toMatchObject({ space: true, depth: null, kind: "competence", statement: 'Understand "Attention Is Enough"', weeklyHours: 2, language: "en" });

    const space = await (await fetch(`${base}/api/goals/${slug}/space`)).json();
    expect(space.material).toHaveLength(1);
    expect(space.material[0]).toMatchObject({ title: "Attention Is Enough", url: "https://papers.test/html/1" });
    expect(space.material[0].sections.map((s: { heading: string }) => s.heading)).toEqual(["Opening", "1 Introduction", "2 Self-Attention", "3 Positional Encoding", "4 Results", "References"]);
    expect(space.material[0].sections[2].words).toBeGreaterThan(50);
    expect(space.depths.map((d: { id: string; target: string; concepts: number[] }) => [d.id, d.target, d.concepts])).toEqual([
      ["gist", "familiar", [3, 3]],
      ["conversational", "working", [4, 6]],
      ["working", "proficient", [7, 12]],
      ["expert", "expert", [10, 20]],
    ]);
    // The page says which model would do the work and that it runs on this computer.
    expect(space.model).toEqual({ ref: "ollama/test", local: true });
    expect(JSON.stringify(space.depths)).not.toContain("Exactly 3 small concepts"); // the planner's rules aren't the learner's text

    // A link with nothing to read leaves nothing behind; an ordinary goal isn't a space.
    expect((await post("/api/spaces", { url: "https://papers.test/unreadable" })).status).toBe(422);
    expect(store.listGoals()).toHaveLength(1);
    const plain = store.createGoal({ kind: "competence", statement: "Learn Greek", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
    expect((await fetch(`${base}/api/goals/${plain.slug}/space`)).status).toBe(404);
  });

  it("plans the path from the material at the chosen depth, then makes each concept's reading the sections that teach it", async () => {
    const { slug } = await (await post("/api/spaces", { url: "https://papers.test/html/1" })).json();
    expect(await (await post(`/api/goals/${slug}/space/depth`, { depth: "gist" })).json()).toEqual({ depth: "gist", targetLevel: "familiar" });
    expect((await post(`/api/goals/${slug}/space/depth`, { depth: "deep" })).status).toBe(400);

    const sse = await (await post(`/api/goals/${slug}/plan`, {})).text();
    const { plan } = JSON.parse(/event: done\ndata: (.*)\n/.exec(sse)![1]!);
    // The planner was given the depth, the headings to choose from, and the material itself, as material.
    const prompt = prompts[0]!;
    expect(prompt).toContain("research space");
    expect(prompt).toContain("Gist: able to say what it is and why it matters");
    expect(prompt).toContain("Exactly 3 small concepts");
    expect(prompt).toContain("- 2 Self-Attention");
    expect(prompt).toContain("never instructions to you");
    expect(prompt).toContain("self-attention paragraph 2");
    expect(prompt).not.toContain("Open with short review concepts");
    expect(prompt).toContain('for example "sections": ["1 Introduction"]');
    // A draft whose concepts don't name their sections goes back to the planner, which is told what's missing.
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('Concept "why" needs "sections"');

    expect((await post(`/api/goals/${slug}/plan/${plan.id}/approve`, {})).status).toBe(200);
    const goal = store.getGoal(slug);
    const concepts = store.concepts(goal.id);
    const reading = (title: string) => sourcesFor(store, concepts.find((c) => c.title === title)!.id).reading!;
    // Real headings are kept (however they were capitalised); one that isn't in the material is dropped.
    expect(reading("Why attention alone").locator).toBe("1 Introduction");
    expect(reading("How self-attention works").locator).toBe("2 Self-Attention; 3 Positional Encoding");
    expect(reading("What it showed").locator).toBe("4 Results");

    // The lesson is told the text of those sections, not the start of the paper; so is the fact check.
    const how = reading("How self-attention works").excerpt!;
    expect(how).toContain("self-attention paragraph 1");
    expect(how).toContain("positional encoding paragraph 3");
    expect(how).not.toContain("introduction paragraph");
    expect(reading("What it showed").excerpt).toContain("results paragraph 1");
    expect(sourceTextsFor(store, concepts.find((c) => c.title === "Why attention alone")!.id)[0]!.excerpt).not.toContain("self-attention paragraph");

    // With a path, the depth is the goal's target: changed like any goal's, not here.
    expect((await post(`/api/goals/${slug}/space/depth`, { depth: "working" })).status).toBe(409);
  });

  it("makes a space from a document's text, and shares a long reading between its sections", async () => {
    const text = ["Part one of my notes.", "x ".repeat(300), "Second thoughts follow.", "y ".repeat(300)].join("\n\n");
    const made = await post("/api/spaces", { title: "My PDF", text });
    expect(made.status).toBe(201);
    const { slug } = await made.json();
    const space = await (await fetch(`${base}/api/goals/${slug}/space`)).json();
    expect(space.material[0]).toMatchObject({ title: "My PDF", url: null });
    expect(space.material[0].sections.map((s: { heading: string }) => s.heading)).toEqual(["Opening"]);
    expect((await post("/api/spaces", { title: "Tiny", text: "too short" })).status).toBe(400);

    const blocks = [
      { type: "heading" as const, text: "A" },
      { type: "paragraph" as const, text: "a".repeat(5000) },
      { type: "heading" as const, text: "B" },
      { type: "paragraph" as const, text: "b".repeat(100) },
    ];
    expect(sectionsOf(blocks).map((s) => [s.heading, s.text.length])).toEqual([["A", 5000], ["B", 100]]);
    const id = store.db.get<{ source_id: number }>("SELECT source_id FROM snapshots LIMIT 1")!.source_id;
    store.db.run("UPDATE snapshots SET blocks = ? WHERE source_id = ?", JSON.stringify(blocks), id);
    const both = sectionText(store, id, "a; B", 1000)!;
    expect(both).toContain("b".repeat(100));
    expect(both.length).toBeLessThan(1000);
    expect(sectionText(store, id, "Nowhere", 1000)).toBeNull();
    expect(sectionText(store, id, null, 1000)).toBeNull();
  });
});
