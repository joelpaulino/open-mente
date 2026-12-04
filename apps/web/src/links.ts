/**
 * Links meant for a new tab ("find it", "Open the original", a museum page, where to get an API key)
 * are opened with `window.open`, from the click, before anything else sees it.
 *
 * In the desktop app the shell plugin puts a script in the page that cancels every click on such a
 * link and asks the app to open it through a permission the app doesn't grant (the page is given no
 * access to the app), so the link did nothing. `window.open` is what the app does hand to the
 * learner's browser (`build_main_window` in the desktop shell). In a browser it opens a tab, as the
 * link itself would.
 */
export function openLinksOutside(doc: Document = document): void {
  doc.addEventListener(
    "click",
    (e) => {
      // A modified click (new window, download…) is left as it was: the browser's to handle, and in the app still nothing.
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[target="_blank"][href]') : null;
      // A link in a note being written is text to edit: a click there places the caret.
      if (!a || a.isContentEditable || !/^https?:/.test(a.href)) return;
      e.preventDefault();
      e.stopPropagation();
      window.open(a.href, "_blank", "noopener,noreferrer");
    },
    // While the click is on its way down: the plugin's script listens on the way back up.
    true,
  );
}
