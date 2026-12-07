import { useId, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { readGraph } from "./graph.ts";
import { angleBetween, frame2d, planeAxes, plainFormula, project3d, reach3d, show, tip, type Vector, type VectorSpec } from "./vectors.ts";

/** Colours for the arrows, in turn: told apart on light and dark, and with red and green not side by side. */
const COLOURS = ["#2f6fde", "#d9480f", "#2b8a3e", "#9c36b5", "#c2255c", "#0c8599", "#e67700", "#5f3dc4"];
const SIZE = 340;
const PAD = 30;

const components = (v: Vector) => `(${v.by.map(show).join(", ")})`;
const tuple = (v: readonly number[]) => `(${v.map(show).join(", ")})`;
/** Lines, planes and what a matrix does are drawn in the accent colour; a field in the text's own. */
const ACCENT = "var(--accent)";

/** Fields already read, by their formulas: a picture is drawn again on every turn of a 3D one. */
const fields = new Map<string, ((p: number[]) => number[]) | null>();

/**
 * A field's formulas as functions of position, worked out by the Graph tool's reader. Only plain arithmetic in
 * x, y, z is given to it (`plainFormula`): the formulas are a model's. Null when one can't be read: the field
 * is then left out, and the key says so.
 */
export function fieldAt(exprs: readonly string[], dim: 2 | 3): ((p: number[]) => number[]) | null {
  const key = `${dim}|${exprs.join("|")}`;
  if (!fields.has(key)) {
    if (fields.size > 50) fields.clear();
    fields.set(key, readField(exprs, dim));
  }
  return fields.get(key)!;
}

function readField(exprs: readonly string[], dim: 2 | 3): ((p: number[]) => number[]) | null {
  if (!exprs.every(plainFormula)) return null;
  try {
    const fs = exprs.map((e) => {
      // Every variable named, so the formula is read as one of x, y (and z) even when it uses fewer.
      const g = readGraph(dim === 2 ? `z = (${e}) + 0*x + 0*y` : `(${e}) + 0*x + 0*y + 0*z = 0`).graph;
      if (dim === 2 && g.kind === "surface") return (p: number[]) => g.f(p[0]!, p[1]!);
      if (dim === 3 && g.kind === "implicit3") return (p: number[]) => g.f(p[0]!, p[1]!, p[2]!);
      throw new Error("not a formula in x, y, z");
    });
    return (p) => fs.map((f) => f(p));
  } catch {
    return null;
  }
}

/** A field's arrows at these places, the longest of them `longest` long: where each starts and ends. */
function fieldArrows(at: (p: number[]) => number[], places: number[][], longest: number): { from: number[]; to: number[] }[] {
  const values = places.map((p) => ({ p, v: at(p) })).filter((x) => x.v.every(Number.isFinite));
  const most = Math.max(0, ...values.map((x) => Math.hypot(...x.v)));
  if (!most) return [];
  return values.filter((x) => Math.hypot(...x.v) > most * 0.02).map((x) => ({ from: x.p, to: x.p.map((c, i) => c + (x.v[i]! / most) * longest) }));
}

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
          {spec.lines.map((l, i) => <li key={`l${i}`}><span className="swatch thin" style={{ background: ACCENT }} aria-hidden="true" /><span>{l.label || "line"}: through {tuple(l.through)} along {tuple(l.dir)}</span></li>)}
          {spec.planes.map((p, i) => <li key={`p${i}`}><span className="swatch patch" style={{ background: ACCENT }} aria-hidden="true" /><span>{p.label || "plane"}: normal {tuple(p.normal)} through {tuple(p.through)}</span></li>)}
          {spec.angles.map((a, i) => <li key={`a${i}`}><span className="swatch arc" aria-hidden="true">∠</span><span>{a.label || "angle"} = {show(angleBetween(spec.vectors[a.a]!.by, spec.vectors[a.b]!.by))}° between {spec.vectors[a.a]!.label} and {spec.vectors[a.b]!.label}</span></li>)}
          {spec.matrix && <li><span className="swatch thin" style={{ background: ACCENT }} aria-hidden="true" /><span>The grid under the matrix with rows {tuple(spec.matrix[0])} and {tuple(spec.matrix[1])}: (1, 0) goes to {tuple([spec.matrix[0][0], spec.matrix[1][0]])}, (0, 1) to {tuple([spec.matrix[0][1], spec.matrix[1][1]])}</span></li>}
          {spec.field && <li><span className="swatch arc" aria-hidden="true">→</span><span>The field ({spec.field.join(", ")}){fieldAt(spec.field, spec.dim) ? ", its arrows scaled to fit" : ": its formulas couldn't be read, so it isn't drawn"}</span></li>}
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
      <marker id={`${id}-small`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
        <path d="M0,1.5 L9,5 L0,8.5 z" fill="currentColor" />
      </marker>
      <marker id={`${id}-accent`} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M0,1 L9,5 L0,9 z" fill={ACCENT} />
      </marker>
      {[...COLOURS, "currentColor"].map((c, i) => (
        <marker key={i} id={`${id}-h${i}`} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,1 L9,5 L0,9 z" fill={c} />
        </marker>
      ))}
    </defs>
  );
}

