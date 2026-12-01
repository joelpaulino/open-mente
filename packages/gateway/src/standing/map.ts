import { computeMastery, conceptStatus, type Grader } from "../state/mastery.ts";
import type { Store } from "../state/store.ts";
import { LINK_PROVEN } from "./connections.ts";
import { standingView } from "./view.ts";

/**
 * The map (N5, DESIGN §13b): the learner's network as one graph — their sources, the concepts of
 * their goals, the syllabus entries those concepts cover, and the links they've proven between
 * concepts. Display only: everything here is read from what the other parts recorded.
 */

export interface MapSource {
  id: number;
  title: string;
  kind: string;
  goalSlug: string;
  goalStatement: string;
}
export interface MapConcept {
  id: string;
  title: string;
  goalSlug: string;
  goalStatement: string;
  /** Mastered by graded evidence, as standing counts it. */
  mastered: boolean;
}
export interface MapEntry {
  id: number;
  text: string;
  subfieldId: string;
  rungName: string;
  mastered: boolean;
}
export interface MapSubfield {
  id: string;
  name: string;
  field: string;
  /** Syllabus entries none of the learner's concepts cover (not drawn). */
  uncovered: number;
}
export interface LearningMap {
  sources: MapSource[];
  concepts: MapConcept[];
  entries: MapEntry[];
  subfields: MapSubfield[];
  /** [sourceId, conceptId] */
  sourceConcept: [number, string][];
  /** [conceptId, entryId, coverage] */
  conceptEntry: [string, number, "full" | "part"][];
  /** Proven links between concepts: [conceptA, conceptB, score] */
  links: [string, string, number][];
}

export function learningMap(store: Store, now: Date = new Date()): LearningMap {
  const db = store.db;
  const view = standingView(store, now);
  // Mastery by graded evidence as of now (standing's rule), for every concept — also ones not yet
  // sorted into a subfield or matched to a syllabus entry, so the map agrees with what was proven.
  const evidence = new Map<string, { score: number; grader: Grader; ts: string }[]>();
  for (const e of db.all<{ concept_id: string; score: number; grader: Grader; ts: string }>("SELECT concept_id, score, grader, ts FROM evidence")) {
    const list = evidence.get(e.concept_id) ?? [];
    list.push(e);
    evidence.set(e.concept_id, list);
  }
  const isMastered = (id: string) => conceptStatus(computeMastery(evidence.get(id) ?? [], now), true, false) === "mastered";
  const entries: MapEntry[] = [];
  const subfields: MapSubfield[] = [];
  const conceptEntry: LearningMap["conceptEntry"] = [];
  for (const f of view) {
    for (const s of f.subfields) {
      let uncovered = 0;
      for (const r of s.rungs ?? []) {
        for (const e of r.entries) {
          if (!e.concepts.length) {
            uncovered++;
            continue;
          }
          entries.push({ id: e.id, text: e.text, subfieldId: s.id, rungName: r.name, mastered: e.mastered });
          for (const c of e.concepts) conceptEntry.push([c.id, e.id, c.coverage]);
        }
      }
      subfields.push({ id: s.id, name: s.name, field: f.field, uncovered });
    }
  }
  const concepts = db
    .all<{ id: string; title: string; slug: string; statement: string }>(
      "SELECT c.id, c.title, g.slug, g.statement FROM concepts c JOIN goals g ON g.id = c.goal_id ORDER BY g.created_at, g.id, c.position",
    )
    .map((c) => ({ id: c.id, title: c.title, goalSlug: c.slug, goalStatement: c.statement, mastered: isMastered(c.id) }));
  const known = new Set(concepts.map((c) => c.id));
  const sources = db.all<{ id: number; title: string; kind: string; slug: string; statement: string }>(
    "SELECT s.id, s.title, s.kind, g.slug, g.statement FROM library_sources s JOIN goals g ON g.id = s.goal_id WHERE s.status = 'active' ORDER BY g.created_at, g.id, s.created_at, s.id",
  );
  const sourceConcept = db
    .all<{ source_id: number; concept_id: string }>(
      "SELECT sc.source_id, sc.concept_id FROM source_concepts sc JOIN library_sources s ON s.id = sc.source_id JOIN concepts c ON c.id = sc.concept_id WHERE s.status = 'active' ORDER BY sc.source_id, c.position",
    )
    .map((r) => [r.source_id, r.concept_id] as [number, string]);
  // One link per pair: its best proven score.
  const best = new Map<string, [string, string, number]>();
  for (const l of db.all<{ concept_a: string; concept_b: string; score: number }>("SELECT concept_a, concept_b, score FROM connections WHERE status = 'answered' AND score >= ?", LINK_PROVEN)) {
    if (!known.has(l.concept_a) || !known.has(l.concept_b)) continue;
    const [a, b] = [l.concept_a, l.concept_b].sort() as [string, string];
    const key = `${a}|${b}`;
    if (!best.has(key) || best.get(key)![2] < l.score) best.set(key, [a, b, l.score]);
  }
  return {
    sources: sources.map((s) => ({ id: s.id, title: s.title, kind: s.kind, goalSlug: s.slug, goalStatement: s.statement })),
    concepts,
    entries,
    subfields,
    sourceConcept,
    conceptEntry,
    links: [...best.values()],
  };
}
