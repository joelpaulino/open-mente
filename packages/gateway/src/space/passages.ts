import type { Block } from "../library/reader.ts";
import type { Store } from "../state/store.ts";

/**
 * The passages of a space's document that a question is about, picked by their words: what the
 * tutor beside the document is given to answer from (RN2). No model is used.
 */

export interface Passage {
  /** The resource the passage is from. */
  id: number;
  title: string;
  /** The section it's under, if any. */
  where: string | null;
  passage: string;
}

/** About 200–250 words. */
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
export function snapshotPassages(blocks: Block[]): { heading: string | null; text: string }[] {
  const out: { heading: string | null; text: string }[] = [];
  let heading: string | null = null;
  let buf: string[] = [];
  let size = 0;
  const flush = () => {
    const text = buf.join("\n");
    buf = [];
    size = 0;
    for (const t of pieces(text)) out.push({ heading, text: t });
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

/** Words of a question that say nothing about its subject (English; elsewhere a common word may count as telling). */
const COMMON = new Set("what which when where does this that these those with from about have were will would could should they them their there then than into your some more most much many very also been being mean means explain tell give says".split(" "));

const wordsOf = (t: string) => t.normalize("NFKC").toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];

/** Every passage of a goal's saved copies, copy by copy, with its place in its copy. */
function passagesOf(store: Store, goalId: string): { p: Passage; seq: number }[] {
  const out: { p: Passage; seq: number }[] = [];
  for (const s of store.db.all<{ id: number; title: string; blocks: string }>(
    "SELECT s.id, s.title, sn.blocks FROM snapshots sn JOIN library_sources s ON s.id = sn.source_id WHERE s.goal_id = ? AND s.status = 'active' ORDER BY s.id",
    goalId,
  )) {
    let blocks: Block[];
    try {
      blocks = JSON.parse(s.blocks) as Block[];
    } catch {
      continue; // one unreadable copy doesn't hide the others
    }
    snapshotPassages(blocks).forEach(({ heading, text }, seq) => out.push({ p: { id: s.id, title: s.title, where: heading, passage: text }, seq }));
  }
  return out;
}

/**
 * The passages of a goal's saved copies that share the question's words, most shared first, at most
 * `limit`. A passage counts when it has all the question's words or one of its telling ones.
 */
export function passagesFor(store: Store, goalId: string, query: string, limit: number): Passage[] {
  const qWords = [...new Set(wordsOf(query.trim().slice(0, 500)))];
  if (!qWords.length) return [];
  const rated: { p: Passage; shared: number }[] = [];
  for (const { p } of passagesOf(store, goalId)) {
    // A word counts when a word of the passage starts with it: "limit" finds "limits", "art" doesn't find "start".
    const words = [...new Set(wordsOf(`${p.where ?? ""} ${p.passage}`))];
    const has = (w: string) => words.some((x) => x.startsWith(w));
    const shared = qWords.filter(has).length / qWords.length;
    // A word that says what the question is about: "the", "of" and "what" are in every passage.
    const telling = qWords.some((w) => w.length >= 4 && !COMMON.has(w) && has(w));
    if (telling || shared === 1) rated.push({ p, shared });
  }
  return rated.sort((a, b) => b.shared - a.shared).slice(0, limit).map((x) => x.p);
}

/**
 * How a goal's saved copies begin, at most `limit` passages: the opening of each copy before the
 * second passage of any. For a question that names nothing in the text ("What is this about?").
 */
export function openingPassages(store: Store, goalId: string, limit: number): Passage[] {
  return passagesOf(store, goalId).sort((a, b) => a.seq - b.seq).slice(0, limit).map((x) => x.p);
}
