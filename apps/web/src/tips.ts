/**
 * What an element's `title` says, shown in a small label by the page while the pointer rests on it.
 *
 * The desktop app's window shows no native tooltips, so every hint written as a `title` (a sidebar
 * entry's full name, the tokens behind a cost estimate) was invisible there. The label is drawn
 * here instead, in the app and in a browser alike. In a browser the element's `title` is set aside
 * while the pointer is on it, so the browser doesn't show its own beside it, and put back when the
 * pointer leaves.
 */
export function showTitlesAsTips(doc: Document = document): void {
  let over: Element | null = null;
  let held = "";
  // The app's window shows no tooltip of its own, so there the title stays where it is: nothing to
  // set aside, and nothing that could be put back stale.
  const aside = !("__TAURI_INTERNALS__" in (doc.defaultView ?? {}));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tip: HTMLElement | null = null;

  const leave = () => {
    clearTimeout(timer);
    tip?.remove();
    tip = null;
    // Put back, unless the page has given it a new one meanwhile.
    if (aside && over?.isConnected && !over.hasAttribute("title")) over.setAttribute("title", held);
    over = null;
  };
  const show = (el: Element, text: string) => {
    if (!el.isConnected) return leave();
    tip = doc.createElement("div");
    tip.className = "tip";
    tip.setAttribute("role", "tooltip");
    tip.textContent = text;
    // (Inside an open dialog when the element is in one: a dialog is drawn over everything outside it.)
    (el.closest("dialog[open]") ?? doc.body).append(tip);
    const r = el.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const view = doc.documentElement;
    // Under the element, or above it when there is no room below; kept inside the window.
    const top = r.bottom + 6 + h > view.clientHeight - 4 && r.top - 6 - h >= 4 ? r.top - 6 - h : r.bottom + 6;
    tip.style.left = `${Math.max(6, Math.min(r.left, view.clientWidth - w - 6))}px`;
    tip.style.top = `${top}px`;
  };

  doc.addEventListener("mouseover", (e) => {
    const el = e.target instanceof Element ? (over?.contains(e.target) ? over : e.target.closest("[title]")) : null;
    if (over && (el === over || (!el && e.target instanceof Node && over.contains(e.target)))) return;
    leave();
    const text = el?.getAttribute("title")?.trim();
    if (!el || !text) return;
    over = el;
    held = el.getAttribute("title")!;
    if (aside) el.removeAttribute("title");
    timer = setTimeout(() => show(el, text), 350);
  });
  doc.addEventListener("mouseout", (e) => {
    if (over && !(e.relatedTarget instanceof Node && over.contains(e.relatedTarget))) leave();
  });
  // Anything else the learner does takes the label away.
  for (const type of ["pointerdown", "mousedown", "keydown", "wheel", "scroll", "blur"]) (type === "blur" ? doc.defaultView! : doc).addEventListener(type, leave, { capture: true, passive: true });
}
