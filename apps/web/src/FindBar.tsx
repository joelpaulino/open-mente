import { useEffect, useRef, useState } from "react";

/**
 * Find in the page (⌘F), for the desktop app: its web view has no find of its own. In a browser
 * the browser's own find is left alone.
 *
 * Matches are marked with the CSS Custom Highlight API (as saved passages are), so the page's own
 * elements aren't touched and nothing is selected: the selection belongs to "Ask the tutor" and
 * "Add note".
 */

/** The desktop shell's scripts are in the page there, and nowhere else. */
const inDesktopApp = () => "__TAURI_INTERNALS__" in window;

const BLOCK = "p, li, div, section, article, h1, h2, h3, h4, h5, h6, td, th, blockquote, pre, figcaption, summary, label, button, dt, dd";

/**
 * Every place the words occur in the page's visible text, in reading order, as ranges. Letter case
 * doesn't matter, and a match may run across bold or a link; it never runs from one paragraph into
 * the next, and nothing inside `skip` (the find bar itself) is looked at.
 */
export function findRanges(root: Element, query: string, skip?: Element | null): Range[] {
  const q = query.toLowerCase();
  if (!q.trim()) return [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const el = node.parentElement;
      if (!el || !node.nodeValue || skip?.contains(el)) return NodeFilter.FILTER_REJECT;
      if (el.closest("script, style, noscript, textarea, [hidden], [aria-hidden='true'], annotation")) return NodeFilter.FILTER_REJECT;
      // Not on the page at all (a closed panel, a collapsed answer).
      return el.getClientRects().length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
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
    text += (n.nodeValue ?? "").toLowerCase();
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

export function FindBar() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ ranges: Range[]; at: number }>({ ranges: [], at: 0 });
  const bar = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  // ⌘F / Ctrl+F opens it (again: selects what was typed); ⌘G and ⇧⌘G step through, as in a browser.
  useEffect(() => {
    if (!inDesktopApp()) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "f" && !e.shiftKey) {
        e.preventDefault();
        setOpen(true);
        requestAnimationFrame(() => input.current?.select());
      } else if (key === "g") {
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
    const t = setTimeout(() => setFound({ ranges: findRanges(document.body, query, bar.current), at: 0 }), 120);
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
    } else if (current) {
      // An older web view: the match is selected instead.
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(current);
    }
    (current?.startContainer.parentElement)?.scrollIntoView({ block: "center", inline: "nearest" });
    return () => {
      marks?.delete("find");
      marks?.delete("find-current");
    };
  }, [open, found]);

  const step = (by: number) =>
    setFound((f) => {
      // The page changed under the matches (another step of the lesson, a new reply): look again.
      const ranges = f.ranges.length && f.ranges.every((r) => r.startContainer.isConnected) ? f.ranges : findRanges(document.body, input.current?.value ?? "", bar.current);
      return { ranges, at: ranges.length ? (f.at + by + ranges.length) % ranges.length : 0 };
    });

  if (!open) return null;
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
          if (e.key === "Enter") {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            setOpen(false);
          }
        }}
      />
      <span className="find-count" role="status">{query.trim() ? (found.ranges.length ? `${found.at + 1} of ${found.ranges.length}` : "Not found") : ""}</span>
      <button type="button" className="icon-btn" aria-label="Previous" title="Previous (⇧⏎)" disabled={!found.ranges.length} onClick={() => step(-1)}>‹</button>
      <button type="button" className="icon-btn" aria-label="Next" title="Next (⏎)" disabled={!found.ranges.length} onClick={() => step(1)}>›</button>
      <button type="button" className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => setOpen(false)}>×</button>
    </div>
  );
}
