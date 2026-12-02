import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addSource, deleteSource } from "../library/library.ts";
import { pasteSnapshot } from "../library/reader.ts";
import { addNote, goalNotebook, listNotebooks, textDoc, updateNote } from "../notes/notes.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import type { Embedder } from "./embedder.ts";
import { embedPending, Indexer, indexStatus, search, snapshotPassages, syncPassages } from "./index.ts";

/**
 * A stand-in for the model: texts about the same topic get nearby vectors. Topics are told by a few
 * words (in two languages), so "meaning" here is: same topic, whatever the words.
 */
const TOPICS: Record<string, string[]> = {
  limits: ["limit", "limits", "approaches", "one-sided", "límite", "acerca", "lado"],
  eigen: ["eigenvalue", "eigenvalues", "eigenvector", "spectral", "symmetric"],
  revolution: ["revolution", "bastille", "estates-general", "1789"],
};
class FakeEmbedder implements Embedder {
  model = "fake-1";
  calls = 0;
  broken = false;
  problem: string | null = null;
  async embed(texts: string[]): Promise<Float32Array[]> {
    if (this.broken) throw new Error("no model");
    this.calls += texts.length;
    return texts.map((t) => {
      const lower = t.toLowerCase();
      const v = new Float32Array(Object.keys(TOPICS).length + 1).fill(0.74);
      Object.values(TOPICS).forEach((words, i) => {
        if (words.some((w) => lower.includes(w))) v[i] = 3;
      });
      const norm = Math.hypot(...v);
      return v.map((x) => x / norm);
    });
  }
}

const sentence = (topic: string, n: number) => `Sentence ${n} about ${topic}: ${"it goes on with ordinary filler words to make a paragraph of a realistic length ".repeat(2)}.`;

