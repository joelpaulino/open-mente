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

/**
 * Copying text that holds a typeset formula copies the formula as it is written (`$x^2$`), so it
 * can be pasted into an answer, a note or the tutor's box and still be the formula; a browser's own
 * copy gives each formula's glyphs twice, run together. Only for a selection inside one text the app
 * drew (a problem, a paragraph of a lesson, a reply): one that reaches across cards or panels, holds
 * a block of code, has no formula in it, or is in a box being typed in is left to the browser.
 */
export function copyFormulasAsWritten(): void {
  document.addEventListener("copy", (e) => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !e.clipboardData) return;
    const range = sel.getRangeAt(0);
    const within = (n: Node) => (n.nodeType === 1 ? (n as Element) : n.parentElement);
    const around = within(range.commonAncestorContainer);
    if (!around?.closest(".math-text") || around.closest("input, textarea, math-field, [contenteditable]")) return;
    const picked = range.cloneContents();
    if (picked.querySelector("pre")) return;
    const formula = (n: Node) => !!within(n)?.closest(".katex");
    if (!formula(range.startContainer) && !formula(range.endContainer) && !picked.querySelector(".katex")) return;
    e.clipboardData.setData("text/plain", selectionText(range));
    e.preventDefault();
  });
}
