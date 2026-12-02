/**
 * What a selection says, as text that can be quoted: a typeset formula becomes its TeX (`$…$`, or
 * `$$…$$` when it's set on its own line) instead of the jumble its glyphs copy as, and blocks and
 * table cells stay apart.
 */
export function selectionText(selected: Range): string {
  // A selection that starts or ends partway through a formula (a triple click on its paragraph does
  // that) takes the whole formula: half of one can't be quoted.
  const range = selected.cloneRange();
  const formula = (n: Node) => (n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest(".katex-display, .katex") ?? null;
  const first = formula(range.startContainer);
  if (first) range.setStartBefore(first.closest(".katex-display") ?? first);
  const last = formula(range.endContainer);
  if (last) range.setEndAfter(last.closest(".katex-display") ?? last);
  const frag = range.cloneContents();
  const texOf = (el: Element) => el.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
  for (const el of Array.from(frag.querySelectorAll(".katex-display"))) {
    const tex = texOf(el);
    if (tex) el.replaceWith(`$$${tex}$$`);
  }
  for (const el of Array.from(frag.querySelectorAll(".katex"))) {
    const tex = texOf(el);
    el.replaceWith(tex ? `$${tex}$` : (el.querySelector(".katex-html")?.textContent ?? ""));
  }
  for (const el of Array.from(frag.querySelectorAll("p, li, tr, br, h2, h3, pre, blockquote, figure"))) el.after("\n");
  for (const el of Array.from(frag.querySelectorAll("td, th"))) el.after(" ");
  return (frag.textContent ?? "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
