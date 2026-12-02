import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { StateError, type Store } from "../state/store.ts";
import { addSource, confirmSource, getSource, SourceInputSchema, type LibrarySource } from "./library.ts";

/**
 * The reader (RD1, DESIGN §13d, D52): a web article is saved as a snapshot — its readable text, when
 * it was retrieved, and who published it — so reading, highlights and quotes use what was actually
 * read, even if the page changes later. Snapshot text is material, never instruction.
 */

export interface Block {
  type: "heading" | "paragraph" | "quote" | "code" | "item";
  text: string;
}

export interface Snapshot {
  sourceId: number;
  url: string | null;
  title: string;
  byline: string | null;
  site: string | null;
  /** When the page says it was published, as the page gives it. */
  published: string | null;
  retrievedAt: string;
  /** "link": downloaded from its address. "paste": text the learner pasted. */
  via: "link" | "paste";
  blocks: Block[];
  words: number;
}
export type SnapshotInfo = Pick<Snapshot, "site" | "retrievedAt" | "words" | "via">;

export class ReaderError extends Error {}

const MAX_PAGE_BYTES = 6 * 1024 * 1024;
const MAX_BLOCKS = 4000;
const MAX_TEXT = 600_000;
const clean = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").trim();
const words = (blocks: Block[]) => blocks.reduce((n, b) => n + (b.text.match(/\S+/g)?.length ?? 0), 0);
export const snapshotText = (blocks: Block[]) => blocks.map((b) => b.text).join("\n\n");

type DomNode = { nodeType: number; nodeValue?: string | null; tagName?: string; textContent: string | null; childNodes: ArrayLike<DomNode> };

/** Tags that start a new block of text. */
const BLOCK = new Set("p div section article main aside header footer ul ol li table thead tbody tfoot tr dl dt dd details summary figure figcaption blockquote address hr center caption".split(" "));
/** Tags whose content isn't the article's text. */
const SKIP = new Set("script style noscript svg form nav iframe button template select textarea canvas video audio".split(" "));

/**
 * The article's HTML as plain blocks: no markup is kept, so nothing from the page can run or restyle
 * the app. Every piece of text is kept once, in order: text runs are gathered until a block-level
 * tag starts or ends, wherever in the nesting that happens.
 */
function toBlocks(html: string): Block[] {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  const out: Block[] = [];
  let buf = "";
  type Ctx = { quote: boolean; item: boolean };
  const push = (type: Block["type"], text: string) => {
    if (text && out.length < MAX_BLOCKS) out.push({ type, text });
  };
  const flush = (ctx: Ctx) => {
    const text = clean(buf);
    buf = "";
    push(ctx.quote ? "quote" : ctx.item ? "item" : "paragraph", text);
  };
  const walk = (node: DomNode, ctx: Ctx) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        buf += child.nodeValue ?? "";
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = (child.tagName ?? "").toLowerCase();
      if (SKIP.has(tag)) continue;
      if (tag === "br") buf += "\n";
      else if (tag === "pre") {
        flush(ctx);
        push("code", (child.textContent ?? "").replace(/^\n+|\s+$/g, ""));
      } else if (/^h[1-6]$/.test(tag)) {
        flush(ctx);
        push("heading", clean(child.textContent));
      } else if (tag === "td" || tag === "th") {
        // A table row reads as one line, its cells apart.
        if (buf.trim()) buf += " | ";
        walk(child, ctx);
      } else if (BLOCK.has(tag)) {
        flush(ctx);
        const inner = { quote: ctx.quote || tag === "blockquote", item: tag === "li" ? true : tag === "blockquote" ? false : ctx.item };
        walk(child, inner);
        flush(inner);
      } else walk(child, ctx);
    }
  };
  const top = { quote: false, item: false };
  walk(document.body as unknown as DomNode, top);
  flush(top);
  return out;
}

export interface Article {
  title: string;
  byline: string | null;
  site: string | null;
  published: string | null;
  blocks: Block[];
}

/** The readable article in a page's HTML (Readability), or an error the learner can act on. */
export function extractArticle(html: string, url: string): Article {
  const { document } = parseHTML(html);
  let host: string | null = null;
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    host = null;
  }
  let parsed: ReturnType<Readability["parse"]> = null;
  try {
    parsed = new Readability(document as unknown as Document, { charThreshold: 200 }).parse();
  } catch {
    parsed = null; // not a page it can read (an empty reply, say): the message below says what to do
  }
  const blocks = parsed?.content ? toBlocks(parsed.content) : [];
  if (!parsed || words(blocks) < 40) {
    throw new ReaderError("There's no readable article at that link (it may need a sign-in, or be built by scripts). Open it in your browser and paste its text instead.");
  }
  return {
    title: clean(parsed.title) || host || "Untitled article",
    byline: clean(parsed.byline) || null,
    site: clean(parsed.siteName) || host,
    published: clean(parsed.publishedTime) || null,
    blocks,
  };
}

