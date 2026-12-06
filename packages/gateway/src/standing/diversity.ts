import type { Store } from "../state/store.ts";
import { SHOWN_CONCEPTS, SHOWN_LEARNER } from "../state/store.ts";
import { LINK_PROVEN } from "./connections.ts";

/**
 * Network diversity (N3, DESIGN §13b): a network of similar sources is weak. Per subfield, which
 * kinds of node the learner has studied from — computed by code from what was studied, not from
 * evidence (evidence records its grader, not where the learning came from):
 * - a finished session whose lesson the tutor wrote ("lesson");
 * - a finished session that assigned one of the learner's own sources, by its kind;
 * - a proven link to a concept in another subfield ("link", N2).
 * It is shown, and a subfield learned from one kind only is flagged. It never changes standing.
 */

export type NodeKind = "lesson" | "text" | "paper" | "video" | "site" | "person" | "tool" | "link";

export const NODE_LABEL: Record<NodeKind, string> = {
  lesson: "tutor-written explanations",
  text: "books and texts",
  paper: "papers",
  video: "videos and lectures",
  site: "websites",
  person: "people",
  tool: "tools and simulations",
  link: "links to other subfields",
};

export interface Diversity {
  /** Kinds studied from, most used first. */
  kinds: { kind: NodeKind; label: string; count: number }[];
  /** Studied from exactly one kind of node: worth widening. */
  single: boolean;
}

const SOURCE_KINDS = new Set(["text", "paper", "video", "site", "person", "tool"]);

export function diversity(store: Store): Map<string, Diversity> {
  const db = store.db;
  const subfieldOf = new Map(db.all<{ id: string; subfield_id: string }>(`SELECT id, subfield_id FROM concepts WHERE subfield_id IS NOT NULL AND id IN ${SHOWN_CONCEPTS}`).map((c) => [c.id, c.subfield_id]));
  const counts = new Map<string, Map<NodeKind, number>>();
  const add = (subfield: string | undefined, kind: NodeKind) => {
    if (!subfield) return;
    const m = counts.get(subfield) ?? new Map<NodeKind, number>();
    m.set(kind, (m.get(kind) ?? 0) + 1);
    counts.set(subfield, m);
  };

  for (const s of db.all<{ blueprint: string; assets: string | null }>(`SELECT blueprint, assets FROM sessions WHERE status = 'done' AND goal_id IN (SELECT id FROM goals WHERE learner_id = ${SHOWN_LEARNER})`)) {
    let focus: string | undefined;
    let reading: string | undefined;
    let hadLesson = false;
    try {
      focus = (JSON.parse(s.blueprint) as { focus?: { conceptId?: string } | null }).focus?.conceptId;
      const assets = s.assets ? (JSON.parse(s.assets) as { lesson?: unknown; reading?: { kind?: string } | null }) : null;
      reading = assets?.reading?.kind;
      hadLesson = !!assets?.lesson;
    } catch {
      continue; // an unreadable old session row counts for nothing
    }
    if (!focus || !hadLesson) continue; // review-only sessions studied nothing new
    add(subfieldOf.get(focus), reading && SOURCE_KINDS.has(reading) ? (reading as NodeKind) : "lesson");
  }

  const linked = new Set<string>();
  for (const l of db.all<{ concept_a: string; concept_b: string }>("SELECT concept_a, concept_b FROM connections WHERE status = 'answered' AND score >= ?", LINK_PROVEN)) {
    const a = subfieldOf.get(l.concept_a);
    const b = subfieldOf.get(l.concept_b);
    if (!a || !b || a === b) continue; // a link within one subfield doesn't widen it
    // A pair proven twice (asked again, then the first answer's grade raised) is still one link.
    const pair = [l.concept_a, l.concept_b].sort().join("|");
    if (linked.has(pair)) continue;
    linked.add(pair);
    add(a, "link");
    add(b, "link");
  }

  return new Map(
    [...counts].map(([subfield, m]) => {
      const kinds = [...m].map(([kind, count]) => ({ kind, label: NODE_LABEL[kind], count })).sort((x, y) => y.count - x.count || x.kind.localeCompare(y.kind));
      return [subfield, { kinds, single: kinds.length === 1 }];
    }),
  );
}
