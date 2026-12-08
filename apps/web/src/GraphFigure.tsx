import { useEffect, useMemo, useRef, useState } from "react";
import { range3, sampleCurve, sampleGrid, sampleVolume } from "./graph.ts";
import { readGraphBlock } from "./graphBlock.ts";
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

const css = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/** A colour for each function on a graph: told apart in light and in dark, and by someone who can't tell red from green. */
const COLOURS = ["#f5a524", "#3b82f6", "#10b981", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6", "#a16207", "#6366f1", "#64748b"];

/**
 * A graph written into a text (a tutor's reply, a lesson): up to ten functions on one set of axes, in the plane or
 * in space (a surface can be turned). Drawn on this computer from the block's lines, each read by the Graph tool's
 * reader after `plainEquation` has let it through; no model is called. A block with nothing to draw is shown as written.
 */
export default function GraphFigure({ block }: { block: string }) {
  const spec = useMemo(() => readGraphBlock(block), [block]);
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

  useEffect(() => {
    const el = plot.current;
    if (!spec || !el) return;
    let live = true;
    void loadPlotly()
      .then((P) => {
        if (!live) return;
        const ink = css("--fg", "#1f1a12");
        const grid = css("--line-strong", "#d6cdbf");
        const axis = (title: string, r?: [number, number]) => ({ title: { text: title }, gridcolor: grid, zerolinecolor: ink, color: ink, ...(r ? { range: r } : {}) });
        const base = { paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)", font: { color: ink }, margin: { l: 44, r: 12, t: 12, b: 40 }, showlegend: false };
        const data: unknown[] = [];
        let layout: Record<string, unknown>;
        if (spec.kind === "polar") {
          spec.items.forEach(({ parsed: { graph: g } }, i) => {
            if (g.kind !== "polar") return;
            const s = sampleCurve(g.f, { min: 0, max: 2 * Math.PI }, 720);
            data.push({ type: "scatterpolar", mode: "lines", theta: s.t.map((t) => (t * 180) / Math.PI), r: s.v, line: { color: COLOURS[i], width: 2.5 } });
          });
          layout = { ...base, polar: { bgcolor: "rgba(0,0,0,0)", radialaxis: { color: ink, gridcolor: grid }, angularaxis: { color: ink, gridcolor: grid } } };
        } else if (spec.kind === "plane") {
          let low = Infinity;
          let high = -Infinity;
          let names: [string, string] = ["x", "y"];
          let square = false;
          spec.items.forEach(({ parsed: { graph: g } }, i) => {
            if (g.kind === "curve") {
              const s = sampleCurve(g.f, spec.range);
              data.push({ type: "scatter", mode: "lines", x: g.swap ? s.v : s.t, y: g.swap ? s.t : s.v, line: { color: COLOURS[i], width: 2.5 }, connectgaps: false, hoverinfo: "x+y" });
              if (!g.swap) {
                low = Math.min(low, s.low);
                high = Math.max(high, s.high);
                names = [g.x, g.y];
              }
            } else if (g.kind === "implicit2") {
              const s = sampleGrid(g.f, spec.range, spec.range, 200);
              data.push({ type: "contour", x: s.a, y: s.b, z: s.z, contours: { start: 0, end: 0, size: 1, coloring: "lines" }, line: { width: 2.5 }, colorscale: [[0, COLOURS[i]], [1, COLOURS[i]]], showscale: false, hoverinfo: "skip" });
              square = true;
              low = Math.min(low, spec.range.min);
              high = Math.max(high, spec.range.max);
            }
          });
          const y = Number.isFinite(low) && Number.isFinite(high) ? ([low, high] as [number, number]) : undefined;
          layout = { ...base, xaxis: axis(names[0], [spec.range.min, spec.range.max]), yaxis: { ...axis(names[1], y), ...(square ? { scaleanchor: "x" } : {}) } };
        } else {
          const r3 = range3(spec.range);
          // Many surfaces at once: each a little coarser, so the picture still turns smoothly.
          const fine = spec.items.length > 4 ? 36 : 54;
          let names: [string, string, string] = ["x", "y", "z"];
          spec.items.forEach(({ parsed: { graph: g } }, i) => {
            const colour = [[0, COLOURS[i]], [1, COLOURS[i]]];
            if (g.kind === "surface") {
              const s = sampleGrid(g.f, r3, r3, fine);
              data.push({ type: "surface", x: s.a, y: s.b, z: s.z, colorscale: colour, showscale: false, opacity: spec.items.length > 1 ? 0.8 : 1, hoverinfo: "x+y+z" });
              names = [g.x, g.y, g.z];
            } else if (g.kind === "implicit3") {
              const s = sampleVolume(g.f, r3);
              data.push({ type: "isosurface", x: s.x, y: s.y, z: s.z, value: s.v, isomin: 0, isomax: 0, surface: { count: 1 }, caps: { x: { show: false }, y: { show: false }, z: { show: false } }, colorscale: colour, showscale: false, opacity: 0.8, hoverinfo: "skip" });
            }
          });
          layout = { ...base, margin: { l: 0, r: 0, t: 0, b: 0 }, scene: { xaxis: axis(names[0]), yaxis: axis(names[1]), zaxis: axis(names[2]) } };
        }
        return P.react(el, data, layout, { displayModeBar: false, responsive: true });
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [spec, dark]);

  // The plot's listeners (and, in space, its WebGL context) are let go when the text it is in goes.
  useEffect(() => {
    const el = plot.current;
    return () => {
      if (el && plotly) void plotly.then((P) => P.purge(el)).catch(() => {});
    };
  }, []);

  if (!spec || failed) return <pre><code>{block}</code></pre>;
  return (
    <figure className="graph-figure" data-kind={spec.kind}>
      <div ref={plot} className="graph-figure-plot" role="img" aria-label={`Graph of ${spec.items.map((i) => i.text).join("; ")}`} />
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
      </figcaption>
    </figure>
  );
}
