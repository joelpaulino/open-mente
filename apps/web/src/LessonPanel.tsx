import { useEffect, useLayoutEffect, useState } from "react";

/**
 * The lesson's workspace (D88): the tools are a strip down the right edge, and the one that is open
 * is a panel docked beside it, as wide as the learner drags it. The lesson keeps a readable column
 * in what is left; when the window is too narrow for the sidebar, the lesson and the panel, the
 * sidebar steps aside while the panel is open.
 */

/** Widths in px. RAIL and SIDEBAR match the stylesheet (`--rail-w`, the `.app` grid). */
export const RAIL = 76;
const SIDEBAR = 248;
/** The page's own margins beside the lesson. */
const GUTTERS = 88;
const DEFAULT = 420;
const MIN = 320;
/** The least the lesson is left with when the panel is dragged wider. */
const LESSON_MIN = 440;
/** Under this the lesson is cramped beside the sidebar and the panel: the sidebar steps aside. */
const LESSON_COMFORT = 520;
/** Narrower windows have no room for a panel beside the lesson: it sits over it. */
const BESIDE_FROM = 900;
const PREF = "openmente.lessonPanelWidth";

/** How wide the panel is in a window, given the width asked for, and whether the sidebar gives way to it. */
export function panelLayout(windowWidth: number, wanted: number): { width: number; hideSidebar: boolean } {
  const width = Math.round(Math.min(Math.max(wanted, MIN), Math.max(MIN, windowWidth - RAIL - GUTTERS - LESSON_MIN)));
  const hideSidebar = windowWidth >= BESIDE_FROM && windowWidth - SIDEBAR - RAIL - width - GUTTERS < LESSON_COMFORT;
  return { width, hideSidebar };
}

function remembered(): number {
  try {
    return Number(localStorage.getItem(PREF)) || DEFAULT;
  } catch {
    return DEFAULT;
  }
}

/** Sizes the open panel and tells the page around the lesson about it. Returns the resizer's props. */
export function useLessonPanel(open: boolean): { width: number; resize: (wanted: number, keep?: boolean) => void; reset: () => void } {
  const [wanted, setWanted] = useState(remembered);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const { width, hideSidebar } = panelLayout(windowWidth, wanted);
  // The page's margin and the sidebar are outside the lesson: they read these from the document.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--lesson-panel-w", `${width}px`);
    root.toggleAttribute("data-lesson-tight", open && hideSidebar);
    return () => {
      root.style.removeProperty("--lesson-panel-w");
      root.removeAttribute("data-lesson-tight");
    };
  }, [width, open, hideSidebar]);
  const resize = (next: number, keep = true) => {
    const fitted = panelLayout(window.innerWidth, next).width;
    setWanted(fitted);
    if (keep) {
      try {
        localStorage.setItem(PREF, String(fitted));
      } catch {
        // Not remembered: the panel still resizes.
      }
    }
  };
  return { width, resize, reset: () => resize(DEFAULT) };
}

/** The panel's left edge: drag it, or use the arrow keys, to give the panel or the lesson more room. */
export function PanelResizer({ width, resize, reset }: { width: number; resize: (wanted: number, keep?: boolean) => void; reset: () => void }) {
  const [dragging, setDragging] = useState(false);
  const fromPointer = (x: number) => window.innerWidth - RAIL - x;
  return (
    <div
      className={`panel-resizer ${dragging ? "dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the panel"
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize; double-click to reset"
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
      }}
      onPointerMove={(e) => dragging && resize(fromPointer(e.clientX), false)}
      onPointerUp={(e) => {
        if (!dragging) return;
        setDragging(false);
        resize(fromPointer(e.clientX));
      }}
      onPointerCancel={() => setDragging(false)}
      onDoubleClick={reset}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        resize(width + (e.key === "ArrowLeft" ? 24 : -24));
      }}
    />
  );
}