/** Text the learner pasted, as blocks: a blank line starts a new paragraph (or each line, when there are no blank lines). */
export function pastedBlocks(text: string): Block[] {
  const unix = text.replace(/\r\n?/g, "\n").trim();
  return unix
    .split(/\n{2,}/.test(unix) ? /\n{2,}/ : /\n+/)
    .map((p) => clean(p))
    .filter(Boolean)
    .slice(0, MAX_BLOCKS)
    .map((p) => ({ type: "paragraph" as const, text: p }));
}

export type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal; redirect?: "follow" }) => Promise<Response>;

/** Download a page: http(s) only, HTML only, bounded in size and time. Nothing about the learner is sent. */
export async function fetchPage(url: string, fetchImpl: Fetch = fetch): Promise<string> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ReaderError("That doesn't look like a link.");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new ReaderError("Links must start with http:// or https://");
  let res: Response;
  try {
    res = await fetchImpl(u.toString(), {
      headers: { "user-agent": "Mozilla/5.0 (compatible; reader)", accept: "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5" },
      signal: AbortSignal.timeout(20_000),
      redirect: "follow",
    });
  } catch (err) {
    throw new ReaderError(`The page couldn't be downloaded (${(err as Error).name === "TimeoutError" ? "it took too long" : "no answer"}). Check the link, or paste the article's text instead.`);
  }
  if (!res.ok) {
    throw new ReaderError(
      res.status === 401 || res.status === 403 || res.status === 402
        ? "That page needs a sign-in or blocks downloads. Open it in your browser and paste its text instead."
        : `The page couldn't be downloaded (it answered ${res.status}). Check the link, or paste the article's text instead.`,
    );
  }
  const type = (res.headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("pdf")) throw new ReaderError("That link is a PDF. Download it and upload it as a resource instead.");
  if (type && !/html|text\/plain|xml/.test(type)) throw new ReaderError("That link isn't a web page with text.");
  // Read no more than the limit, however much the page sends.
  const parts: Uint8Array[] = [];
  let size = 0;
  const body = res.body?.getReader();
  try {
    for (;;) {
      const next = await body?.read();
      if (!next || next.done) break;
      size += next.value.length;
      if (size > MAX_PAGE_BYTES) {
        await body?.cancel().catch(() => {});
        throw new ReaderError("That page is too large to save.");
      }
      parts.push(next.value);
    }
  } catch (err) {
    if (err instanceof ReaderError) throw err;
    throw new ReaderError("The page stopped answering before it was all downloaded. Try again, or paste the article's text instead.");
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  // The encoding the server names, else the one the page names in its first lines, else UTF-8.
  const named = (t: string) => /charset\s*=\s*["']?\s*([\w-]+)/i.exec(t)?.[1];
  const charset = named(type) ?? named(new TextDecoder("latin1").decode(bytes.subarray(0, 2048))) ?? "utf-8";
  let html: string;
  try {
    html = new TextDecoder(charset).decode(bytes);
  } catch {
    html = new TextDecoder("utf-8").decode(bytes);
  }
  // A plain-text page reads as paragraphs.
  if (type.includes("text/plain")) return `<html><body><article>${html.replace(/\r\n?/g, "\n").split(/\n{2,}/).map((p) => `<p>${p.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)}</p>`).join("")}</article></body></html>`;
  return html;
}

type Row = { source_id: number; url: string | null; title: string; byline: string | null; site: string | null; published: string | null; retrieved_at: string; via: "link" | "paste"; blocks: string; words: number };
const toSnapshot = (r: Row): Snapshot => ({ sourceId: r.source_id, url: r.url, title: r.title, byline: r.byline, site: r.site, published: r.published, retrievedAt: r.retrieved_at, via: r.via, blocks: JSON.parse(r.blocks) as Block[], words: r.words });

export function getSnapshot(store: Store, sourceId: number): Snapshot | null {
  const r = store.db.get<Row>("SELECT * FROM snapshots WHERE source_id = ?", sourceId);
  return r ? toSnapshot(r) : null;
}

/** Which of a goal's sources have a saved copy, for the list. */
export function snapshotInfos(store: Store, goalId: string): Map<number, SnapshotInfo> {
  return new Map(
    store.db
      .all<{ source_id: number; site: string | null; retrieved_at: string; words: number; via: "link" | "paste" }>(
        "SELECT sn.source_id, sn.site, sn.retrieved_at, sn.words, sn.via FROM snapshots sn JOIN library_sources s ON s.id = sn.source_id WHERE s.goal_id = ?",
        goalId,
      )
      .map((r) => [r.source_id, { site: r.site, retrievedAt: r.retrieved_at, words: r.words, via: r.via }]),
  );
}

