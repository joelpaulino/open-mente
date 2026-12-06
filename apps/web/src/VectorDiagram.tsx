import { useId, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { frame2d, project3d, reach3d, show, tip, type Vector, type VectorSpec } from "./vectors.ts";

/** Colours for the arrows, in turn: told apart on light and dark, and with red and green not side by side. */
const COLOURS = ["#2f6fde", "#d9480f", "#2b8a3e", "#9c36b5", "#c2255c", "#0c8599", "#e67700", "#5f3dc4"];
const SIZE = 340;
const PAD = 30;

const components = (v: Vector) => `(${v.by.map(show).join(", ")})`;

/**
 * Vectors drawn from what a tutor wrote (X2): in the plane on a grid with both axes to one scale,
 * or in space, where dragging turns the picture so depth can be seen. Each arrow has its colour,
 * its name at its tip, and a line in the key with its components.
 */
export function VectorDiagram({ spec }: { spec: VectorSpec }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  return (
    <figure className="vector-diagram">
      {spec.dim === 2 ? <Plane spec={spec} id={id} /> : <Space spec={spec} id={id} />}
      <figcaption>
        {spec.title && <strong>{spec.title}</strong>}
        <ul className="vector-key">
          {spec.vectors.map((v, i) => (
            <li key={i}>
              <span className="swatch" style={{ background: COLOURS[i % COLOURS.length] }} aria-hidden="true" />
              <span>
                {v.label || (v.point ? "point" : "vector")} {v.point ? "at" : "="} {components(v)}
                {!v.point && v.from.some((x) => x !== 0) ? `, from (${v.from.map(show).join(", ")})` : ""}
              </span>
            </li>
          ))}
        </ul>
        {spec.dim === 3 && <span className="hint">Drag the picture to turn it.</span>}
      </figcaption>
    </figure>
  );
}

/** An arrowhead for each colour: drawn in the direction of its line, whatever that is on the page. */
function Heads({ id }: { id: string }) {
  return (
    <defs>
      {[...COLOURS, "currentColor"].map((c, i) => (
        <marker key={i} id={`${id}-h${i}`} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,1 L9,5 L0,9 z" fill={c} />
        </marker>
      ))}
    </defs>
  );
}

/** A name set a little past the arrow's tip, on the side away from its tail. */
function nameAt(x1: number, y1: number, x2: number, y2: number) {
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  return { x: x2 + ((x2 - x1) / len) * 11, y: y2 + ((y2 - y1) / len) * 11 + 4 };
}

function Plane({ spec, id }: { spec: VectorSpec; id: string }) {
  const { min, max, step } = frame2d(spec);
  const scale = (SIZE - 2 * PAD) / (max[0] - min[0]);
  const X = (x: number) => PAD + (x - min[0]) * scale;
  const Y = (y: number) => SIZE - PAD - (y - min[1]) * scale;
  const ticks = (lo: number, hi: number) => Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => Math.round((lo + i * step) * 1e6) / 1e6);
  const alt = `A diagram in the plane${spec.title ? `, ${spec.title}` : ""}: ${spec.vectors.map((v) => `${v.label || "a vector"} ${components(v)}`).join("; ")}.`;
  return (
    <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={alt}>
      <Heads id={id} />
      {ticks(min[0], max[0]).map((x) => <line key={`x${x}`} className="grid" x1={X(x)} x2={X(x)} y1={Y(min[1])} y2={Y(max[1])} />)}
      {ticks(min[1], max[1]).map((y) => <line key={`y${y}`} className="grid" y1={Y(y)} y2={Y(y)} x1={X(min[0])} x2={X(max[0])} />)}
      <line className="axis" x1={X(min[0])} x2={X(max[0]) + 8} y1={Y(0)} y2={Y(0)} markerEnd={`url(#${id}-h${COLOURS.length})`} />
      <line className="axis" y1={Y(min[1])} y2={Y(max[1]) - 8} x1={X(0)} x2={X(0)} markerEnd={`url(#${id}-h${COLOURS.length})`} />
      <text className="axis-name" x={X(max[0]) + 14} y={Y(0) + 4}>x</text>
      <text className="axis-name" x={X(0) - 3} y={Y(max[1]) - 14}>y</text>
      {ticks(min[0], max[0]).filter((x) => x !== 0).map((x) => <text key={`tx${x}`} className="tick" x={X(x)} y={Y(0) + 13} textAnchor="middle">{show(x)}</text>)}
      {ticks(min[1], max[1]).filter((y) => y !== 0).map((y) => <text key={`ty${y}`} className="tick" x={X(0) - 5} y={Y(y) + 3} textAnchor="end">{show(y)}</text>)}
      {spec.vectors.map((v, i) => {
        const c = COLOURS[i % COLOURS.length]!;
        const [tx, ty] = tip(v) as [number, number];
        if (v.point) {
          return (
            <g key={i}>
              <circle cx={X(tx)} cy={Y(ty)} r={4} fill={c} />
              <text className="name" x={X(tx) + 8} y={Y(ty) - 6} fill={c}>{v.label}</text>
            </g>
          );
        }
        const [x1, y1, x2, y2] = [X(v.from[0]!), Y(v.from[1]!), X(tx), Y(ty)];
        const at = nameAt(x1, y1, x2, y2);
        return (
          <g key={i}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={c} strokeWidth={2.4} strokeDasharray={v.dashed ? "6 5" : undefined} markerEnd={`url(#${id}-h${i % COLOURS.length})`} />
            <text className="name" x={at.x} y={at.y} fill={c} textAnchor="middle">{v.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Space({ spec, id }: { spec: VectorSpec; id: string }) {
  // Turned a little to the left and tipped toward the viewer: all three axes show.
  const [view, setView] = useState({ yaw: -0.55, pitch: 0.42 });
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  const { reach, step } = reach3d(spec);
  const scale = (SIZE / 2 - PAD) / (reach * 1.25);
  const at = (p: readonly number[]) => {
    const q = project3d(p, view.yaw, view.pitch);
    return { x: SIZE / 2 + q.x * scale, y: SIZE / 2 - q.y * scale, depth: q.depth };
  };
  const o = at([0, 0, 0]);
  const axes = [
    { name: "x", end: [reach, 0, 0] },
    { name: "y", end: [0, reach, 0] },
    { name: "z", end: [0, 0, reach] },
  ];
  const marks = Array.from({ length: Math.round(reach / step) }, (_, i) => (i + 1) * step);
  const onDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    drag.current = { x: e.clientX, y: e.clientY, ...view };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    // Never over the top or under the floor: z stays up.
    setView({ yaw: d.yaw + (e.clientX - d.x) * 0.01, pitch: Math.max(-0.2, Math.min(1.45, d.pitch + (e.clientY - d.y) * 0.01)) });
  };
  const alt = `A diagram in space${spec.title ? `, ${spec.title}` : ""}: ${spec.vectors.map((v) => `${v.label || "a vector"} ${components(v)}`).join("; ")}. It can be turned by dragging.`;
  return (
    <svg
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      role="img"
      aria-label={alt}
      className="turnable"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={() => setView({ yaw: -0.55, pitch: 0.42 })}
    >
      <Heads id={id} />
      {/* The floor (z = 0), as a grid: where an arrow's shadow falls says how far along x and y it goes. */}
      {[-1, 1].flatMap((s) => marks.map((m) => s * m)).concat(0).map((m) => {
        const [a, b, c, d] = [at([m, -reach, 0]), at([m, reach, 0]), at([-reach, m, 0]), at([reach, m, 0])];
        return (
          <g key={`f${m}`}>
            <line className="grid" x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
            <line className="grid" x1={c.x} y1={c.y} x2={d.x} y2={d.y} />
          </g>
        );
      })}
      {axes.map((a) => {
        const e = at(a.end.map((v) => v * 1.12));
        const n = at(a.end.map((v) => v * 1.24));
        return (
          <g key={a.name}>
            <line className="axis" x1={o.x} y1={o.y} x2={e.x} y2={e.y} markerEnd={`url(#${id}-h${COLOURS.length})`} />
            <text className="axis-name" x={n.x} y={n.y + 4} textAnchor="middle">{a.name}</text>
            {marks.map((m) => {
              const t = at(a.end.map((v) => (v ? m : 0)));
              return <text key={m} className="tick" x={t.x + 6} y={t.y + 11} textAnchor="middle">{show(m)}</text>;
            })}
          </g>
        );
      })}
      {/* Furthest first, so a nearer arrow is drawn over a farther one. */}
      {spec.vectors
        .map((v, i) => ({ v, i, depth: at(tip(v)).depth + at(v.from).depth }))
        .sort((a, b) => a.depth - b.depth)
        .map(({ v, i }) => {
          const c = COLOURS[i % COLOURS.length]!;
          const end = tip(v);
          const [a, b] = [at(v.from), at(end)];
          // The arrow's shadow on the floor and the drop from its tip to it: its place in depth.
          const [sa, sb] = [at([v.from[0]!, v.from[1]!, 0]), at([end[0]!, end[1]!, 0])];
          const offFloor = end[2] !== 0 || v.from[2] !== 0;
          const name = nameAt(a.x, a.y, b.x, b.y);
          return (
            <g key={i}>
              {offFloor && (
                <>
                  {!v.point && <line x1={sa.x} y1={sa.y} x2={sb.x} y2={sb.y} stroke={c} strokeWidth={1} opacity={0.35} />}
                  <line x1={b.x} y1={b.y} x2={sb.x} y2={sb.y} stroke={c} strokeWidth={1} strokeDasharray="2 3" opacity={0.6} />
                </>
              )}
              {v.point ? (
                <>
                  <circle cx={b.x} cy={b.y} r={4} fill={c} />
                  <text className="name" x={b.x + 8} y={b.y - 6} fill={c}>{v.label}</text>
                </>
              ) : (
                <>
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={c} strokeWidth={2.4} strokeDasharray={v.dashed ? "6 5" : undefined} markerEnd={`url(#${id}-h${i % COLOURS.length})`} />
                  <text className="name" x={name.x} y={name.y} fill={c} textAnchor="middle">{v.label}</text>
                </>
              )}
            </g>
          );
        })}
    </svg>
  );
}
