import { useEffect, useRef, useState } from "react";
import { FormulaEditor } from "./FormulaEditor.tsx";
import { range3, readGraphs, sampleCurve, sampleGrid, sampleVolume, withEquation, type Parsed, type Range } from "./graph.ts";
import { COLOURS, figure } from "./graphPlot.ts";
import { InlineText, MathText } from "./MathText.tsx";

/** A few to start from. */
const EXAMPLES = ["y = x^2 - 3x + 1", "y = x^2\ny = 2x - 1", "y = sin(x) / x", "lim x->2 (x^2 - 4)/(x - 2)", "x^2 + y^2 = 9", "r = 1 + cos(theta)", "z = sin(x) * cos(y)", "x^2 + y^2 + z^2 = 4", "a = 2\ny = a * exp(-x^2)"];

type PlotlyLib = {
  react: (el: HTMLElement, data: unknown[], layout: Record<string, unknown>, config: Record<string, unknown>) => Promise<unknown>;
  purge: (el: HTMLElement) => void;
};
let plotly: Promise<PlotlyLib> | null = null;
/** The plotting library is large: loaded the first time a graph is drawn. */
const loadPlotly = () =>
  (plotly ??= import("plotly.js-dist-min").then(
    (m) => (m as unknown as { default: PlotlyLib }).default,
    (err: unknown) => {
      // Not kept when it fails to load: the next draw tries again.
      plotly = null;
      throw err;
    },
  ));

const css = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/**
 * Graphs of equations of one to three variables (GR1, D86): a curve, a polar curve, the curve where an
 * equation in x and y holds, a surface z = f(x, y), or the surface where an equation in x, y and z
 * holds. Drawn on this computer from what is typed; no model is called and nothing is sent. Up to ten functions,
 * one a line, share one graph, each in its own colour (GR5).
 */