/**
 * A name set beside its arrow, a little past half way along, on the arrow's left: arrows that end at
 * one point (a, then b from its tip, and a + b) keep their names apart, which names at the tips don't.
 */
function nameAt(x1: number, y1: number, x2: number, y2: number) {
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  const [ux, uy] = [(x2 - x1) / len, (y2 - y1) / len];
  return { x: x1 + ux * len * 0.58 + uy * 13, y: y1 + uy * len * 0.58 - ux * 13 + 4 };
}

function Plane({ spec, id }: { spec: VectorSpec; id: string }) {
  const { min, max, step } = frame2d(spec);
  const scale = (SIZE - 2 * PAD) / (max[0] - min[0]);
  const X = (x: number) => PAD + (x - min[0]) * scale;
  const Y = (y: number) => SIZE - PAD - (y - min[1]) * scale;
  const ticks = (lo: number, hi: number) => Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => Math.round((lo + i * step) * 1e6) / 1e6);
  const field = spec.field ? fieldAt(spec.field, 2) : null;
  const alt = `A diagram in the plane${spec.title ? `, ${spec.title}` : ""}: ${[...spec.vectors.map((v) => `${v.label || "a vector"} ${components(v)}`), ...spec.lines.map((l) => `a line through ${tuple(l.through)}`), ...(spec.matrix ? ["the grid moved by a matrix"] : []), ...(spec.field ? ["a vector field"] : [])].join("; ")}.`;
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
      <clipPath id={`${id}-clip`}>
        <rect x={X(min[0])} y={Y(max[1])} width={X(max[0]) - X(min[0])} height={Y(min[1]) - Y(max[1])} />
      </clipPath>
      <g clipPath={`url(#${id}-clip)`}>
        {/* Where a matrix sends the grid: each grid line becomes a line along one of its columns. */}
        {spec.matrix &&
          (() => {
            const [[a, b], [c, d]] = spec.matrix;
            const far = (max[0] - min[0]) * 4;
            const n = Math.ceil(far / step);
            return Array.from({ length: 2 * n + 1 }, (_, k) => (k - n) * step).flatMap((k) => [
              <line key={`mu${k}`} className="grid-moved" x1={X(k * a - far * b)} y1={Y(k * c - far * d)} x2={X(k * a + far * b)} y2={Y(k * c + far * d)} />,
              <line key={`mv${k}`} className="grid-moved" x1={X(k * b - far * a)} y1={Y(k * d - far * c)} x2={X(k * b + far * a)} y2={Y(k * d + far * c)} />,
            ]);
          })()}
        {spec.lines.map((l, i) => {
          const far = ((max[0] - min[0]) * 4) / Math.hypot(l.dir[0]!, l.dir[1]!);
          return <line key={`l${i}`} x1={X(l.through[0]! - far * l.dir[0]!)} y1={Y(l.through[1]! - far * l.dir[1]!)} x2={X(l.through[0]! + far * l.dir[0]!)} y2={Y(l.through[1]! + far * l.dir[1]!)} stroke={ACCENT} strokeWidth={1.6} />;
        })}
        {field && fieldArrows(field, ticks(min[0], max[0]).flatMap((x) => ticks(min[1], max[1]).map((y) => [x, y])), step * 0.8).map((f, i) => (
          <line key={`f${i}`} className="field" x1={X(f.from[0]!)} y1={Y(f.from[1]!)} x2={X(f.to[0]!)} y2={Y(f.to[1]!)} markerEnd={`url(#${id}-small)`} />
        ))}
      </g>
      {spec.lines.map((l, i) => l.label && <text key={`ln${i}`} className="name" x={X(l.through[0]!) + 8} y={Y(l.through[1]!) - 8} fill={ACCENT}>{l.label}</text>)}
      {spec.matrix && (
        <>
          <line x1={X(0)} y1={Y(0)} x2={X(spec.matrix[0][0])} y2={Y(spec.matrix[1][0])} stroke={ACCENT} strokeWidth={2.4} markerEnd={`url(#${id}-accent)`} />
          <line x1={X(0)} y1={Y(0)} x2={X(spec.matrix[0][1])} y2={Y(spec.matrix[1][1])} stroke={ACCENT} strokeWidth={2.4} markerEnd={`url(#${id}-accent)`} />
        </>
      )}
      {/* An angle: an arc from one vector round to the other, the short way, about their tail. */}
      {spec.angles.map((g, i) => {
        const [va, vb] = [spec.vectors[g.a]!, spec.vectors[g.b]!];
        const ta = Math.atan2(va.by[1]!, va.by[0]!);
        let sweep = Math.atan2(vb.by[1]!, vb.by[0]!) - ta;
        if (sweep > Math.PI) sweep -= 2 * Math.PI;
        if (sweep < -Math.PI) sweep += 2 * Math.PI;
        const [cx, cy] = [X(va.from[0]!), Y(va.from[1]!)];
        const pts = Array.from({ length: 25 }, (_, k) => ta + (sweep * k) / 24).map((t) => `${cx + 26 * Math.cos(t)},${cy - 26 * Math.sin(t)}`);
        const mid = ta + sweep / 2;
        return (
          <g key={`g${i}`}>
            <polyline className="arc" points={pts.join(" ")} />
            <text className="tick angle" x={cx + 42 * Math.cos(mid)} y={cy - 42 * Math.sin(mid) + 3} textAnchor="middle">{g.label || `${show(angleBetween(va.by, vb.by))}°`}</text>
          </g>
        );
      })}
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
  const scale = (SIZE / 2 - PAD) / (reach * 1.05);
  // (The origin a little below the middle: what is drawn is mostly above the floor.)
  const at = (p: readonly number[]) => {
    const q = project3d(p, view.yaw, view.pitch);
    return { x: SIZE / 2 + q.x * scale, y: SIZE * 0.6 - q.y * scale, depth: q.depth };
  };
  const o = at([0, 0, 0]);
  const axes = [
    { name: "x", end: [reach, 0, 0] },
    { name: "y", end: [0, reach, 0] },
    { name: "z", end: [0, 0, reach] },
  ];
  const marks = Array.from({ length: Math.floor(reach / step + 1e-9) }, (_, i) => (i + 1) * step);
  const field = spec.field ? fieldAt(spec.field, 3) : null;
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
        const e = at(a.end.map((v) => v * 1.06));
        const n = at(a.end.map((v) => v * 1.17));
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
      {/* A plane: a square patch of it, about the point of it nearest what it goes through, seen through. */}
      {spec.planes.map((pl, i) => {
        const [u, v] = planeAxes(pl.normal);
        const s = reach * 0.7;
        const corner = (a: number, b: number) => at(pl.through.map((c, k) => c + s * (a * u[k]! + b * v[k]!)));
        const quad = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
        const mid = at(pl.through);
        return (
          <g key={`pl${i}`}>
            <polygon className="plane" points={quad.map((q) => `${q.x},${q.y}`).join(" ")} />
            {pl.label && <text className="name" x={mid.x + 8} y={mid.y - 8} fill={ACCENT}>{pl.label}</text>}
          </g>
        );
      })}
      {spec.lines.map((l, i) => {
        const len = Math.hypot(...l.dir);
        const end = (sign: number) => at(l.through.map((c, k) => c + (sign * reach * 1.3 * l.dir[k]!) / len));
        const [a, b] = [end(-1), end(1)];
        return (
          <g key={`l${i}`}>
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={ACCENT} strokeWidth={1.6} />
            {l.label && <text className="name" x={b.x + 6} y={b.y - 6} fill={ACCENT}>{l.label}</text>}
          </g>
        );
      })}
      {field &&
        fieldArrows(field, [-1, -0.33, 0.33, 1].flatMap((i) => [-1, -0.33, 0.33, 1].flatMap((j) => [0, 0.5, 1].map((k) => [i * reach * 0.8, j * reach * 0.8, k * reach * 0.8]))), reach * 0.28).map((f, i) => {
          const [a, b] = [at(f.from), at(f.to)];
          return <line key={`f${i}`} className="field" x1={a.x} y1={a.y} x2={b.x} y2={b.y} markerEnd={`url(#${id}-small)`} />;
        })}
      {/* An angle in space: the arc from one vector round to the other, in the plane they span. */}
      {spec.angles.map((g, i) => {
        const [va, vb] = [spec.vectors[g.a]!, spec.vectors[g.b]!];
        const unit = (w: number[]) => w.map((c) => c / (Math.hypot(...w) || 1));
        const [ua, ub] = [unit(va.by), unit(vb.by)];
        const omega = (angleBetween(va.by, vb.by) * Math.PI) / 180;
        if (omega < 1e-6 || Math.PI - omega < 1e-6) return null;
        const r = reach * 0.3;
        const on = (t: number) => at(va.from.map((c, k) => c + (r * (Math.sin((1 - t) * omega) * ua[k]! + Math.sin(t * omega) * ub[k]!)) / Math.sin(omega)));
        const mid = on(0.5);
        return (
          <g key={`g${i}`}>
            <polyline className="arc" points={Array.from({ length: 25 }, (_, k) => on(k / 24)).map((q) => `${q.x},${q.y}`).join(" ")} />
            <text className="tick angle" x={mid.x + 10} y={mid.y - 6} textAnchor="middle">{g.label || `${show(angleBetween(va.by, vb.by))}°`}</text>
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
