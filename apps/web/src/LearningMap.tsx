import { useEffect, useMemo, useState } from "react";
import * as api from "./api.ts";
import type { LearningMap as MapData } from "./api.ts";

const ROW = 26;
const HEAD = 30;
const GAP = 14;
const W = 1000;
// Columns: sources | concepts | syllabus entries.
const COL = { source: { x: 0, w: 230 }, concept: { x: 330, w: 290 }, entry: { x: 720, w: 280 } };
const SOURCE_KIND: Record<string, string> = { text: "Text", paper: "Paper", video: "Video", site: "Site", person: "Person", tool: "Tool" };

type NodeId = string; // "s:1" | "c:<id>" | "e:12"
interface Placed {
  id: NodeId;
  label: string;
  title: string;
  y: number;
  col: keyof typeof COL;
  mastered?: boolean;
}
interface Header {
  label: string;
  /** Kept whole after the clipped label: "(+12 more)". */
  suffix?: string;
  y: number;
  col: keyof typeof COL;
}

/** Lay the three columns out top to bottom, each grouped under a heading. */
function layout(m: MapData) {
  const nodes: Placed[] = [];
  const headers: Header[] = [];
  const place = <T,>(col: keyof typeof COL, groups: { label: string; suffix?: string; items: T[] }[], toNode: (x: T) => Omit<Placed, "y" | "col">) => {
    let y = 0;
    for (const g of groups) {
      if (!g.items.length) continue;
      headers.push({ label: g.label, ...(g.suffix ? { suffix: g.suffix } : {}), y, col });
      y += HEAD;
      for (const it of g.items) {
        nodes.push({ ...toNode(it), y, col });
        y += ROW;
      }
      y += GAP;
    }
    return y;
  };
  // Goals in the order their concepts come, then any goal that only has sources so far.
  const goals = [...new Map([...m.concepts, ...m.sources].map((x) => [x.goalSlug, x.goalStatement])).entries()];
  const hc = place("concept", goals.map(([slug, statement]) => ({ label: statement, items: m.concepts.filter((c) => c.goalSlug === slug) })), (c) => ({ id: `c:${c.id}`, label: c.title, title: c.title, mastered: c.mastered }));
  const hs = place("source", goals.map(([slug, statement]) => ({ label: statement, items: m.sources.filter((s) => s.goalSlug === slug) })), (s) => ({ id: `s:${s.id}`, label: s.title, title: `${SOURCE_KIND[s.kind] ?? s.kind}: ${s.title}` }));
  const he = place(
    "entry",
    m.subfields.map((sf) => ({ label: sf.name, ...(sf.uncovered ? { suffix: ` (+${sf.uncovered} more)` } : {}), items: m.entries.filter((e) => e.subfieldId === sf.id) })),
    (e) => ({ id: `e:${e.id}`, label: e.text, title: `${e.rungName}: ${e.text}`, mastered: e.mastered }),
  );
  return { nodes, headers, height: Math.max(hc, hs, he, 60) };
}

const clip = (t: string, max: number) => (t.length <= max ? t : `${t.slice(0, max - 1)}…`);

/**
 * The map (N5): your sources, the concepts of your goals, the syllabus entries they cover, and the
 * links you've proven between concepts, as one picture. Point at anything to see what it connects to.
 */