let home: string;
let store: Store;
let fake: FakeEmbedder;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-search-"));
  store = new Store(statePath(home));
  fake = new FakeEmbedder();
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});
const goal = (statement = "Learn calculus") => store.createGoal({ kind: "competence", statement, weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
const article = (goalId: string, title: string, paragraphs: string[]) => {
  const s = addSource(store, goalId, { kind: "site", title, url: `https://example.org/${encodeURIComponent(title)}`, concepts: [] });
  pasteSnapshot(store, s.id, paragraphs.join("\n\n").padEnd(220, " ."));
  return s;
};

describe("search (RD1b)", () => {
  it("splits a saved copy into passages under their headings, none longer than the model reads", () => {
    const blocks = [
      { type: "paragraph" as const, text: "Intro. ".repeat(40) },
      { type: "heading" as const, text: "One-sided limits" },
      ...Array.from({ length: 6 }, (_, i) => ({ type: "paragraph" as const, text: sentence("limits", i) })),
      { type: "paragraph" as const, text: "A very long paragraph. ".repeat(200) },
    ];
    const ps = snapshotPassages(7, blocks);
    expect(ps[0]).toMatchObject({ kind: "snapshot", refId: 7, seq: 0, heading: null });
    expect(ps.slice(1).every((p) => p.heading === "One-sided limits")).toBe(true);
    expect(Math.max(...ps.map((p) => p.text.length))).toBeLessThanOrEqual(1200);
    expect(ps.map((p) => p.seq)).toEqual(ps.map((_, i) => i));
    // Nothing is lost between passages.
    expect(ps.map((p) => p.text).join(" ").replace(/\s+/g, " ")).toContain("A very long paragraph. A very long paragraph.");
  });

  it("finds a passage by what it means, in another language too, and says where it is", async () => {
    const g = goal();
    const a = article(g.id, "Limits, gently", ["A one-sided limit looks at the values as the input approaches a point from the left or from the right only.", sentence("something else entirely", 1)]);
    article(g.id, "France in 1789", ["The revolution began with the calling of the Estates-General and the fall of the Bastille."]);
    addNote(store, goalNotebook(store, g.id).id, { title: "Mis apuntes", doc: textDoc("El límite por la izquierda: x se acerca al punto desde valores menores.") });
    syncPassages(store);
    expect(indexStatus(store, fake.model)).toMatchObject({ pending: indexStatus(store, fake.model).passages });
    while ((await embedPending(store, fake, 2)) > 0);
    expect(indexStatus(store, fake.model).pending).toBe(0);

    const { hits, by } = await search(store, fake, "where did I read about a limit from one side?");
    expect(by).toBe("meaning");
    expect(hits.map((h) => [h.kind, h.title])).toEqual([["resource", "Limits, gently"], ["note", "Mis apuntes"]]);
    expect(hits[0]).toMatchObject({ id: a.id, goalSlug: g.slug, by: "meaning", passage: expect.stringContaining("one-sided limit") });
    expect(hits[1]).toMatchObject({ where: "Learn calculus", notebookId: goalNotebook(store, g.id).id });
    expect(hits[0]!.score).toBeGreaterThan(0.5);
  });

  it("still finds things by their words before their vectors exist, or when the model can't be used", async () => {
    const g = goal();
    article(g.id, "Limits, gently", ["A one-sided limit looks at the values as the input approaches a point from one side."]);
    syncPassages(store);
    expect((await search(store, fake, "one-sided limit")).hits).toMatchObject([{ title: "Limits, gently", by: "words" }]);
    expect((await search(store, fake, "one-sided banana")).hits).toEqual([]);
    while ((await embedPending(store, fake)) > 0);
    fake.broken = true;
    const { hits, by } = await search(store, fake, "one-sided limit");
    expect(by).toBe("words");
    expect(hits).toHaveLength(1);
    expect((await search(store, null, "one-sided limit")).hits).toHaveLength(1);
  });

  it("only embeds what changed, forgets what was deleted, and can be narrowed to a goal", async () => {
    const g = goal();
    const other = goal("Learn history");
    const a = article(g.id, "Limits, gently", ["A limit is the value a function approaches."]);
    article(other.id, "France in 1789", ["The revolution began in 1789; some say its limits were reached by 1794."]);
    const general = listNotebooks(store)[0]!;
    const note = addNote(store, general.id, { doc: textDoc("Eigenvalues of a symmetric matrix are real.") });
    const indexer = new Indexer(store, fake);
    indexer.kick();
    await indexer.idle();
    const first = fake.calls;
    expect(first).toBe(3);

    indexer.kick();
    await indexer.idle();
    expect(fake.calls).toBe(first); // nothing changed, nothing recomputed

    updateNote(store, note.id, { doc: textDoc("Eigenvalues of a symmetric matrix are real, and limits don't come into it.") });
    indexer.kick();
    await indexer.idle();
    expect(fake.calls).toBe(first + 1);

    // Narrowed to a goal: its resources, its notebook and the general one.
    const mine = await search(store, fake, "limit", { goalId: g.id });
    expect(mine.hits.map((h) => h.title).sort()).toEqual(["Eigenvalues of a symmetric matrix are real, and limits don't come into it.", "Limits, gently"]);
    expect((await search(store, fake, "limit")).hits.map((h) => h.title)).toContain("France in 1789");

    deleteSource(store, a.id);
    indexer.kick();
    await indexer.idle();
    expect((await search(store, fake, "limit", { goalId: g.id })).hits.map((h) => h.kind)).toEqual(["note"]);
    expect(indexer.status()).toMatchObject({ pending: 0, problem: null });

    // Another model's vectors aren't comparable: they're computed again.
    fake.model = "fake-2";
    expect(indexer.status().pending).toBe(indexer.status().passages);
  });
});

describe("search over HTTP", () => {
  let server: Server;
  let base: string;
  let indexer: Indexer;
  const json = { "content-type": "application/json" };
  beforeEach(async () => {
    indexer = new Indexer(store, fake);
    server = createGateway({ home, store, indexer, streamer: { streamSimple: () => (async function* () {})() } });
    base = `http://127.0.0.1:${await listen(server, 0)}`;
  });
  afterEach(async () => {
    indexer.stop();
    await new Promise((r) => server.close(r));
  });

  it("indexes a note as soon as it's saved and finds it", async () => {
    const g = goal();
    const { notebook } = await (await fetch(`${base}/api/goals/${g.slug}/notebook`)).json();
    await fetch(`${base}/api/notebooks/${notebook.id}/notes`, { method: "POST", headers: json, body: JSON.stringify({ title: "Limits", doc: textDoc("What a function approaches near a point.") }) });
    await indexer.idle();
    const r = await (await fetch(`${base}/api/search?q=${encodeURIComponent("one-sided")}&goal=${g.slug}`)).json();
    expect(r.by).toBe("meaning");
    expect(r.hits).toMatchObject([{ kind: "note", title: "Limits" }]);
    expect(r.status).toMatchObject({ pending: 0, problem: null });
    expect((await (await fetch(`${base}/api/search/status`)).json()).status.passages).toBe(1);
    expect((await fetch(`${base}/api/search?q=x&goal=nope`)).status).toBe(404);
    expect((await (await fetch(`${base}/api/search?q=`)).json()).hits).toEqual([]);
  });
});
