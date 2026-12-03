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
  /** "figure": an image; its text is how the page describes it (often nothing: the caption is the next block). */
  type: "heading" | "paragraph" | "quote" | "code" | "item" | "figure";
  text: string;
  /** Has formulas, as TeX between `$…$` (or `$$…$$` on their own line). */
  math?: true;
  /** A figure's image: its number among the copy's saved images (absent when it couldn't be saved). */
  image?: number;
  /** Where a figure's image is on the web. Only while the copy is being made: never stored. */
  src?: string;
}

/** An image saved with a copy. */
export interface SavedImage {
  type: string;
  data: Uint8Array;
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
export const snapshotText = (blocks: Block[]) => blocks.filter((b) => b.text).map((b) => b.text).join("\n\n");

type DomNode = { nodeType: number; nodeValue?: string | null; tagName?: string; textContent: string | null; childNodes: ArrayLike<DomNode>; getAttribute?: (name: string) => string | null };

/** Tags that start a new block of text. */
const BLOCK = new Set("p div section article main aside header footer ul ol li table thead tbody tfoot tr dl dt dd details summary figure figcaption blockquote address hr center caption".split(" "));
/** Tags whose content isn't the article's text. */
const SKIP = new Set("script style noscript svg form nav iframe button template select textarea canvas video audio".split(" "));

/** A formula as its TeX, when the page gives it (MathML with a TeX annotation, or alttext): what a paper's HTML has. */
function texOf(math: DomNode): string | null {
  const find = (n: DomNode): string | null => {
    for (const c of Array.from(n.childNodes)) {
      if (c.nodeType !== 1) continue;
      if ((c.tagName ?? "").toLowerCase() === "annotation" && /tex/i.test(c.getAttribute?.("encoding") ?? "")) return c.textContent;
      const inner = find(c);
      if (inner) return inner;
    }
    return null;
  };
  const tex = (find(math) ?? math.getAttribute?.("alttext") ?? "")
    // A TeX comment runs to the end of its line: once lines are joined it would swallow the rest.
    .replace(/(^|[^\\])%.*$/gm, "$1")
    .replace(/\s+/g, " ")
    // A dollar sign that isn't already escaped would end the formula early.
    .replace(/(\\*)\$/g, (m, slashes: string) => (slashes.length % 2 ? m : `${slashes}\\$`))
    .trim();
  // A formula can't end on a backslash: it would escape the dollar sign that closes it.
  return tex ? (/(^|[^\\])(\\\\)*\\$/.test(tex) ? `${tex} ` : tex) : null;
}

/**
 * The article's HTML as plain blocks: no markup is kept, so nothing from the page can run or restyle
 * the app. Every piece of text is kept once, in order: text runs are gathered until a block-level
 * tag starts or ends, wherever in the nesting that happens. Formulas become `$…$` (`$$…$$` when set
 * on their own line) and images become figure blocks that name where the image is.
 */
function toBlocks(html: string, pageUrl: string): Block[] {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  const out: Block[] = [];
  let buf = "";
  let math = false;
  type Ctx = { quote: boolean; item: boolean; figure?: boolean };
  const push = (block: Block) => {
    if (out.length < MAX_BLOCKS) out.push(block);
  };
  /**
   * Cells of a table row are set apart by " | "; empty cells (layout padding) leave nothing behind.
   * Only the separators put in here are touched: a bar that was in the text or in a formula stays.
   */
  const CELL = "\uE001";
  const tidy = (text: string) =>
    clean(text)
      .replace(new RegExp(`(?:\\s*${CELL}\\s*)+`, "g"), CELL)
      .replace(new RegExp(`^${CELL}|${CELL}$`, "g"), "")
      .replaceAll(CELL, " | ")
      .trim();
  // A dollar sign that was in the page's own text is kept apart from the ones that mark formulas, and
  // written back as "\\$" beside formulas (so it isn't read as one) and as "$" everywhere else.
  const LITERAL = "\uE000";
  const dollars = (text: string, hasMath: boolean) => text.replaceAll(LITERAL, hasMath ? "\\$" : "$");
  const flush = (ctx: Ctx) => {
    const text = dollars(tidy(buf), math);
    buf = "";
    if (text) push({ type: ctx.quote ? "quote" : ctx.item ? "item" : "paragraph", text, ...(math ? { math: true } : {}) });
    math = false;
  };
  /** The text of an inline run (a heading), formulas as TeX. */
  const inline = (node: DomNode): { text: string; math: boolean } => {
    let text = "";
    let has = false;
    const go = (n: DomNode) => {
      for (const c of Array.from(n.childNodes)) {
        if (c.nodeType === 3) text += (c.nodeValue ?? "").replaceAll("$", LITERAL);
        else if (c.nodeType === 1) {
          const tag = (c.tagName ?? "").toLowerCase();
          if (SKIP.has(tag)) continue;
          const tex = tag === "math" ? texOf(c) : null;
          if (tex) {
            text += `$${tex}$`;
            has = true;
          } else go(c);
        }
      }
    };
    go(node);
    return { text: dollars(clean(text), has), math: has };
  };
  const walk = (node: DomNode, ctx: Ctx) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        buf += (child.nodeValue ?? "").replaceAll("$", LITERAL);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = (child.tagName ?? "").toLowerCase();
      if (SKIP.has(tag)) continue;
      if (tag === "br") buf += "\n";
      else if (tag === "math") {
        const tex = texOf(child);
        if (!tex) buf += child.textContent ?? "";
        else {
          buf += child.getAttribute?.("display") === "block" ? ` $$${tex}$$ ` : `$${tex}$`;
          math = true;
        }
      } else if (tag === "img") {
        // A figure: where its image is (downloaded when the copy is saved) and what it's described as.
        let src: string | null = null;
        try {
          const u = new URL(child.getAttribute?.("src") ?? "", pageUrl);
          if (u.protocol === "http:" || u.protocol === "https:") src = u.toString();
        } catch {
          src = null;
        }
        const alt = clean(child.getAttribute?.("alt"));
        // A figure is an image in a <figure>, or one that stands alone in its block. An image in the
        // middle of a sentence (an emoji, an icon, a badge) is part of the sentence: its short alt text
        // stays in place, and it isn't fetched.
        const small = [child.getAttribute?.("width"), child.getAttribute?.("height")].some((v) => v && Number(v) > 0 && Number(v) <= 48);
        const alone = ctx.figure || clean(node.textContent) === "";
        if (!src || small || !alone) {
          if (alt && alt.length <= 4) buf += alt;
          continue;
        }
        flush(ctx);
        push({ type: "figure", text: /^refer to caption$/i.test(alt) ? "" : alt.slice(0, 300), src });
      } else if (tag === "pre") {
        flush(ctx);
        const code = (child.textContent ?? "").replace(/^\n+|\s+$/g, "");
        if (code) push({ type: "code", text: code });
      } else if (/^h[1-6]$/.test(tag)) {
        flush(ctx);
        const h = inline(child);
        if (h.text) push({ type: "heading", text: h.text, ...(h.math ? { math: true } : {}) });
      } else if (tag === "td" || tag === "th") {
        // A table row reads as one line, its cells apart.
        buf += CELL;
        walk(child, ctx);
      } else if (BLOCK.has(tag)) {
        flush(ctx);
        const inner = { quote: ctx.quote || tag === "blockquote", item: tag === "li" ? true : tag === "blockquote" ? false : ctx.item, figure: ctx.figure || tag === "figure" };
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
  const blocks = parsed?.content ? toBlocks(parsed.content, url) : [];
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
    // A line written as a Markdown heading ("## Results") is a heading.
    .map((p): Block => {
      const h = /^#{1,6}\s+(\S.{0,200})$/.exec(p);
      return h ? { type: "heading", text: h[1]!.replace(/\s+#+$/, "") } : { type: "paragraph", text: p };
    });
}

/** A response's body, or null when it is larger than `max` (the rest isn't read). */
async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  const body = res.body?.getReader();
  for (;;) {
    const next = await body?.read();
    if (!next || next.done) break;
    size += next.value.length;
    if (size > max) {
      await body?.cancel().catch(() => {});
      return null;
    }
    parts.push(next.value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  return bytes;
}

const MAX_IMAGES = 24;
/** Fetches tried, however many fail, and how long all of them may take together. */
const MAX_IMAGE_TRIES = 40;
const IMAGES_DEADLINE_MS = 45_000;

/** A host on this computer or its private network: an article has no business sending the gateway there. */
function privateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    h === "::1" ||
    /^(fc|fd|fe80)/.test(h)
  );
}
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_IMAGES_BYTES = 20 * 1024 * 1024;
const IMAGE_TYPES = /^image\/(png|jpeg|gif|webp|svg\+xml)$/;

/**
 * Download an article's figures so the copy is whole: a bounded number and size, images only. Each
 * figure block gets the number of its saved image; one that can't be fetched keeps its place without
 * a picture. The remote address is dropped either way: the reader never loads anything from the web.
 */
export async function fetchImages(blocks: Block[], pageUrl: string, fetchImpl: Fetch = fetch): Promise<{ blocks: Block[]; images: SavedImage[] }> {
  const images: SavedImage[] = [];
  let total = 0;
  let tries = 0;
  const deadline = Date.now() + IMAGES_DEADLINE_MS;
  /** The same image twice (a thumbnail and its figure) is fetched and saved once. */
  const seen = new Map<string, number | null>();
  let pageHost = "";
  try {
    pageHost = new URL(pageUrl).host;
  } catch {
    pageHost = "";
  }
  const out: Block[] = [];
  for (const b of blocks) {
    if (b.type !== "figure") {
      out.push(b);
      continue;
    }
    const { src, ...rest } = b;
    if (src && seen.has(src)) {
      const again = seen.get(src);
      if (again !== null && again !== undefined) out.push({ ...rest, image: again });
      else if (rest.text) out.push(rest);
      continue;
    }
    let saved: SavedImage | null = null;
    let allowed = false;
    try {
      // Images come from the web; one on this computer or its network is fetched only when the page itself is there.
      const u = src ? new URL(src) : null;
      allowed = !!u && (u.host === pageHost || !privateHost(u.hostname));
    } catch {
      allowed = false;
    }
    if (src && allowed && images.length < MAX_IMAGES && total < MAX_IMAGES_BYTES && tries < MAX_IMAGE_TRIES && Date.now() < deadline) {
      tries++;
      try {
        const res = await fetchImpl(src, { headers: { "user-agent": "Mozilla/5.0 (compatible; reader)", accept: "image/*" }, signal: AbortSignal.timeout(Math.max(1000, Math.min(15_000, deadline - Date.now()))), redirect: "follow" });
        const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
        const data = res.ok && IMAGE_TYPES.test(type) ? await readCapped(res, MAX_IMAGE_BYTES) : null;
        // Tiny images are icons and spacers, not figures.
        if (data && data.length >= 400) saved = { type, data };
      } catch {
        saved = null;
      }
    }
    if (src) seen.set(src, saved ? images.length : null);
    if (saved) {
      total += saved.data.length;
      images.push(saved);
      out.push({ ...rest, image: images.length - 1 });
    } else if (rest.text) out.push(rest); // a described figure keeps its description; an undescribed one that couldn't be saved is nothing
  }
  return { blocks: out, images };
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
  let bytes: Uint8Array;
  try {
    const got = await readCapped(res, MAX_PAGE_BYTES);
    if (!got) throw new ReaderError("That page is too large to save.");
    bytes = got;
  } catch (err) {
    if (err instanceof ReaderError) throw err;
    throw new ReaderError("The page stopped answering before it was all downloaded. Try again, or paste the article's text instead.");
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
export function saveSnapshot(store: Store, sourceId: number, article: Article, via: "link" | "paste", url: string | null, now = new Date(), images: SavedImage[] = []): Snapshot {
  const source = getSource(store, sourceId);
  let size = 0;
  // Stored blocks never name a remote image: only the number of one saved here.
  const blocks: Block[] = article.blocks
    .filter((b) => (size += b.text.length) <= MAX_TEXT)
    .map(({ src: _src, image, ...b }): Block => (b.type === "figure" && image !== undefined && image < images.length ? { ...b, image } : b))
    .filter((b) => b.type !== "figure" || b.image !== undefined || b.text);
  if (!blocks.some((b) => b.text)) throw new StateError("invalid", "There's no text to save.");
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
    store.db.run("DELETE FROM snapshot_images WHERE source_id = ?", sourceId);
    // Only the images a kept figure shows (a long article's last figures can be cut with its text).
    const shown = new Set(blocks.map((b) => b.image).filter((n) => n !== undefined));
    images.forEach((img, seq) => shown.has(seq) && store.db.run("INSERT INTO snapshot_images (source_id, seq, type, data) VALUES (?, ?, ?, ?)", sourceId, seq, img.type, img.data));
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
  const read = extractArticle(await fetchPage(url, fetchImpl), url);
  const { blocks, images } = await fetchImages(read.blocks, url, fetchImpl);
  const article = { ...read, blocks };
  // Nothing is added unless its copy is saved with it.
  return store.db.tx(() => {
    const existing = store.db.all<{ id: number; url: string; status: string }>("SELECT id, url, status FROM library_sources WHERE goal_id = ? AND url IS NOT NULL", goalId).find((r) => sameLink(r.url) === link);
    // A tutor's suggestion the learner has now saved a copy of is theirs.
    if (existing?.status === "suggested") confirmSource(store, existing.id);
    const title = article.title.length >= 2 ? article.title : `Article: ${article.title}`;
    const id = existing?.id ?? addSource(store, goalId, SourceInputSchema.parse({ kind: "site", title: title.slice(0, 300), url: new URL(url).toString(), concepts: [] }), "active", now).id;
    const snapshot = saveSnapshot(store, id, article, "link", url, now, images);
    return { source: getSource(store, id), snapshot };
  });
}

/** A link as compared with another: the part after # and tracking parameters don't make it a different page, nor does a final slash. */
export function sameLink(url: string): string {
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
  const read = extractArticle(await fetchPage(source.url, fetchImpl), source.url);
  const { blocks, images } = await fetchImages(read.blocks, source.url, fetchImpl);
  return saveSnapshot(store, sourceId, { ...read, blocks }, "link", source.url, now, images);
}

/** One of a copy's saved images. */
export function snapshotImage(store: Store, sourceId: number, seq: number): SavedImage | null {
  const r = store.db.get<{ type: string; data: Uint8Array }>("SELECT type, data FROM snapshot_images WHERE source_id = ? AND seq = ?", sourceId, seq);
  return r ? { type: r.type, data: r.data } : null;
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

/** Is this quote in the text? Checked by code: a quote counts only if it's really there (§13d). */
export function quoteInText(text: string, quote: string): boolean {
  const q = bare(quote);
  return q.length >= 3 && bare(text).includes(q);
}

/**
 * The words of `text` that a quote matches, exactly as the text has them (a quote may differ from
 * them in case, spacing and punctuation and still count), or null when they can't be located.
 */
export function quoteFrom(text: string, quote: string): string | null {
  const q = bare(quote);
  if (q.length < 3) return null;
  // The text reduced as quotes are compared, remembering where each kept character came from.
  let flat = "";
  const from: number[] = [];
  let i = 0;
  for (const ch of text) {
    for (const _ of bare(ch)) from.push(i);
    flat += bare(ch);
    i += ch.length;
  }
  const at = flat.indexOf(q);
  if (at < 0) return null;
  const last = from[at + q.length - 1]!;
  return text.slice(from[at]!, last + String.fromCodePoint(text.codePointAt(last)!).length);
}

/** Is this passage in the snapshot? */
export const quoteInSnapshot = (snapshot: Snapshot, quote: string): boolean => quoteInText(snapshotText(snapshot.blocks), quote);