export function LearningMap() {
  const [map, setMap] = useState<MapData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<NodeId | null>(null);
  useEffect(() => void api.getMap().then(setMap).catch((e: Error) => setError(e.message)), []);

  const g = useMemo(() => (map ? layout(map) : null), [map]);
  const edges = useMemo(() => {
    if (!map) return [];
    return [
      ...map.sourceConcept.map(([s, c]) => ({ a: `s:${s}`, b: `c:${c}`, kind: "source" as const })),
      ...map.conceptEntry.map(([c, e, cov]) => ({ a: `c:${c}`, b: `e:${e}`, kind: cov === "full" ? ("full" as const) : ("part" as const) })),
      ...map.links.map(([a, b]) => ({ a: `c:${a}`, b: `c:${b}`, kind: "link" as const })),
    ];
  }, [map]);

  const pos = useMemo(() => new Map((g?.nodes ?? []).map((n) => [n.id, n])), [g]);
  // What the hovered node touches (itself, its neighbours, and their edges).
  const near = useMemo(() => {
    if (!hover) return null;
    const ids = new Set<NodeId>([hover]);
    for (const e of edges) {
      if (e.a === hover) ids.add(e.b);
      if (e.b === hover) ids.add(e.a);
    }
    return ids;
  }, [hover, edges]);

  const empty = map && map.concepts.length === 0 && map.sources.length === 0;
  return (
    <section className="page learning-map">
      <div className="page-head">
        <h1>Map</h1>
        <p className="lede">Your network: the resources you learn from, the concepts in your goals, the syllabus entries they cover, and the links you've proven between concepts.</p>
      </div>
      {error && <p className="alert error" role="alert">{error}</p>}
      {!map && !error && <p className="muted thinking">Drawing</p>}
      {empty && <p className="muted">Nothing to draw yet. Approve a roadmap and its concepts appear here.</p>}

      {map && g && !empty && (
        <>
          <p className="muted map-legend">
            <span className="dot mastered" /> mastered <span className="dot" /> not yet · solid line: covers the whole entry · dashed: part of it · <span className="swatch link" /> a link you've proven · “+n more”:
            syllabus entries none of your goals cover yet · point at anything to trace its connections.
            {map.sources.length === 0 && " Add resources on a goal's page to see them here."}
            {map.links.length === 0 && " Answer a connection question on the Standing page to draw your first link."}
          </p>
          <div className="map-scroll">
            <svg viewBox={`0 0 ${W} ${g.height}`} width="100%" role="group" aria-label="Your learning map: resources, concepts and syllabus entries" onMouseLeave={() => setHover(null)}>
              {edges.map((e, i) => {
                const a = pos.get(e.a);
                const b = pos.get(e.b);
                if (!a || !b) return null;
                const dim = hover !== null && e.a !== hover && e.b !== hover;
                const y1 = a.y + ROW / 2;
                const y2 = b.y + ROW / 2;
                let d: string;
                if (e.kind === "link") {
                  // Between two concepts: an arc bulging into the gap left of the concept column.
                  const x = COL.concept.x - 4;
                  const bulge = Math.min(70, 18 + Math.abs(y2 - y1) / 5);
                  d = `M ${x} ${y1} C ${x - bulge} ${y1}, ${x - bulge} ${y2}, ${x} ${y2}`;
                } else {
                  const x1 = COL[a.col].x + COL[a.col].w;
                  const x2 = COL[b.col].x - 6;
                  const mid = (x1 + x2) / 2;
                  d = `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
                }
                return <path key={i} d={d} className={`edge ${e.kind}${dim ? " dim" : ""}`} />;
              })}
              {g.headers.map((h) => (
                <text key={`${h.col}:${h.y}`} className="group" x={COL[h.col].x} y={h.y + 18}>
                  {clip(h.label, (h.col === "entry" ? 30 : h.col === "concept" ? 36 : 26) - (h.suffix?.length ?? 0))}
                  {h.suffix}
                </text>
              ))}
              {g.nodes.map((n) => (
                <g
                  key={n.id}
                  className={`node ${n.col}${n.mastered ? " mastered" : ""}${near && !near.has(n.id) ? " dim" : ""}`}
                  transform={`translate(${COL[n.col].x}, ${n.y})`}
                  onMouseEnter={() => setHover(n.id)}
                  onFocus={() => setHover(n.id)}
                  onBlur={() => setHover(null)}
                  tabIndex={0}
                  role="img"
                  aria-label={`${n.col === "source" ? "Resource" : n.col === "concept" ? "Concept" : "Syllabus entry"}: ${n.title}${n.col !== "source" ? (n.mastered ? ", mastered" : ", not yet mastered") : ""}`}
                >
                  <title>{n.title}</title>
                  <rect width={COL[n.col].w - 8} height={ROW - 6} rx={6} />
                  {n.col !== "source" && <circle cx={10} cy={(ROW - 6) / 2} r={3.5} />}
                  <text x={n.col === "source" ? 8 : 20} y={(ROW - 6) / 2 + 4}>{clip(n.label, n.col === "source" ? 30 : n.col === "concept" ? 40 : 38)}</text>
                </g>
              ))}
            </svg>
          </div>
        </>
      )}
    </section>
  );
}
