import { createHash } from "node:crypto";
import type { Block } from "../library/reader.ts";
import type { Store } from "../state/store.ts";
import type { Embedder } from "./embedder.ts";

/**
 * Search over what the learner saved and wrote (RD1b): the saved copies of their resources and their
 * notes are split into passages; each passage gets a vector from the local model, and a search
 * compares the question's vector with them. Until a passage has its vector (or when the model can't
 * be used), it is still found by its words.
 */

export interface Passage {
  kind: "snapshot" | "note";
  /** The resource's id, or the note's. */
  refId: number;
  seq: number;
  /** The section it's under (a resource), if any. */
  heading: string | null;
  text: string;
}

/** About 200–250 words: well inside what the model reads at once. */
const PASSAGE_CHARS = 1200;

/** A long text in pieces of about PASSAGE_CHARS, cut between sentences where possible. */
function pieces(text: string): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > PASSAGE_CHARS) {
    const window = rest.slice(0, PASSAGE_CHARS);
    const stop = Math.max(window.lastIndexOf(". "), window.lastIndexOf("? "), window.lastIndexOf("! "), window.lastIndexOf("\n"));
    const cut = stop > PASSAGE_CHARS * 0.5 ? stop + 1 : (window.lastIndexOf(" ") > 0 ? window.lastIndexOf(" ") : PASSAGE_CHARS);
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** A saved copy as passages: blocks are gathered under their heading until a passage is full. */
export function snapshotPassages(sourceId: number, blocks: Block[]): Passage[] {
  const out: Passage[] = [];
  let heading: string | null = null;
  let buf: string[] = [];
  let size = 0;
  const flush = () => {
    const text = buf.join("\n");
    buf = [];
    size = 0;
    for (const t of pieces(text)) out.push({ kind: "snapshot", refId: sourceId, seq: out.length, heading, text: t });
  };
  for (const b of blocks) {
    if (b.type === "heading") {
      flush();
      heading = b.text.slice(0, 200);
      continue;
    }
    if (size + b.text.length > PASSAGE_CHARS && size > 0) flush();
    buf.push(b.text);
    size += b.text.length + 1;
  }
  flush();
  return out;
}

export function notePassages(note: { id: number; title: string; quote: string | null; text: string }): Passage[] {
  const text = [note.title, note.quote, note.text].filter(Boolean).join("\n").trim();
  return pieces(text).map((t, seq) => ({ kind: "note" as const, refId: note.id, seq, heading: null, text: t }));
}

const hashOf = (p: Passage) => createHash("sha256").update(`${p.heading ?? ""}\n${p.text}`).digest("hex").slice(0, 32);
const toBlob = (v: Float32Array) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
const fromBlob = (b: Uint8Array) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

/**
 * Bring the passages in line with what is saved now: new and changed ones are added (without a
 * vector yet), ones whose resource or note is gone or changed are removed. Cheap; no model.
 */
export function syncPassages(store: Store): { added: number; removed: number } {
  const db = store.db;
  const want = new Map<string, Passage>();
  const key = (p: { kind: string; refId: number; seq: number }, hash: string) => `${p.kind}:${p.refId}:${p.seq}:${hash}`;
  for (const s of db.all<{ source_id: number; blocks: string }>("SELECT sn.source_id, sn.blocks FROM snapshots sn JOIN library_sources s ON s.id = sn.source_id WHERE s.status = 'active'")) {
    let blocks: Block[];
    try {
      blocks = JSON.parse(s.blocks) as Block[];
    } catch {
      continue; // one unreadable copy doesn't stop everything else from being indexed
    }
    for (const p of snapshotPassages(s.source_id, blocks)) want.set(key(p, hashOf(p)), p);
  }
  for (const n of db.all<{ id: number; title: string; quote: string | null; text: string }>("SELECT id, title, quote, text FROM notes")) {
    for (const p of notePassages(n)) want.set(key(p, hashOf(p)), p);
  }
  return db.tx(() => {
    let removed = 0;
    for (const r of db.all<{ id: number; kind: string; ref_id: number; seq: number; hash: string }>("SELECT id, kind, ref_id, seq, hash FROM search_passages")) {
      const k = key({ kind: r.kind, refId: r.ref_id, seq: r.seq }, r.hash);
      if (want.has(k)) want.delete(k);
      else {
        db.run("DELETE FROM search_passages WHERE id = ?", r.id);
        removed++;
      }
    }
    for (const p of want.values()) db.run("INSERT INTO search_passages (kind, ref_id, seq, heading, text, hash) VALUES (?, ?, ?, ?, ?, ?)", p.kind, p.refId, p.seq, p.heading, p.text, hashOf(p));
    return { added: want.size, removed };
  });
}

export interface IndexStatus {
  passages: number;
  /** Passages still waiting for their vector. */
  pending: number;
  /** Why search by meaning isn't available, when it isn't. */
  problem: string | null;
}

export function indexStatus(store: Store, model: string, problem: string | null = null): IndexStatus {
  const r = store.db.get<{ n: number; pending: number }>("SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN vector IS NULL OR model IS NOT ? THEN 1 ELSE 0 END), 0) AS pending FROM search_passages", model)!;
  return { passages: r.n, pending: r.pending, problem };
}

/** Give vectors to passages that have none (or have another model's), a few at a time. Returns how many it did. */
export async function embedPending(store: Store, embedder: Embedder, limit = 16): Promise<number> {
  const rows = store.db.all<{ id: number; heading: string | null; text: string }>("SELECT id, heading, text FROM search_passages WHERE vector IS NULL OR model IS NOT ? ORDER BY id LIMIT ?", embedder.model, limit);
  if (!rows.length) return 0;
  const vectors = await embedder.embed(rows.map((r) => (r.heading ? `${r.heading}\n${r.text}` : r.text)), "passage");
  store.db.tx(() => {
    // A passage removed meanwhile just isn't updated.
    rows.forEach((r, i) => store.db.run("UPDATE search_passages SET vector = ?, model = ? WHERE id = ?", toBlob(vectors[i]!), embedder.model, r.id));
  });
  return rows.length;
}

export interface SearchHit {
  kind: "resource" | "note";
  /** The resource's id, or the note's. */
  id: number;
  title: string;
  /** Where it is: the section of the resource, or the notebook. */
  where: string | null;
  /** The passage that matched. */
  passage: string;
  goalSlug: string | null;
  notebookId: number | null;
  /** 0–1: how close the passage is to the question. */
  score: number;
  /** Found by what it means, or only by its words. */
  by: "meaning" | "words";
}

/** Similarity (cosine) of unrelated text, of text on the same subject, the least that counts, and how far behind the best a hit may be. */
const SIM_UNRELATED = 0.76;
const SIM_SAME = 0.92;
const SIM_FLOOR = 0.8;
/** Wide enough that the same thing in another language (about 0.1 below its same-language twin) still shows. */
const SIM_SPREAD = 0.11;

/** Words of a question that say nothing about its subject (English; elsewhere a common word may count as telling). */
const COMMON = new Set("what which when where does this that these those with from about have were will would could should they them their there then than into your some more most much many very also been being mean means explain tell give says".split(" "));

const fold = (t: string) => t.normalize("NFKC").toLocaleLowerCase();
const wordsOf = (t: string) => fold(t).match(/[\p{L}\p{N}]{2,}/gu) ?? [];

type Row = { id: number; kind: "snapshot" | "note"; ref_id: number; heading: string | null; text: string; vector: Uint8Array | null; model: string | null };

/**
 * The passages closest to a question, best first, at most `perItem` from one resource or note.
 * Passages with a vector are ranked by meaning (with a small bonus for sharing the question's words);
 * the rest, or all of them when `embedder` is null or fails, by words alone. `material` (with a
 * goal): for picking what a model reads, not for a results list. Only that goal's saved copies are
 * looked at, and a passage that isn't close in meaning still counts when it has one of the
 * question's telling words (not all of them).
 */
export async function search(store: Store, embedder: Embedder | null, query: string, opts: { goalId?: string | null; limit?: number; perItem?: number; material?: boolean } = {}): Promise<{ hits: SearchHit[]; by: "meaning" | "words" }> {
  const q = query.trim().slice(0, 500);
  if (q.length < 2) return { hits: [], by: "words" };
  const material = !!opts.material && !!opts.goalId;
  const rows = material
    ? store.db.all<Row>("SELECT id, kind, ref_id, heading, text, vector, model FROM search_passages WHERE kind = 'snapshot' AND ref_id IN (SELECT id FROM library_sources WHERE goal_id = ? AND status = 'active')", opts.goalId!)
    : store.db.all<Row>("SELECT id, kind, ref_id, heading, text, vector, model FROM search_passages");
  let qv: Float32Array | null = null;
  if (embedder && rows.some((r) => r.vector && r.model === embedder.model)) {
    try {
      qv = (await embedder.embed([q], "query"))[0] ?? null;
    } catch {
      qv = null; // the model can't be used right now: words still work
    }
  }
  const qWords = [...new Set(wordsOf(q))];
  const rated = rows.map((r) => {
    // A word counts when a word of the passage starts with it: "limit" finds "limits", "art" doesn't find "start".
    const words = [...new Set(wordsOf(`${r.heading ?? ""} ${r.text}`))];
    const shared = qWords.length ? qWords.filter((w) => words.some((x) => x.startsWith(w))).length / qWords.length : 0;
    // A word that says what the question is about: "the", "of" and "what" are in every passage.
    const telling = material && qWords.some((w) => w.length >= 4 && !COMMON.has(w) && words.some((x) => x.startsWith(w)));
    let dot: number | null = null;
    if (qv && r.vector && r.model === embedder!.model) {
      const v = fromBlob(r.vector);
      dot = 0;
      for (let i = 0; i < v.length; i++) dot += v[i]! * qv[i]!;
    }
    return { r, shared, dot, telling };
  });
  // This model's similarities are bunched: about 0.72–0.80 for unrelated text, 0.84 and up for the
  // same subject (measured on multilingual-e5-small). So a passage counts when it is clearly above
  // the unrelated range and not far behind the best one; a passage with all the question's words
  // always counts.
  const best = Math.max(0, ...rated.map((x) => x.dot ?? 0));
  const floor = Math.max(SIM_FLOOR, best - SIM_SPREAD);
  const scored = rated
    .map(({ r, shared, dot, telling }) => {
      if (dot !== null) {
        const meaning = Math.min(1, Math.max(0, (dot - SIM_UNRELATED) / (SIM_SAME - SIM_UNRELATED)));
        // Kept for its words alone (too far in meaning): say so, as for a passage without a vector.
        if (dot < floor) return { r, score: shared * 0.6, by: "words" as const, keep: telling || shared === 1 };
        return { r, score: Math.min(1, meaning * 0.85 + shared * 0.15), by: "meaning" as const, keep: true };
      }
      return { r, score: shared * 0.6, by: "words" as const, keep: telling || shared === 1 };
    })
    .filter((x) => x.keep)
    .sort((a, b) => b.score - a.score);

  const hits: SearchHit[] = [];
  const perItem = opts.perItem ?? 2;
  const seen = new Map<string, number>();
  for (const { r, score, by } of scored) {
    if (hits.length >= (opts.limit ?? 20)) break;
    const k = `${r.kind}:${r.ref_id}`;
    if ((seen.get(k) ?? 0) >= perItem) continue;
    const hit = r.kind === "snapshot" ? resourceHit(store, r, opts.goalId ?? null) : noteHit(store, r, opts.goalId ?? null);
    if (!hit) continue;
    seen.set(k, (seen.get(k) ?? 0) + 1);
    hits.push({ ...hit, score: Math.round(score * 100) / 100, by });
  }
  return { hits, by: qv ? "meaning" : "words" };
}

function resourceHit(store: Store, r: Row, goalId: string | null): Omit<SearchHit, "score" | "by"> | null {
  const s = store.db.get<{ title: string; goal_id: string; slug: string }>("SELECT s.title, s.goal_id, g.slug FROM library_sources s JOIN goals g ON g.id = s.goal_id WHERE s.id = ? AND s.status = 'active'", r.ref_id);
  if (!s || (goalId && s.goal_id !== goalId)) return null;
  return { kind: "resource", id: r.ref_id, title: s.title, where: r.heading, passage: r.text, goalSlug: s.slug, notebookId: null };
}

function noteHit(store: Store, r: Row, goalId: string | null): Omit<SearchHit, "score" | "by"> | null {
  const n = store.db.get<{ title: string; text: string; quote: string | null; notebook_id: number; general: number; b_title: string; goal_id: string | null; slug: string | null; statement: string | null }>(
    `SELECT n.title, n.text, n.quote, n.notebook_id, b.general, b.title AS b_title, b.goal_id, g.slug, g.statement
     FROM notes n JOIN notebooks b ON b.id = n.notebook_id LEFT JOIN goals g ON g.id = b.goal_id WHERE n.id = ?`,
    r.ref_id,
  );
  // With a goal chosen: its notebook and the general one.
  if (!n || (goalId && n.goal_id !== goalId && !n.general)) return null;
  return {
    kind: "note",
    id: r.ref_id,
    // A note's name in a list: its title, else how it starts, else what it quotes.
    title: n.title.trim() || n.text.split("\n")[0]?.slice(0, 80) || (n.quote ? `“${n.quote.slice(0, 70)}${n.quote.length > 70 ? "…" : ""}”` : "Note"),
    where: n.general ? "General notes" : (n.statement ?? n.b_title),
    passage: r.text,
    goalSlug: n.slug,
    notebookId: n.notebook_id,
  };
}

/**
 * Keeps the index current in the background: after something is saved, `kick()` brings the passages
 * in line and embeds the new ones, a few at a time, without holding the gateway up.
 */
export class Indexer {
  readonly #store: Store;
  readonly embedder: Embedder & { problem?: string | null };
  #running: Promise<void> | null = null;
  #again = false;
  #stopped = false;
  #problem: string | null = null;

  constructor(store: Store, embedder: Embedder & { problem?: string | null }) {
    this.#store = store;
    this.embedder = embedder;
  }

  /** Something changed (or the app started): catch up. Safe to call often. */
  kick(): void {
    if (this.#stopped) return;
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#problem = null;
    this.#running = this.#run()
      .catch((err) => {
        // Whatever stopped it (the model, a bad row) is why passages are still waiting: the page says so instead of "reading…".
        this.#problem = (err as Error).message;
        console.error(`[search] indexing stopped: ${this.#problem}`);
      })
      .finally(() => {
        this.#running = null;
        if (this.#again && !this.#stopped) {
          this.#again = false;
          this.kick();
        }
      });
  }

  async #run(): Promise<void> {
    syncPassages(this.#store);
    while (!this.#stopped && (await embedPending(this.#store, this.embedder, 8)) > 0) {
      // More was saved meanwhile: its passages join the queue.
      if (this.#again) {
        this.#again = false;
        syncPassages(this.#store);
      }
    }
  }

  /** Resolves when it has caught up (tests). */
  async idle(): Promise<void> {
    while (this.#running) await this.#running;
  }

  status(): IndexStatus {
    return indexStatus(this.#store, this.embedder.model, this.#running ? null : (this.#problem ?? null));
  }

  stop(): void {
    this.#stopped = true;
  }
}
