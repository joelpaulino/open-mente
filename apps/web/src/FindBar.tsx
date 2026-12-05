import { useEffect, useRef, useState } from "react";

/**
 * Find in the page (⌘F), for the desktop app: its web view has no find of its own. In a browser
 * the browser's own find is left alone.
 *
 * Matches are marked with the CSS Custom Highlight API (as saved passages are), so the page's own
 * elements aren't touched and nothing is selected: the selection belongs to "Ask the tutor" and
 * "Add note". A web view too old for that API still gets the count and is taken to each match;
 * the matches just aren't painted.
 */

/** The desktop shell's scripts are in the page there, and nowhere else. */
const inDesktopApp = () => "__TAURI_INTERNALS__" in window;

/** ⌘ on a Mac (where Ctrl+F and Ctrl+G move the caret, and ⌃⌘F is full screen); Ctrl elsewhere. */
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const findKey = (e: KeyboardEvent) => !e.altKey && (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);

/** Lower case, letter for letter: a letter whose lower case is longer ("İ") is left as it is, so places in the text don't shift. Any white space is a space. */
const fold = (t: string) => {
  let out = "";
  for (const ch of t) {
    const low = ch.toLowerCase();
    out += /\s/.test(ch) ? " ".repeat(ch.length) : low.length === ch.length ? low : ch;
  }
  return out;
};

const BLOCK = "p, li, div, section, article, h1, h2, h3, h4, h5, h6, td, th, blockquote, pre, figcaption, summary, label, button, dt, dd";

/**
 * Every place the words occur in the page's visible text, in reading order, as ranges. Letter case
 * doesn't matter, and a match may run across bold or a link; it never runs from one paragraph into
 * the next, and nothing inside `skip` (the find bar itself) is looked at.
 */
export function findRanges(root: Element, query: string, skip?: Element | null): Range[] {
  const q = fold(query);
  if (!q.trim()) return [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const el = node.parentElement;
      if (!el || !node.nodeValue || skip?.contains(el)) return NodeFilter.FILTER_REJECT;
      // A formula is on the page twice: as what is seen (kept, though it is hidden from screen readers) and as markup for them (not seen).
      const formula = el.closest(".katex-html");
      if (el.closest("script, style, noscript, textarea, [hidden], annotation, .katex-mathml, .tip") || (!formula && el.closest("[aria-hidden='true']"))) return NodeFilter.FILTER_REJECT;
      // Not on the page at all (a closed panel, a collapsed answer), or there but not to be seen.
      if (!el.getClientRects().length) return NodeFilter.FILTER_REJECT;
      const seen = (el as Element & { checkVisibility?: (o: object) => boolean }).checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true }) ?? true;
      return seen ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  // The page's text as one string, remembering where each node's text starts; a break between blocks.
  const nodes: { node: Text; at: number }[] = [];
  let text = "";
  let block: Element | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const within = n.parentElement!.closest(BLOCK);
    if (nodes.length && within !== block) text += "\n";
    block = within;
    nodes.push({ node: n as Text, at: text.length });
    text += fold(n.nodeValue ?? "");
  }
  const place = (index: number, end: boolean): [Text, number] => {
    // The node holding this position: the last one starting at or before it (for an end, strictly before).
    let lo = 0;
    let hi = nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (nodes[mid]!.at < index || (!end && nodes[mid]!.at === index)) lo = mid;
      else hi = mid - 1;
    }
    const found = nodes[lo]!;
    return [found.node, Math.min(index - found.at, found.node.length)];
  };
  const ranges: Range[] = [];
  for (let i = text.indexOf(q); i >= 0 && ranges.length < 1000; i = text.indexOf(q, i + q.length)) {
    const range = document.createRange();
    range.setStart(...place(i, false));
    range.setEnd(...place(i + q.length, true));
    ranges.push(range);
  }
  return ranges;
}

