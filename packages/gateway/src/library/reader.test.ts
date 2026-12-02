import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { addSource, getSource, updateSource } from "./library.ts";
import { addFromLink, extractArticle, fetchPage, getSnapshot, pasteSnapshot, quoteInSnapshot, ReaderError, snapshotImage, type Fetch } from "./reader.ts";

const para = (n: number) => `Paragraph ${n}: the eigenvalues of a symmetric matrix are real, and its eigenvectors can be chosen orthogonal, which is why the spectral theorem matters so much in practice.`;
const PAGE = `<!doctype html><html><head><title>Why symmetric matrices are nice | Example Blog</title>
<meta property="og:site_name" content="Example Blog"><meta name="author" content="Ada Writer">
<meta property="article:published_time" content="2025-03-04T10:00:00Z"></head>
<body><nav><a href="/">Home</a><a href="/about">About</a></nav>
<article><h1>Why symmetric matrices are nice</h1>
<p>${para(1)}</p><h2>The key fact</h2><p>${para(2)} It’s “well-known”.</p>
<ul><li>Real eigenvalues</li><li>Orthogonal eigenvectors</li></ul>
<blockquote><p>${para(3)}</p></blockquote>
<pre><code>np.linalg.eigh(A)\n  # symmetric only</code></pre>
<script>alert("x")</script><p onclick="steal()">${para(4)} <img src=x onerror="steal()"></p>
<p>${para(5)}</p><p>${para(6)}</p></article>
<footer>Subscribe to our newsletter</footer></body></html>`;

const serves = (body: string, init: { status?: number; type?: string } = {}): Fetch => async () => new Response(body, { status: init.status ?? 200, headers: { "content-type": init.type ?? "text/html; charset=utf-8" } });

let home: string;
let store: Store;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-reader-"));
  store = new Store(statePath(home));
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});
const goal = () => store.createGoal({ kind: "competence", statement: "Learn linear algebra", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });

