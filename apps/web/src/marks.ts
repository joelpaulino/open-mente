import { useEffect, useRef, useState, type RefObject } from "react";

/**
 * Saved passages found again in text that is on the page (NB6, D65). A passage is matched by its
 * letters and digits only, as quotes are checked elsewhere, so spacing, punctuation and how a
 * formula is typeset don't matter; a typeset formula counts as its TeX, which is what a selection
 * of it is saved as. Nothing in the page is changed to mark a passage: the browser paints the
 * ranges (the CSS Custom Highlight API), so React's own elements stay as it made them.
 */

/** Where a passage was highlighted: the few words before and after it, to tell it from the same words elsewhere. */
export interface Anchor {
  before: string;
  after: string;
}

const ALNUM = /[\p{L}\p{N}]/u;
/** A character as it is compared: lower case, or nothing when it isn't a letter or digit (or changes length in lower case, like "İ"). */
const plain = (c: string): string => {
  if (!ALNUM.test(c)) return "";
  const low = c.toLowerCase();
  return low.length === c.length ? low : "";
};
/** Letters and digits only, lower case: character by character, the same way the page's text is read. */
export const bare = (text: string): string => Array.from(text).map(plain).join("");
/** A short fingerprint of a text: changes when the text does, whatever its length. */
export function fingerprint(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${h}`;
}

interface Index {
  text: string;
  /** For each character of `text`: the node it is in and where (a formula's characters all point at the formula). */
  at: { node: Node; offset: number; len: number; whole: boolean }[];
}

/** The letters and digits of an element's text, each with where it is. Formulas count as their TeX. */
export function textIndex(root: Element): Index {
  const index: Index = { text: "", at: [] };
  const add = (chars: string, where: (i: number) => Index["at"][number]) => {
    Array.from(chars).forEach((c, i) => {
      // One entry per UTF-16 unit, so positions line up with the string.
      const low = plain(c);
      for (let k = 0; k < low.length; k++) {
        index.text += low[k];
        index.at.push(where(i));
      }
    });
  };
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const text = node.textContent ?? "";
      // Offsets are in UTF-16 units: walk by unit, not by code point.
      let unit = 0;
      for (const c of Array.from(text)) {
        const from = unit;
        unit += c.length;
        const low = plain(c);
        for (let k = 0; k < low.length; k++) {
          index.text += low[k];
          index.at.push({ node, offset: from, len: c.length, whole: false });
        }
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (el.classList.contains("katex")) {
      const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? el.querySelector(".katex-html")?.textContent ?? "";
      add(tex, () => ({ node: el, offset: 0, len: 0, whole: true }));
      return;
    }
    // Not the learner's reading text: controls, and the marker this module draws.
    // (Nor a lesson's figures: they arrive after the text, and aren't the lesson's to quote or correct.)
    if (el.matches("button, select, textarea, input, script, style, .note-mark-tip, .tutor-artworks, .vector-diagram")) return;
    for (const child of Array.from(el.childNodes)) walk(child);
  };
  walk(root);
  return index;
}

/** How many characters two strings share, counted from the end of one and the start of the other. */
const sharedEnd = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
};
const sharedStart = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
};

/** Where a passage is in an index: the occurrence whose surroundings fit the anchor best, or the first. Null when it isn't there. */
export function locate(index: Index, quote: string, anchor?: Anchor | null): [number, number] | null {
  const q = bare(quote);
  if (q.length < 3) return null;
  let best: [number, number] | null = null;
  let score = -1;
  for (let from = index.text.indexOf(q); from >= 0; from = index.text.indexOf(q, from + 1)) {
    const s = anchor ? sharedEnd(index.text.slice(0, from), anchor.before) + sharedStart(index.text.slice(from + q.length), anchor.after) : 0;
    if (s > score) {
      score = s;
      best = [from, from + q.length];
    }
    if (!anchor) break;
  }
  return best;
}

const CONTEXT = 32;
/** The anchor of a selection inside `root`: the letters and digits just before and after it. */
export function anchorOf(root: Element, picked: Range): Anchor | null {
  // As a selection is saved: one that starts or ends partway through a formula takes the whole formula.
  const selected = picked.cloneRange();
  const formula = (n: Node) => (n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest(".katex") ?? null;
  const first = formula(selected.startContainer);
  if (first) selected.setStartBefore(first);
  const last = formula(selected.endContainer);
  if (last) selected.setEndAfter(last);
  const index = textIndex(root);
  const before = document.createRange();
  before.selectNodeContents(root);
  try {
    before.setEnd(selected.startContainer, selected.startOffset);
  } catch {
    return null;
  }
  const lead = bare(rangeText(before));
  const all = index.text;
  // The selection's own text follows what comes before it.
  const from = Math.min(lead.length, all.length);
  const own = bare(rangeText(selected));
  return { before: all.slice(Math.max(0, from - CONTEXT), from), after: all.slice(from + own.length, from + own.length + CONTEXT) };
}

/** A range's text as the index reads it: formulas as their TeX. */
function rangeText(range: Range): string {
  const frag = range.cloneContents();
  for (const el of Array.from(frag.querySelectorAll(".katex"))) {
    el.replaceWith(el.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? el.querySelector(".katex-html")?.textContent ?? "");
  }
  for (const el of Array.from(frag.querySelectorAll("button, select, textarea, input, script, style, .tutor-artworks, .vector-diagram"))) el.remove();
  return frag.textContent ?? "";
}

function toRange(index: Index, [from, to]: [number, number]): Range {
  const range = document.createRange();
  const first = index.at[from]!;
  const last = index.at[to - 1]!;
  if (first.whole) range.setStartBefore(first.node);
  else range.setStart(first.node, first.offset);
  if (last.whole) range.setEndAfter(last.node);
  else range.setEnd(last.node, last.offset + last.len);
  return range;
}

export interface MarkedNote {
  id: number;
  quote: string | null;
  /** The learner's own words on the passage, if any. */
  text: string;
  anchor?: Anchor | null;
  /** It was highlighted in this very text: if it isn't found, the text has changed. */
  expected?: boolean;
}

type Highlights = Map<string, unknown> & { set(name: string, value: unknown): unknown; delete(name: string): boolean };
const registry = (): Highlights | null => (typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined" ? (CSS as unknown as { highlights: Highlights }).highlights : null);
declare const Highlight: undefined | (new (...ranges: Range[]) => unknown);

/** Every marking on the page, by who drew it: the painted sets are rebuilt from all of them. */
const drawn = new Map<symbol, { passage: Range[]; own: Range[] }>();
function repaint() {
  const reg = registry();
  if (!reg || !Highlight) return;
  for (const name of ["passage", "own"] as const) {
    const ranges = [...drawn.values()].flatMap((d) => d[name]);
    if (ranges.length) reg.set(`note-${name}`, new Highlight(...ranges));
    else reg.delete(`note-${name}`);
  }
}

/**
 * Mark the notes' passages in `root`'s text. A passage with the learner's own words on it gets the
 * note marker; pointing at it shows those words, and clicking it opens the note. With `paint` off
 * the passage's background is left to the page (the reader marks its own).
 * Returns how many passages are marked, the notes whose passage isn't in the text any more, and the
 * note being pointed at (to show its words by the pointer).
 */
export function useNoteMarks(
  root: RefObject<HTMLElement | null>,
  notes: readonly MarkedNote[],
  opts: { paint?: boolean; onOpen?: (noteId: number) => void; /** Changes when the text does. */ version?: unknown } = {},
): {
  marked: number;
  missing: number[];
  tip: { text: string; x: number; y: number } | null;
  /** Several notes on the passage clicked: which to open. */
  choices: { x: number; y: number; notes: { id: number; label: string }[] } | null;
  closeChoices: () => void;
  /** Bring a note's passage into view and point it out for a moment. False when it isn't in the text. */
  reveal: (noteId: number) => boolean;
} {
  const [state, setState] = useState<{ marked: number; missing: number[] }>({ marked: 0, missing: [] });
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [choices, setChoices] = useState<{ x: number; y: number; notes: { id: number; label: string }[] } | null>(null);
  const placed = useRef<{ note: MarkedNote; range: Range }[]>([]);
  const me = useRef(Symbol("marks"));
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onOpen = useRef(opts.onOpen);
  onOpen.current = opts.onOpen;
  const key = notes.map((n) => `${n.id}:${fingerprint(n.text)}:${n.quote?.length ?? 0}:${n.expected ? 1 : 0}`).join(",");

  useEffect(() => {
    const el = root.current;
    const id = me.current;
    if (!el) return;
    const index = textIndex(el);
    const found: { note: MarkedNote; range: Range }[] = [];
    const missing: number[] = [];
    for (const note of notes) {
      // Too little to look for (a lone symbol): not marked, and not called missing either.
      if (!note.quote || bare(note.quote).length < 3) continue;
      const span = locate(index, note.quote, note.anchor);
      if (span) found.push({ note, range: toRange(index, span) });
      else if (note.expected) missing.push(note.id);
    }
    placed.current = found;
    drawn.set(id, { passage: opts.paint === false ? [] : found.map((f) => f.range), own: found.filter((f) => f.note.text.trim()).map((f) => f.range) });
    repaint();
    setState((s) => (s.marked === found.length && s.missing.join() === missing.join() ? s : { marked: found.length, missing }));
    el.dataset.noteMarks = String(found.length);
    return () => {
      drawn.delete(id);
      repaint();
    };
  }, [key, opts.version, opts.paint]);

  // Pointing at a marked passage shows the note's words; clicking opens the note.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const under = (e: MouseEvent) =>
      placed.current.filter((p) => Array.from(p.range.getClientRects()).some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom));
    const move = (e: MouseEvent) => {
      const hit = under(e);
      const words = hit.find((h) => h.note.text.trim());
      el.style.cursor = hit.length && onOpen.current ? "pointer" : "";
      setTip((t) => {
        if (!words) return t ? null : t;
        const text = words.note.text.trim().slice(0, 240);
        return t && t.text === text && Math.abs(t.x - e.clientX) < 24 && Math.abs(t.y - e.clientY) < 24 ? t : { text, x: e.clientX, y: e.clientY };
      });
    };
    const leave = () => {
      el.style.cursor = "";
      setTip(null);
    };
    let opening: ReturnType<typeof setTimeout> | null = null;
    const click = (e: MouseEvent) => {
      // The first click of a double or triple click is the start of a selection, not a request to open the note.
      if (opening) clearTimeout(opening);
      opening = null;
      // A click that ends a selection, or lands on something of the page's own, isn't for the note either.
      if (e.detail > 1 || !onOpen.current || !window.getSelection()?.isCollapsed || (e.target as Element | null)?.closest?.("a, button, summary, input, textarea, select")) return;
      const hit = under(e);
      if (hit.length === 0) return;
      const { clientX: x, clientY: y } = e;
      opening = setTimeout(() => {
        opening = null;
        if (!window.getSelection()?.isCollapsed) return;
        // Several notes with the learner's words on this passage: a short list to pick from. (A tutor reply
        // kept about it doesn't stand in the way of the learner's own note.)
        const own = hit.filter((h) => h.note.text.trim());
        if (own.length === 1) onOpen.current?.(own[0]!.note.id);
        else if (hit.length > 1) {
          const label = (n: MarkedNote) => (n.text.trim() || `“${(n.quote ?? "").trim()}”`).replace(/\s+/g, " ").slice(0, 70);
          setChoices({ x, y, notes: hit.map((h) => ({ id: h.note.id, label: label(h.note) })) });
        } else onOpen.current?.(hit[0]!.note.id);
      }, 280);
    };
    el.addEventListener("mousemove", move);
    el.addEventListener("mouseleave", leave);
    el.addEventListener("click", click);
    return () => {
      el.removeEventListener("mousemove", move);
      el.removeEventListener("mouseleave", leave);
      el.removeEventListener("click", click);
      if (opening) clearTimeout(opening);
      el.style.cursor = "";
      setTip(null);
    };
    // The text's element can come and go (a lesson's steps): listen on the one that is there now.
  }, [opts.version]);

  const reveal = (noteId: number): boolean => {
    const at = placed.current.find((p) => p.note.id === noteId);
    if (!at) return false;
    // The passage itself to the middle of the window (not the whole paragraph or formula it starts in).
    const box = at.range.getBoundingClientRect();
    window.scrollBy({ top: box.top + box.height / 2 - window.innerHeight / 2, behavior: "smooth" });
    const reg = registry();
    if (reg && Highlight) {
      reg.set("note-flash", new Highlight(at.range));
      if (flashTimer.current) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => reg.delete("note-flash"), 2200);
    }
    return true;
  };
  return { ...state, tip, choices, closeChoices: () => setChoices(null), reveal };
}
