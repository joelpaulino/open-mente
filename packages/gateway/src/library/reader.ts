import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { StateError, type Store } from "../state/store.ts";
import { addSource, getSource, type LibrarySource } from "./library.ts";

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

type El = { tagName?: string; textContent: string | null; children?: ArrayLike<El>; childNodes?: ArrayLike<El & { nodeType: number }> };

/** The article's HTML as plain blocks: no markup is kept, so nothing from the page can run or restyle the app. */
function toBlocks(html: string): Block[] {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  const out: Block[] = [];
  const push = (type: Block["type"], text: string) => {
    const t = type === "code" ? text.replace(/\s+$/, "") : clean(text);
    if (t && out.length < MAX_BLOCKS) out.push({ type, text: t });
  };
  const walk = (el: El, inQuote: boolean) => {
    for (const child of Array.from(el.children ?? [])) {
      const tag = (child.tagName ?? "").toLowerCase();
      if (/^h[1-6]$/.test(tag)) push("heading", child.textContent ?? "");
      else if (tag === "p") push(inQuote ? "quote" : "paragraph", child.textContent ?? "");
      else if (tag === "pre") push("code", child.textContent ?? "");
      else if (tag === "li") {
        // A list item with blocks inside is read through them; a plain one is one item.
        if (Array.from(child.children ?? []).some((c) => /^(p|ul|ol|pre|blockquote|div)$/i.test(c.tagName ?? ""))) walk(child, inQuote);
        else push("item", child.textContent ?? "");
      } else if (tag === "blockquote") {
        if (Array.from(child.children ?? []).length) walk(child, true);
        else push("quote", child.textContent ?? "");
      } else if (/^(script|style|noscript|svg|form|nav|iframe|button|figure)$/.test(tag)) continue;
      else if (Array.from(child.children ?? []).some((c) => /^(p|h[1-6]|ul|ol|pre|blockquote|div|section|article|table|li|tr)$/i.test(c.tagName ?? ""))) walk(child, inQuote);
      else push(inQuote ? "quote" : "paragraph", child.textContent ?? "");
    }
  };
  walk(document.body as unknown as El, false);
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
  const parsed = new Readability(document as unknown as Document, { charThreshold: 200 }).parse();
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

/** Text the learner pasted, as blocks: a blank line starts a new paragraph. */
export function pastedBlocks(text: string): Block[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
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
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_PAGE_BYTES) throw new ReaderError("That page is too large to save.");
  const charset = /charset=([\w-]+)/.exec(type)?.[1] ?? "utf-8";
  let html: string;
  try {
    html = new TextDecoder(charset).decode(bytes);
  } catch {
    html = new TextDecoder("utf-8").decode(bytes);
  }
  // A plain-text page reads as paragraphs.
  if (type.includes("text/plain")) return `<html><body><article>${html.split(/\n{2,}/).map((p) => `<p>${p.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)}</p>`).join("")}</article></body></html>`;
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
    const fromSnapshot = !source.excerpt || (before && source.excerpt === snapshotText(before.blocks).slice(0, 60_000));
    if (fromSnapshot) store.db.run("UPDATE library_sources SET excerpt = ? WHERE id = ?", snapshotText(blocks).slice(0, 60_000), sourceId);
  });
  return getSnapshot(store, sourceId)!;
}

/** Add a web article to a goal's resources from its link, with its snapshot. The same link again refreshes the copy. */
export async function addFromLink(store: Store, goalId: string, url: string, fetchImpl?: Fetch, now = new Date()): Promise<{ source: LibrarySource; snapshot: Snapshot }> {
  const article = extractArticle(await fetchPage(url, fetchImpl), url);
  const existing = store.db.get<{ id: number }>("SELECT id FROM library_sources WHERE goal_id = ? AND url = ?", goalId, url);
  const id = existing?.id ?? addSource(store, goalId, { kind: "site", title: article.title.slice(0, 300), url, concepts: [] }, "active", now).id;
  const snapshot = saveSnapshot(store, id, article, "link", url, now);
  return { source: getSource(store, id), snapshot };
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
