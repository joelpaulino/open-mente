import { Fragment, useEffect, useRef, useState } from "react";
import { COLOURS, figure } from "./graphPlot.ts";
import { readGraphBlock, type GraphBlock } from "./graphBlock.ts";
import { InlineText } from "./MathText.tsx";

type PlotlyLib = {
  react: (el: HTMLElement, data: unknown[], layout: Record<string, unknown>, config: Record<string, unknown>) => Promise<unknown>;
  purge: (el: HTMLElement) => void;
};
let plotly: Promise<PlotlyLib> | null = null;
/** The plotting library is large: loaded the first time a graph is drawn (the Graph tool loads the same one). */
const loadPlotly = () =>
  (plotly ??= import("plotly.js-dist-min").then(
    (m) => (m as unknown as { default: PlotlyLib }).default,
    (err: unknown) => {
      plotly = null;
      throw err;
    },
  ));

/** How long one figure's functions may take to work out, all told: past it the block is shown as written instead. */
const BUDGET_MS = 400;
/** Pictures in space each hold a graphics context, and a browser keeps only so many: the most drawn at once. */
const SPACE_MAX = 8;
let inSpace = 0;
/** The figures' work waiting its turn: reading a block, drawing a figure. */
let queue: Promise<void> = Promise.resolve();
/**
 * One piece of a figure's work at a time, each in a task of its own: several figures coming into view together (or
 * all at once when the plotting library arrives) don't hold the page for the sum of them.
 */
function inTurn(work: () => void | Promise<void>): void {
  queue = queue.then(() => new Promise<void>((go) => setTimeout(go, 0))).then(work).catch(() => {});
}

/**
 * A stop-watch over a figure's functions: a block's lines are a model's (or pasted) text, and plain arithmetic can
 * still be slow (a tower of powers at every point of a grid). Once the time is up every further value is NaN at once.
 */
function budget(ms: number) {
  const end = performance.now() + ms;
  let n = 0;
  const state = { over: false };
  const timed = <A extends number[]>(f: (...a: A) => number) => (...a: A): number => {
    if (state.over) return NaN;
    if ((++n & 127) === 0 && performance.now() > end) {
      state.over = true;
      return NaN;
    }
    return f(...a);
  };
  return { state, timed };
}

const css = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;


/**
 * A graph written into a text (a tutor's reply, a lesson): up to ten functions on one set of axes, in the plane or
 * in space (a surface can be turned). Drawn on this computer from the block's lines, each read by the Graph tool's
 * reader after `plainEquation` has let it through; no model is called. A block with nothing to draw is shown as written.
 */
export default function GraphFigure({ block }: { block: string }) {
  const plot = useRef<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState(false);
  // Light or dark: drawn again in the theme's colours when the computer changes over.
  const [dark, setDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    const changed = () => setDark(scheme.matches);
    scheme.addEventListener("change", changed);
    return () => scheme.removeEventListener("change", changed);
  }, []);

  // Drawn when it comes into view, not when the text it is in is opened: a text can hold many.
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = plot.current;
    if (seen || !el) return;
    const watch = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "200px" });
    watch.observe(el);
    return () => watch.disconnect();
  }, [seen]);
  // Read when it is first in view too, in turn: reading works the lines out a little, and a text can hold many blocks.
  const [spec, setSpec] = useState<GraphBlock | null | undefined>(undefined);
  useEffect(() => {
    if (!seen) return;
    let live = true;
    inTurn(() => {
      if (live) setSpec(readGraphBlock(block));
    });
    return () => {
      live = false;
    };
  }, [block, seen]);
  // A picture in space counts against the few a browser keeps, from when it is first drawn until it goes.
  const counted = useRef(false);
  useEffect(
    () => () => {
      if (counted.current) inSpace--;
      counted.current = false;
    },
    [],
  );

  useEffect(() => {
    const el = plot.current;
    if (!spec || !el || !seen) return;
    if (spec.kind === "space" && !counted.current) {
      if (inSpace >= SPACE_MAX) return setFailed(true);
      // (Given back if the drawing fails, and when the figure goes.)
      counted.current = true;
      inSpace++;
    }
    let live = true;
    const fail = () => {
      if (counted.current) inSpace--;
      counted.current = false;
      setFailed(true);
    };
    // The library first; then the drawing, in its turn.
    void loadPlotly()
      .then(
        (P) =>
          new Promise<void>((done) =>
            inTurn(async () => {
              try {
                if (live) await draw(P);
              } finally {
                done();
              }
            }),
          ),
      )
      .catch(() => live && fail());
    const draw = async (P: PlotlyLib) => {
        const { state, timed } = budget(BUDGET_MS);
        const { data, layout } = figure(spec, timed, { ink: css("--fg", "#1f1a12"), grid: css("--line-strong", "#d6cdbf") }, { margin: { l: 44, r: 12, t: 12, b: 40 } });
        if (state.over) return void fail();
        try {
          await P.react(el, data, layout, { displayModeBar: false, responsive: true });
        } catch {
          if (live) fail();
        }
    };
    return () => {
      live = false;
    };
  }, [spec, dark, seen]);

  // The plot's listeners (and, in space, its WebGL context) are let go when the text it is in goes.
  useEffect(() => {
    const el = plot.current;
    return () => {
      if (el && plotly) void plotly.then((P) => P.purge(el)).catch(() => {});
    };
  }, []);

  if (spec === null || failed) return <pre><code>{block}</code></pre>;
  return (
    <figure className="graph-figure" data-kind={spec?.kind ?? "plane"}>
      <div ref={plot} className="graph-figure-plot" role="img" aria-label={spec ? `Graph of ${spec.items.map((i) => i.text).join("; ")}` : "Graph"} />
      {spec && (
      <figcaption>
        {spec.title && <strong>{spec.title}</strong>}
        <ul role="list">
          {spec.items.map((i, k) => (
            <li key={k}>
              <span className="swatch" style={{ background: COLOURS[k] }} aria-hidden="true" />
              <InlineText text={i.parsed.tex ? `$${i.parsed.tex}$` : i.text} />
            </li>
          ))}
        </ul>
        {spec.kind === "space" && <span className="hint">Drag the picture to turn it.</span>}
        {spec.left.length > 0 && (
          <span className="hint">
            Not drawn:{" "}
            {spec.left.map((l, k) => (
              <Fragment key={k}>
                {k > 0 && ", "}
                <code>{l}</code>
              </Fragment>
            ))}
          </span>
        )}
      </figcaption>
      )}
    </figure>
  );
}
