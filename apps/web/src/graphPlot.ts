import { range3, sampleCurve, sampleGrid, sampleVolume } from "./graph.ts";
import type { GraphBlock } from "./graphBlock.ts";

/** A colour for each function on a graph: told apart in light and in dark, and by someone who can't tell red from green. */
export const COLOURS = ["#f5a524", "#3b82f6", "#10b981", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6", "#a16207", "#6366f1", "#64748b"];

/** What a function is worked out through (the tutor's graphs put a stop-watch on it). */
type Timed = <A extends number[]>(f: (...a: A) => number) => (...a: A) => number;

/**
 * Several functions on one set of axes, as Plotly draws them (the tutor's graphs, X3; the Graph tab, GR5): all
 * curves in the plane, all polar curves, or all surfaces in space, each in its own colour.
 */
export function figure(
  spec: Pick<GraphBlock, "kind" | "range" | "ranged" | "items">,
  timed: Timed,
  { ink, grid }: { ink: string; grid: string },
  { margin }: { margin: Record<string, number> },
): { data: unknown[]; layout: Record<string, unknown> } {
  const axis = (title: string, r?: [number, number]) => ({ title: { text: title }, gridcolor: grid, zerolinecolor: ink, color: ink, ...(r ? { range: r } : {}) });
  const base = { paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)", font: { color: ink }, margin, showlegend: false };
    const data: unknown[] = [];
    let layout: Record<string, unknown>;
    // Where an equation holds is a whole grid worked out: coarser when there are several.
    const mesh = spec.items.filter((i) => i.parsed.graph.kind === "implicit2").length > 2 ? 120 : 200;
    if (spec.kind === "polar") {
      spec.items.forEach(({ parsed: { graph: g } }, i) => {
        if (g.kind !== "polar") return;
        // One turn, or the range the block gave ("from 0 to 4pi": two turns of a spiral).
        const s = sampleCurve(timed(g.f), spec.ranged ? spec.range : { min: 0, max: 2 * Math.PI }, 720);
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
          const s = sampleCurve(timed(g.f), spec.range);
          data.push({ type: "scatter", mode: "lines", x: g.swap ? s.v : s.t, y: g.swap ? s.t : s.v, line: { color: COLOURS[i], width: 2.5 }, connectgaps: false, hoverinfo: "x+y" });
          if (!g.swap) {
            low = Math.min(low, s.low);
            high = Math.max(high, s.high);
            names = [g.x, g.y];
          }
        } else if (g.kind === "implicit2") {
          const s = sampleGrid(timed(g.f), spec.range, spec.range, mesh);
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
          const s = sampleGrid(timed(g.f), r3, r3, fine);
          data.push({ type: "surface", x: s.a, y: s.b, z: s.z, colorscale: colour, showscale: false, opacity: spec.items.length > 1 ? 0.8 : 1, hoverinfo: "x+y+z" });
          names = [g.x, g.y, g.z];
        } else if (g.kind === "implicit3") {
          const s = sampleVolume(timed(g.f), r3);
          data.push({ type: "isosurface", x: s.x, y: s.y, z: s.z, value: s.v, isomin: 0, isomax: 0, surface: { count: 1 }, caps: { x: { show: false }, y: { show: false }, z: { show: false } }, colorscale: colour, showscale: false, opacity: 0.8, hoverinfo: "skip" });
        }
      });
      layout = { ...base, margin: { l: 0, r: 0, t: 0, b: 0 }, scene: { xaxis: axis(names[0]), yaxis: axis(names[1]), zaxis: axis(names[2]) } };
    }
  return { data, layout };
}
