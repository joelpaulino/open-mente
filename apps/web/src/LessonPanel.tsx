import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * The lesson's workspace (D88): the tools are a strip down the right edge, and the one that is open
 * is a panel docked beside it, as wide as the learner drags it. The lesson keeps a readable column
 * in what is left; when the window is too narrow for the sidebar, the whole lesson column and the
 * panel, the sidebar steps aside while the panel is open.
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
/** The lesson's whole column: the sidebar stays beside an open panel only while the lesson keeps this. */
const LESSON_FULL = 760;
/** Narrower windows have no room for a panel beside the lesson: it sits over it. */
const BESIDE_FROM = 900;
const PREF = "openmente.lessonPanelWidth";

/** How wide the panel is in a window, given the width asked for, and whether the sidebar gives way to it. */
export function panelLayout(windowWidth: number, wanted: number): { width: number; hideSidebar: boolean } {
  const width = Math.round(Math.min(Math.max(wanted, MIN), Math.max(MIN, windowWidth - RAIL - GUTTERS - LESSON_MIN)));
  const hideSidebar = windowWidth >= BESIDE_FROM && windowWidth - SIDEBAR - RAIL - width - GUTTERS < LESSON_FULL;
  return { width, hideSidebar };
}

function remembered(): number {
  try {
    return Number(localStorage.getItem(PREF)) || DEFAULT;
  } catch {
    return DEFAULT;
  }
}

/** The window's width without a scrollbar that takes room: what the strip and the panel are laid out in. */
const pageWidth = () => document.documentElement.clientWidth;

interface Resizing {
  width: number;
  /** The widest the panel can be in this window. */
  max: number;
  resize: (wanted: number, keep?: boolean) => void;
  reset: () => void;
}

/** Whether a panel can be open now without the sidebar stepping aside: a page that opens with one showing asks this first. */
export const panelFitsBesideSidebar = () => pageWidth() >= BESIDE_FROM && !panelLayout(pageWidth(), remembered()).hideSidebar;

/** Sizes the open panel and tells the page around the lesson about it. Returns the resizer's props. */
export function useLessonPanel(open: boolean): Resizing {
  const [wanted, setWanted] = useState(remembered);
  const [windowWidth, setWindowWidth] = useState(pageWidth);
  useEffect(() => {
    const onResize = () => setWindowWidth(pageWidth());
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
    const fitted = panelLayout(pageWidth(), next).width;
    setWanted(fitted);
    if (keep) {
      try {
        localStorage.setItem(PREF, String(fitted));
      } catch {
        // Not remembered: the panel still resizes.
      }
    }
  };
  return { width, max: panelLayout(windowWidth, Infinity).width, resize, reset: () => resize(DEFAULT) };
}

/** The panel's left edge: drag it, or use the arrow keys, to give the panel or the lesson more room. */
export function PanelResizer({ width, max, resize, reset }: Resizing) {
  const [dragging, setDragging] = useState(false);
  // Where the drag began: a click that doesn't move leaves the width as it is.
  const from = useRef(0);
  const fromPointer = (x: number) => pageWidth() - RAIL - x;
  const moved = (x: number) => Math.abs(x - from.current) > 2;
  return (
    <div
      className={`panel-resizer ${dragging ? "dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the panel"
      aria-valuenow={width}
      aria-valuemin={MIN}
      aria-valuemax={max}
      tabIndex={0}
      title="Drag to resize; double-click to reset"
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        from.current = e.clientX;
        setDragging(true);
      }}
      onPointerMove={(e) => dragging && moved(e.clientX) && resize(fromPointer(e.clientX), false)}
      onPointerUp={(e) => dragging && moved(e.clientX) && resize(fromPointer(e.clientX))}
      // The drag is over however it ended (released, cancelled, the window lost it): what it reached is kept.
      onLostPointerCapture={() => {
        if (!dragging) return;
        setDragging(false);
        resize(width);
      }}
      onDoubleClick={reset}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        resize(width + (e.key === "ArrowLeft" ? 24 : -24));
      }}
    />
  );
}