describe("the reader (RD1)", () => {
  it("reads an article out of a page as plain blocks, with who published it; nothing from the page's markup survives", () => {
    const a = extractArticle(PAGE, "https://www.example.org/posts/symmetric");
    expect(a).toMatchObject({ title: expect.stringContaining("Why symmetric matrices are nice"), byline: "Ada Writer", site: "Example Blog", published: "2025-03-04T10:00:00Z" });
    // The page's one image is a figure block (it names where the image is until the copy is saved).
    expect(a.blocks.map((b) => b.type)).toEqual(["paragraph", "heading", "paragraph", "item", "item", "quote", "code", "paragraph", "figure", "paragraph", "paragraph"]);
    expect(a.blocks.find((b) => b.type === "code")!.text).toBe("np.linalg.eigh(A)\n  # symmetric only");
    const all = JSON.stringify(a.blocks);
    expect(all).not.toMatch(/alert|onclick|onerror|<p|Subscribe|About/);
  });

  it("keeps every piece of text once, in order, whatever the page's nesting", () => {
    const filler = [1, 2, 3].map((n) => `<p>${para(n)}</p>`).join("");
    const page = (inner: string) => `<html><head><title>T</title></head><body><article><h1>T</h1>${filler}${inner}${filler}</article></body></html>`;
    const texts = (inner: string) => extractArticle(page(inner), "https://x.test/a").blocks.slice(3, -3);
    // Wrappers that aren't block tags, and text next to nested blocks.
    expect(texts("<div><main><span><p>One here.</p><p>Two here.</p></span></main></div>").map((b) => b.text)).toEqual(["One here.", "Two here."]);
    expect(texts("<ul><li>Parent text<ul><li>child a</li></ul></li><li><strong>Term</strong>: explained</li></ul>")).toEqual([
      { type: "item", text: "Parent text" },
      { type: "item", text: "child a" },
      { type: "item", text: "Term: explained" },
    ]);
    expect(texts("<blockquote>Bare quote with <em>emphasis</em> and more.<br>Second line <cite>Author</cite></blockquote>")).toEqual([{ type: "quote", text: "Bare quote with emphasis and more. Second line Author" }]);
    // Code and captions inside figures; table rows as lines; line breaks keep words apart.
    expect(texts('<figure class="highlight"><pre><code>x = 1\n  y = 2</code></pre><figcaption>Listing 1</figcaption></figure>')).toEqual([
      { type: "code", text: "x = 1\n  y = 2" },
      { type: "paragraph", text: "Listing 1" },
    ]);
    expect(texts("<table><thead><tr><th>Name</th><th>Age</th></tr></thead><tbody><tr><td>Bob</td><td>12</td></tr></tbody></table>").map((b) => b.text)).toEqual(["Name | Age", "Bob | 12"]);
    expect(texts("<p>Line one<br>Line two</p>").map((b) => b.text)).toEqual(["Line one Line two"]);
    expect(texts("<dl><dt>Term1</dt><dd>Def one</dd></dl>").map((b) => b.text)).toEqual(["Term1", "Def one"]);
  });

  it("keeps a paper's formulas as TeX and saves its figures with the copy (RS0)", async () => {
    const m = (tex: string, display = "inline") => `<math alttext="${tex}" display="${display}"><semantics><mi>x</mi><mo>+</mo><mn>1</mn><annotation encoding="application/x-tex">${tex}</annotation></semantics></math>`;
    const paper = `<html><head><title>A paper</title></head><body><article><h1>A paper</h1><p>${para(1)}</p>
      <h2>3.1 Scaling by ${m("\\sqrt{d_k}")}</h2>
      <p>Keys have dimension ${m("d_k")}, which costs $5 to say. ${para(2)}</p>
      <table class="ltx_equation"><tbody><tr><td></td><td>${m("\\mathrm{softmax}(\\frac{QK^T}{\\sqrt{d_k}})V", "block")}</td><td></td><td>(1)</td></tr></tbody></table>
      <figure><img src="figs/model.png" alt="Refer to caption"><figcaption>Figure 1: The model.</figcaption></figure>
      <figure><img src="/gone.png" alt=""><figcaption>Figure 2: Missing.</figcaption></figure>
      <p><img src="data:image/png;base64,AAAA" alt="inline data"> ${para(3)}</p><p>${para(4)}</p><p>${para(5)}</p></article></body></html>`;
    const a = extractArticle(paper, "https://papers.test/html/1234v1");
    const text = (t: string) => a.blocks.find((b) => b.text.includes(t))!;
    expect(a.blocks.find((b) => b.type === "heading")).toEqual({ type: "heading", text: "3.1 Scaling by $\\sqrt{d_k}$", math: true });
    // The formula once, as TeX; a dollar sign that was in the text is plain text in a block without `math`... or escaped beside one.
    expect(text("Keys have dimension")).toMatchObject({ math: true, text: expect.stringContaining("dimension $d_k$, which costs \\$5 to say.") });
    expect(text("softmax")).toEqual({ type: "paragraph", math: true, text: "$$\\mathrm{softmax}(\\frac{QK^T}{\\sqrt{d_k}})V$$ | (1)" });
    expect(text("Paragraph 1").math).toBeUndefined();
    expect(extractArticle(paper.replace("Paragraph 5", "It cost $5; Paragraph 5"), "https://papers.test/html/1234v1").blocks.find((x) => x.text.includes("It cost"))!.text).toContain("It cost $5; Paragraph 5");
    expect(a.blocks.filter((b) => b.type === "figure").map((b) => b.src)).toEqual(["https://papers.test/html/figs/model.png", "https://papers.test/gone.png"]);

    const png = new Uint8Array(900).fill(7);
    const asked: string[] = [];
    const net: Fetch = async (url) => {
      asked.push(url);
      if (url.endsWith("1234v1")) return new Response(paper, { headers: { "content-type": "text/html" } });
      if (url.endsWith("model.png")) return new Response(png, { headers: { "content-type": "image/png" } });
      return new Response("nope", { status: 404 });
    };
    const g = goal();
    const { source, snapshot } = await addFromLink(store, g.id, "https://papers.test/html/1234v1", net);
    const figures = snapshot.blocks.filter((b) => b.type === "figure");
    // The figure that was fetched is saved with the copy; the one that wasn't leaves only its caption. No web address is kept.
    expect(figures).toEqual([{ type: "figure", text: "", image: 0 }]);
    expect(JSON.stringify(snapshot.blocks)).not.toContain("papers.test");
    expect(snapshot.blocks.map((b) => b.text)).toContain("Figure 2: Missing.");
    expect(snapshotImage(store, source.id, 0)).toMatchObject({ type: "image/png" });
    expect(snapshotImage(store, source.id, 0)!.data.length).toBe(900);
    expect(snapshotImage(store, source.id, 1)).toBeNull();
    // A highlight that includes a formula is its TeX, and is found in the copy.
    expect(quoteInSnapshot(snapshot, "Keys have dimension $d_k$, which costs")).toBe(true);
    // Saving again replaces the images.
    await addFromLink(store, g.id, "https://papers.test/html/1234v1", net);
    expect(store.db.all("SELECT seq FROM snapshot_images WHERE source_id = ?", source.id)).toHaveLength(1);
  });

  it("reads a page in the encoding it names for itself, and stops at the size limit however much is sent", async () => {
    const latin = Buffer.from(`<html><head><meta charset="windows-1252"><title>Café</title></head><body><p>café</p></body></html>`, "latin1");
    const html = await fetchPage("https://x.test/a", async () => new Response(latin, { headers: { "content-type": "text/html" } }));
    expect(html).toContain("café");
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        sent += 1;
        c.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    await expect(fetchPage("https://x.test/big", async () => new Response(endless, { headers: { "content-type": "text/html" } }))).rejects.toThrow(/too large/);
    expect(sent).toBeLessThan(12);
    await expect(fetchPage("https://x.test/a", serves("")).then((h) => extractArticle(h, "https://x.test/a"))).rejects.toThrow(/paste its text/);
  });

  it("says what to do when there is no article, a sign-in wall, a PDF, or something that isn't a link", async () => {
    expect(() => extractArticle("<html><body><div id=app></div></body></html>", "https://x.test/")).toThrow(/paste its text/);
    await expect(fetchPage("ftp://x.test/a", serves(""))).rejects.toThrow(/http/);
    await expect(fetchPage("not a link", serves(""))).rejects.toThrow(ReaderError);
    await expect(fetchPage("https://x.test/a", serves("", { status: 403 }))).rejects.toThrow(/sign-in/);
    await expect(fetchPage("https://x.test/a.pdf", serves("%PDF", { type: "application/pdf" }))).rejects.toThrow(/PDF/);
    await expect(fetchPage("https://x.test/a", async () => Promise.reject(new Error("down")))).rejects.toThrow(/couldn't be downloaded/);
  });

  it("saves a link as a resource with its snapshot; the same link again refreshes it; quotes are checked against it by code", async () => {
    const g = goal();
    const url = "https://www.example.org/posts/symmetric";
    const first = await addFromLink(store, g.id, url, serves(PAGE), new Date("2026-12-02T10:00:00Z"));
    expect(first.source).toMatchObject({ kind: "site", url, status: "active" });
    expect(first.snapshot).toMatchObject({ via: "link", site: "Example Blog", retrievedAt: "2026-12-02T10:00:00.000Z" });
    expect(first.snapshot.words).toBeGreaterThan(150);
    // What facts are checked against (N1b) is the snapshot's text.
    expect(first.source.excerpt).toContain("Paragraph 1: the eigenvalues");

    const again = await addFromLink(store, g.id, url, serves(PAGE.replace("Paragraph 1:", "Paragraph one:")), new Date("2026-12-03T10:00:00Z"));
    expect(again.source.id).toBe(first.source.id);
    expect(again.snapshot.retrievedAt).toBe("2026-12-03T10:00:00.000Z");
    expect(getSource(store, first.source.id).excerpt).toContain("Paragraph one:");

    // The same page by another spelling of its link is the same resource; a suggestion saved this way is kept.
    const third = await addFromLink(store, g.id, "https://example.org/posts/symmetric/?utm_source=x#top", serves(PAGE));
    expect(third.source.id).toBe(first.source.id);
    const suggested = addSource(store, g.id, { kind: "site", title: "A suggestion", url: "https://example.org/other", concepts: [] }, "suggested");
    expect((await addFromLink(store, g.id, "https://example.org/other", serves(PAGE))).source).toMatchObject({ id: suggested.id, status: "active" });
    // A different link is a different page: the downloaded copy goes.
    updateSource(store, suggested.id, { kind: "site", title: "A suggestion", url: "https://example.org/moved", concepts: [] });
    expect(getSnapshot(store, suggested.id)).toBeNull();

    const snap = getSnapshot(store, first.source.id)!;
    // Spacing, line breaks, hyphenation and quote marks don't matter; words do.
    expect(quoteInSnapshot(snap, 'the  eigenvalues of a symmetric\nmatrix are real')).toBe(true);
    expect(quoteInSnapshot(snap, "It's \"well-known\".")).toBe(true);
    expect(quoteInSnapshot(snap, "the eigenvalues of a symmetric matrix are complex")).toBe(false);
  });

  it("keeps a passage the learner pasted themselves when a snapshot is saved; pasted text can be the snapshot", () => {
    const g = goal();
    const own = addSource(store, g.id, { kind: "text", title: "My book", excerpt: "My own pasted passage about determinants, long enough to be used.", concepts: [] });
    const text = Array.from({ length: 4 }, (_, i) => para(i + 1)).join("\n\n");
    const snap = pasteSnapshot(store, own.id, text);
    expect(snap).toMatchObject({ via: "paste", title: "My book", site: null });
    expect(snap.blocks).toHaveLength(4);
    expect(getSource(store, own.id).excerpt).toContain("My own pasted passage");
  });
});

describe("the reader over HTTP", () => {
  let server: Server;
  let base: string;
  const json = { "content-type": "application/json" };
  beforeEach(async () => {
    server = createGateway({ home, store, streamer: { streamSimple: () => (async function* () {})() }, fetchPage: serves(PAGE) });
    base = `http://127.0.0.1:${await listen(server, 0)}`;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
  });

  it("adds from a link, lists it with its copy, serves the copy, and only keeps highlights that are in it", async () => {
    const g = goal();
    const added = await fetch(`${base}/api/goals/${g.slug}/library/link`, { method: "POST", headers: json, body: JSON.stringify({ url: "https://www.example.org/posts/symmetric" }) });
    expect(added.status).toBe(201);
    const { saved, sources } = await added.json();
    expect(saved).toMatchObject({ site: "Example Blog" });
    expect(sources[0].snapshot).toMatchObject({ via: "link", words: saved.words });

    const read = await (await fetch(`${base}/api/library/${saved.sourceId}/snapshot`)).json();
    expect(read.source).toMatchObject({ id: saved.sourceId, goalSlug: g.slug });
    expect(read.snapshot.blocks.length).toBeGreaterThan(5);

    const { notebook } = await (await fetch(`${base}/api/goals/${g.slug}/notebook`)).json();
    const card = (quote: string) => fetch(`${base}/api/notebooks/${notebook.id}/notes`, { method: "POST", headers: json, body: JSON.stringify({ quote, origin: { kind: "resource", label: "Why symmetric matrices are nice", resourceId: saved.sourceId } }) });
    expect((await card("its eigenvectors can be chosen orthogonal")).status).toBe(201);
    const bad = await card("its eigenvectors are always parallel");
    expect(bad.status).toBe(400);
    expect((await bad.json()).message).toContain("isn't in the saved copy");

    // A page that can't be read says so, and nothing is added.
    const pasted = await fetch(`${base}/api/library/${saved.sourceId}/snapshot`, { method: "POST", headers: json, body: JSON.stringify({ text: Array.from({ length: 3 }, (_, i) => para(i + 7)).join("\n\n") }) });
    expect((await pasted.json()).sources[0].snapshot.via).toBe("paste");
    expect((await fetch(`${base}/api/library/999/snapshot`)).status).toBe(404);
    expect((await fetch(`${base}/api/library/${saved.sourceId}/snapshot/image/0`)).status).toBe(404);
  });
});