export function GraphPanel({ start = "", startSeq = 0 }: { /** A formula to start from (one selected in the lesson). */ start?: string; /** Changes each time one is chosen, even the same one again. */ startSeq?: number }) {
  const [text, setText] = useState(start || EXAMPLES[0]!);
  const [range, setRange] = useState<Range>({ min: -10, max: 10 });
  const [parsed, setParsed] = useState<Parsed | null>(null);
  /** Several functions on one graph (GR5): each with the line it was read from. Null for one. */
  const [several, setSeveral] = useState<{ text: string; parsed: Parsed }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  /** The formula editor is open (and whether it could be loaded at all). */
  const [writing, setWriting] = useState(false);
  const [noEditor, setNoEditor] = useState(false);
  const plot = useRef<HTMLDivElement | null>(null);
  // Light or dark: when the computer changes over, the graph is drawn again in the new colours.
  const [dark, setDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    const changed = () => setDark(scheme.matches);
    scheme.addEventListener("change", changed);
    return () => scheme.removeEventListener("change", changed);
  }, []);
  /** The kind last drawn: a different kind starts from a clean plot, not the last one's camera and axis ranges. */
  const drawn = useRef<string | null>(null);

  // A formula chosen in the lesson replaces what is here.
  useEffect(() => {
    if (start) setText(start);
  }, [start, startSeq]);

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      try {
        const all = readGraphs(text);
        const p = all[0]!;
        const lines = all.length > 1 ? text.split("\n").map((l) => l.trim()).filter(Boolean) : [];
        // (Each function's own line, for the colour key: the lines that aren't values, in order.)
        const own = all.length > 1 ? lines.filter((l) => !/^([A-Za-z]\w*)\s*=/.test(l) || /^(?:[xyzrt]|theta)\s*=/i.test(l) || /[xyzrt]|theta/i.test(l.split("=").slice(1).join("="))) : [];
        const many = all.length > 1 ? all.map((q, i) => ({ text: own[i] ?? "", parsed: q })) : null;
        setParsed(p);
        setSeveral(many);
        setError(null);
        void (many ? drawMany(many) : draw(p))
          .catch((e: Error) => live && setError(e.message))
          .finally(() => setDrawing(false));
      } catch (e) {
        setParsed(null);
        setSeveral(null);
        setError((e as Error).message);
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [text, range.min, range.max, dark]);

  // The plot's WebGL context and listeners are let go when the panel closes (the element, read now: React clears the ref first).
  useEffect(() => {
    const el = plot.current;
    return () => {
      if (el && plotly) void plotly.then((P) => P.purge(el)).catch(() => {});
    };
  }, []);

  /** Several functions on one graph (GR5), drawn as the tutor's graphs are, over the range set here. */
  async function drawMany(items: { text: string; parsed: Parsed }[]) {
    const el = plot.current;
    if (!el) return;
    setDrawing(true);
    const P = await loadPlotly();
    const g = items[0]!.parsed.graph;
    const kind = g.kind === "polar" ? "polar" : g.kind === "surface" || g.kind === "implicit3" ? "space" : "plane";
    const { data, layout } = figure({ kind, range, ranged: false, items }, (f) => f, { ink: css("--fg", "#1f1a12"), grid: css("--line-strong", "#d6cdbf") }, { margin: { l: 48, r: 16, t: 16, b: 44 } });
    const key = `several:${kind}`;
    if (drawn.current !== key) P.purge(el);
    drawn.current = key;
    await P.react(el, data, layout, { displaylogo: false, responsive: true, modeBarButtonsToRemove: ["sendDataToCloud", "lasso2d", "select2d"] });
  }

  async function draw(p: Parsed) {
    const el = plot.current;
    if (!el) return;
    setDrawing(true);
    const P = await loadPlotly();
    // The theme's own colours, light or dark: the text colour for numbers, names and axes, the stronger line for the grid.
    const ink = css("--fg", "#1f1a12");
    const line = css("--accent", "#f5a524");
    const grid = css("--line-strong", "#d6cdbf");
    const axis = (title: string, r?: [number, number]) => ({ title: { text: title }, gridcolor: grid, zerolinecolor: ink, color: ink, ...(r ? { range: r } : {}) });
    const base = { paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)", font: { color: ink }, margin: { l: 48, r: 16, t: 16, b: 44 }, showlegend: false };
    const g = p.graph;
    const r3 = range3(range);
    let data: unknown[];
    let layout: Record<string, unknown>;
    if (g.kind === "curve" && g.limit) {
      // A limit: the curve around the point approached (or far out, for an infinity), a dashed line at the point,
      // and an open circle at each value the curve approaches there.
      const lim = g.limit;
      const width = range.max - range.min;
      const window = !Number.isFinite(lim.at)
        ? lim.at > 0
          ? { min: 0, max: Math.max(50, width * 5) }
          : { min: -Math.max(50, width * 5), max: 0 }
        : lim.at > range.min && lim.at < range.max
          ? range
          : { min: lim.at - width / 2, max: lim.at + width / 2 };
      const s = sampleCurve(g.f, window);
      const ends = [...new Set([lim.side === "+" ? null : lim.left, lim.side === "-" ? null : lim.right])].filter((v): v is number => typeof v === "number" && Number.isFinite(v));
      // Open where the function has no such value at the point (a hole, a jump); filled where it does.
      const here = Number.isFinite(lim.at) ? g.f(lim.at) : NaN;
      const reached = (y: number) => Number.isFinite(here) && Math.abs(here - y) <= 1e-6 * (1 + Math.abs(y));
      const dashed = { color: ink, width: 1.2, dash: "dash" };
      data = [{ type: "scatter", mode: "lines", x: s.t, y: s.v, line: { color: line, width: 2.5 }, connectgaps: false }];
      if (Number.isFinite(lim.at)) data.push({ type: "scatter", mode: "markers", x: ends.map(() => lim.at), y: ends, marker: { symbol: ends.map((y) => (reached(y) ? "circle" : "circle-open")), size: 11, color: ink, line: { width: 2 } }, hoverinfo: "x+y" });
      const shapes = Number.isFinite(lim.at)
        ? [{ type: "line", xref: "x", yref: "paper", x0: lim.at, x1: lim.at, y0: 0, y1: 1, line: dashed }]
        : ends.map((y) => ({ type: "line", xref: "paper", yref: "y", x0: 0, x1: 1, y0: y, y1: y, line: dashed }));
      const low = Math.min(s.low, ...ends.map((y) => y - 1));
      const high = Math.max(s.high, ...ends.map((y) => y + 1));
      layout = { ...base, xaxis: axis(g.x, [window.min, window.max]), yaxis: axis(g.y, [low, high]), shapes };
    } else if (g.kind === "curve") {
      const s = sampleCurve(g.f, range);
      data = [{ type: "scatter", mode: "lines", x: g.swap ? s.v : s.t, y: g.swap ? s.t : s.v, line: { color: line, width: 2.5 }, connectgaps: false }];
      layout = { ...base, xaxis: axis(g.swap ? g.y : g.x, g.swap ? [s.low, s.high] : undefined), yaxis: axis(g.swap ? g.x : g.y, g.swap ? undefined : [s.low, s.high]) };
    } else if (g.kind === "polar") {
      const s = sampleCurve(g.f, { min: 0, max: 2 * Math.PI }, 720);
      data = [{ type: "scatterpolar", mode: "lines", theta: s.t.map((t) => (t * 180) / Math.PI), r: s.v, line: { color: line, width: 2.5 } }];
      layout = { ...base, polar: { bgcolor: "rgba(0,0,0,0)", radialaxis: { color: ink, gridcolor: grid }, angularaxis: { color: ink, gridcolor: grid } } };
    } else if (g.kind === "implicit2") {
      const s = sampleGrid(g.f, range, range, 240);
      data = [{ type: "contour", x: s.a, y: s.b, z: s.z, contours: { start: 0, end: 0, size: 1, coloring: "lines" }, line: { width: 2.5 }, colorscale: [[0, line], [1, line]], showscale: false, hoverinfo: "skip" }];
      layout = { ...base, xaxis: axis(g.x), yaxis: { ...axis(g.y), scaleanchor: "x" } };
    } else if (g.kind === "surface") {
      const s = sampleGrid(g.f, r3, r3, 60);
      data = [{ type: "surface", x: s.a, y: s.b, z: s.z, colorscale: "Viridis", showscale: false }];
      layout = { ...base, margin: { l: 0, r: 0, t: 0, b: 0 }, scene: { xaxis: axis(g.x), yaxis: axis(g.y), zaxis: axis(g.z) } };
    } else {
      // Where F(x, y, z) = 0: F's values over a box around where it crosses zero, and the surface there.
      const s = sampleVolume(g.f, r3);
      data = [{ type: "isosurface", x: s.x, y: s.y, z: s.z, value: s.v, isomin: 0, isomax: 0, surface: { count: 1 }, caps: { x: { show: false }, y: { show: false }, z: { show: false } }, colorscale: [[0, line], [1, line]], showscale: false }];
      layout = { ...base, margin: { l: 0, r: 0, t: 0, b: 0 }, scene: { xaxis: axis(g.x, [s.box[0].min, s.box[0].max]), yaxis: axis(g.y, [s.box[1].min, s.box[1].max]), zaxis: axis(g.z, [s.box[2].min, s.box[2].max]), aspectmode: "cube" } };
    }
    if (drawn.current !== g.kind) P.purge(el);
    drawn.current = g.kind;
    await P.react(el, data, layout, { displaylogo: false, responsive: true, modeBarButtonsToRemove: ["sendDataToCloud", "lasso2d", "select2d"] });
  }

  return (
    <div className="graph-panel">
      <label className="field">
        <span>An equation or expression in up to three variables (several, one a line, share one graph)</span>
        <textarea rows={3} value={text} spellCheck={false} onChange={(e) => setText(e.target.value)} aria-label="What to graph" />
      </label>
      {/* The same formula editor as an answer box has: what is written there becomes the equation (the last line; values given before it stay). */}
      {!noEditor && (
        <div className="worked-tools">
          <button type="button" className="btn secondary small" aria-expanded={writing} onClick={() => setWriting(!writing)}>∑ Formula</button>
          <span className="hint">Write the equation as you would on paper.</span>
        </div>
      )}
      {writing && !noEditor && (
        <FormulaEditor
          onInsert={(tex) => {
            setWriting(false);
            if (tex) setText((t) => withEquation(t, `$${tex}$`));
          }}
          onCancel={() => setWriting(false)}
          onFailed={() => setNoEditor(true)}
        />
      )}
      <div className="graph-examples">
        {EXAMPLES.map((ex) => (
          <button key={ex} type="button" className="link" onClick={() => setText(ex)}>{ex.replace("\n", "; ")}</button>
        ))}
      </div>
      <div className="graph-range">
        <span className="hint">From</span>
        <input type="number" value={range.min} step={1} aria-label="From" onChange={(e) => Number.isFinite(e.target.valueAsNumber) && e.target.valueAsNumber < range.max && setRange((r) => ({ ...r, min: e.target.valueAsNumber }))} />
        <span className="hint">to</span>
        <input type="number" value={range.max} step={1} aria-label="To" onChange={(e) => Number.isFinite(e.target.valueAsNumber) && e.target.valueAsNumber > range.min && setRange((r) => ({ ...r, max: e.target.valueAsNumber }))} />
      </div>
      {/* The equation as it reads, typeset, then what is drawn of it in words. */}
      {!error && !several && parsed?.tex && <div className="graph-equation" aria-label="The equation, as it reads"><MathText text={`$$${parsed.tex}$$`} /></div>}
      {/* Several: each in its colour, as it reads. */}
      {!error && several && (
        <ul className="graph-key" role="list" aria-label="The functions, as they read">
          {several.map((s, k) => (
            <li key={k}>
              <span className="swatch" style={{ background: COLOURS[k] }} aria-hidden="true" />
              <InlineText text={s.parsed.tex ? `$${s.parsed.tex}$` : s.text} />
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <p className="error-text" role="alert">{error}</p>
      ) : several ? (
        <p className="hint" role="status">{several.length} functions on one graph.{drawing ? " Drawing…" : ""}</p>
      ) : (
        parsed && <p className="hint" role="status"><InlineText text={parsed.says} />{drawing ? " Drawing…" : ""}</p>
      )}
      {!error && !several && parsed?.basis && <p className="hint graph-basis">{parsed.basis}</p>}
      {/* Kept (not removed) while there's an error, so it can be drawn again; hidden, so an old graph isn't shown beside it. */}
      <div ref={plot} className="graph-plot" hidden={!!error} />
      <p className="hint">Drawn on this computer: write powers with ^ (x^2), give other letters a value on a line of their own (a = 2), and put several functions on one graph one a line (up to 10). A limit is written lim x-&gt;2, then the expression. Drag a 3D graph to turn it.</p>
    </div>
  );
}