/** Bring a match into view: in the panel it is in if that scrolls, else in the page. Left alone when it can already be seen. */
function reveal(range: Range): void {
  let scroller: Element | null = null;
  for (let a = range.startContainer.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(a).overflowY) && a.scrollHeight > a.clientHeight + 1) {
      scroller = a;
      break;
    }
  }
  const at = range.getBoundingClientRect();
  const box = scroller?.getBoundingClientRect();
  const top = Math.max(box?.top ?? 0, 0);
  const bottom = Math.min(box?.bottom ?? window.innerHeight, window.innerHeight);
  if (at.top >= top + 8 && at.bottom <= bottom - 8) return;
  (scroller ?? window).scrollBy({ top: at.top + at.height / 2 - (top + bottom) / 2 });
}

export function FindBar() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  /** What was found for `q` (null: not looked for yet), and which match is being looked at. */
  const [found, setFound] = useState<{ ranges: Range[]; at: number; q: string | null }>({ ranges: [], at: 0, q: null });
  const bar = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  /** Where the keyboard was before the bar opened: it goes back there on closing. */
  const cameFrom = useRef<HTMLElement | null>(null);
  const isOpen = useRef(false);
  isOpen.current = open;

  const close = () => {
    setOpen(false);
    setFound({ ranges: [], at: 0, q: null });
    cameFrom.current?.focus?.();
    cameFrom.current = null;
  };

  // ⌘F opens it (again: selects what was typed); ⌘G and ⇧⌘G step through, as in a browser; Esc closes it from anywhere.
  useEffect(() => {
    if (!inDesktopApp()) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen.current) {
        e.preventDefault();
        return close();
      }
      if (!findKey(e)) return;
      const key = e.key.toLowerCase();
      if (key === "f" && !e.shiftKey) {
        // A question asked in the page (a dialog) has the page to itself: the bar couldn't be reached under it.
        if (document.querySelector("dialog[open]")) return;
        e.preventDefault();
        if (!isOpen.current) cameFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setOpen(true);
        requestAnimationFrame(() => {
          input.current?.focus();
          input.current?.select();
        });
      } else if (key === "g" && isOpen.current) {
        e.preventDefault();
        step(e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Look again a moment after typing stops, and whenever it is opened.
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => setFound({ ranges: findRanges(document.body, query, bar.current), at: 0, q: query }), 120);
    return () => clearTimeout(t);
  }, [open, query]);

  // Mark what was found; the one being looked at stands out and is brought into view.
  useEffect(() => {
    const marks = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
    const Mark = (globalThis as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    const current = open ? found.ranges[found.at] : undefined;
    if (marks && Mark) {
      marks.delete("find");
      marks.delete("find-current");
      if (open && found.ranges.length) marks.set("find", new Mark(...found.ranges));
      if (current) marks.set("find-current", new Mark(current));
    }
    if (current?.startContainer.isConnected) reveal(current);
    return () => {
      marks?.delete("find");
      marks?.delete("find-current");
    };
  }, [open, found]);

  // The page may have changed since (another step of the lesson, a reply still arriving): each step looks again.
  const step = (by: number) => {
    const q = input.current?.value ?? "";
    const ranges = findRanges(document.body, q, bar.current);
    setFound((f) => ({ ranges, at: ranges.length ? (Math.min(f.at, ranges.length - 1) + by + ranges.length) % ranges.length : 0, q }));
  };

  if (!open) return null;
  const looked = found.q === query;
  return (
    <div className="find-bar" ref={bar} role="search" aria-label="Find in this page">
      <input
        ref={input}
        type="search"
        value={query}
        placeholder="Find in this page"
        aria-label="Find in this page"
        autoFocus
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          step(e.shiftKey ? -1 : 1);
        }}
      />
      <span className="find-count" role="status">{query.trim() && looked ? (found.ranges.length ? `${found.at + 1} of ${found.ranges.length}${found.ranges.length >= 1000 ? "+" : ""}` : "Not found") : ""}</span>
      <button type="button" className="icon-btn" aria-label="Previous" title="Previous (⇧⏎)" disabled={!found.ranges.length} onClick={() => step(-1)}>‹</button>
      <button type="button" className="icon-btn" aria-label="Next" title="Next (⏎)" disabled={!found.ranges.length} onClick={() => step(1)}>›</button>
      <button type="button" className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={close}>×</button>
    </div>
  );
}