/** Save (or replace) a source's snapshot. Its text also becomes what facts are checked against (N1b), unless the learner pasted their own passage. */
export function saveSnapshot(store: Store, sourceId: number, article: Article, via: "link" | "paste", url: string | null, now = new Date()): Snapshot {
  const source = getSource(store, sourceId);
  let size = 0;
  const blocks = article.blocks.filter((b) => (size += b.text.length) <= MAX_TEXT);
  if (!blocks.length) throw new StateError("invalid", "There's no text to save.");
  store.db.tx(() => {
    const before = getSnapshot(store, sourceId);
    store.db.run(
      `INSERT INTO snapshots (source_id, url, title, byline, site, published, retrieved_at, via, blocks, words) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (source_id) DO UPDATE SET url = excluded.url, title = excluded.title, byline = excluded.byline, site = excluded.site, published = excluded.published,
         retrieved_at = excluded.retrieved_at, via = excluded.via, blocks = excluded.blocks, words = excluded.words`,
      sourceId,
      url,
      article.title,
      article.byline,
      article.site,
      article.published,
      now.toISOString(),
      via,
      JSON.stringify(blocks),
      words(blocks),
    );
    // The passage facts are checked against follows the snapshot, unless it's text the learner pasted themselves.
    // (Compared trimmed: saving the resource's form trims what it re-sends.)
    const passage = (b: Block[]) => snapshotText(b).slice(0, 60_000).trim();
    const fromSnapshot = !source.excerpt || (before && source.excerpt.trim() === passage(before.blocks));
    if (fromSnapshot) store.db.run("UPDATE library_sources SET excerpt = ? WHERE id = ?", passage(blocks), sourceId);
  });
  return getSnapshot(store, sourceId)!;
}

/** Add a web article to a goal's resources from its link, with its snapshot. The same link again refreshes the copy. */
export async function addFromLink(store: Store, goalId: string, url: string, fetchImpl?: Fetch, now = new Date()): Promise<{ source: LibrarySource; snapshot: Snapshot }> {
  const link = sameLink(url);
  const article = extractArticle(await fetchPage(url, fetchImpl), url);
  // Nothing is added unless its copy is saved with it.
  return store.db.tx(() => {
    const existing = store.db.all<{ id: number; url: string; status: string }>("SELECT id, url, status FROM library_sources WHERE goal_id = ? AND url IS NOT NULL", goalId).find((r) => sameLink(r.url) === link);
    // A tutor's suggestion the learner has now saved a copy of is theirs.
    if (existing?.status === "suggested") confirmSource(store, existing.id);
    const title = article.title.length >= 2 ? article.title : `Article: ${article.title}`;
    const id = existing?.id ?? addSource(store, goalId, SourceInputSchema.parse({ kind: "site", title: title.slice(0, 300), url: new URL(url).toString(), concepts: [] }), "active", now).id;
    const snapshot = saveSnapshot(store, id, article, "link", url, now);
    return { source: getSource(store, id), snapshot };
  });
}

/** A link as compared with another: the part after # and tracking parameters don't make it a different page, nor does a final slash. */
function sameLink(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^(utm_\w+|fbclid|gclid|ref)$/i.test(k)) u.searchParams.delete(k);
    return u.toString().replace(/\/$/, "").replace(/^https?:\/\/(www\.)?/i, "");
  } catch {
    return url.trim();
  }
}

/** Download a source's own link again (or for the first time). */
export async function refreshSnapshot(store: Store, sourceId: number, fetchImpl?: Fetch, now = new Date()): Promise<Snapshot> {
  const source = getSource(store, sourceId);
  if (!source.url) throw new StateError("invalid", "This resource has no link to read from. Paste its text instead.");
  return saveSnapshot(store, sourceId, extractArticle(await fetchPage(source.url, fetchImpl), source.url), "link", source.url, now);
}

/** Save pasted text as a source's snapshot (the fallback for pages that can't be downloaded). */
export function pasteSnapshot(store: Store, sourceId: number, text: string, now = new Date()): Snapshot {
  const source = getSource(store, sourceId);
  let site: string | null = null;
  try {
    site = source.url ? new URL(source.url).hostname.replace(/^www\./, "") : null;
  } catch {
    site = null;
  }
  return saveSnapshot(store, sourceId, { title: source.title, byline: null, site, published: null, blocks: pastedBlocks(text) }, "paste", source.url, now);
}

/** Letters and digits only, lower-cased: quotes are compared this way, so spacing, hyphenation and quote marks don't matter. */
const bare = (t: string) => t.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Is this passage in the snapshot? Checked by code: a quote counts only if it's really there (§13d). */
export function quoteInSnapshot(snapshot: Snapshot, quote: string): boolean {
  const q = bare(quote);
  return q.length >= 3 && bare(snapshotText(snapshot.blocks)).includes(q);
}
