import { conceptStatus } from "../state/mastery.ts";
import type { Store } from "../state/store.ts";
import { FIELDS, ladder } from "./ladders.ts";

export interface EntryView {
  id: number;
  text: string;
  /** The learner's concepts that cover this entry, from any goal. */
  concepts: { id: string; title: string; goalSlug: string; mastered: boolean; coverage: "full" | "part" }[];
  /** Computed by code: a mastered concept covers all of it, or 2+ concepts cover parts and all are mastered. */
  mastered: boolean;
}

export function entryMastered(concepts: EntryView["concepts"]): boolean {
  if (concepts.some((c) => c.coverage === "full" && c.mastered)) return true;
  const parts = concepts.filter((c) => c.coverage === "part");
  return parts.length >= 2 && parts.every((c) => c.mastered);
}

export interface RungView {
  rung: number;
  name: string;
  capability: string;
  entries: EntryView[];
}

export interface SubfieldView {
  id: string;
  name: string;
  ladder: { id: string; name: string };
  conceptCount: number;
  /** null until the syllabus is written. */
  rungs: RungView[] | null;
}

export interface FieldView {
  field: string;
  subfields: SubfieldView[];
}

/** Fields → subfields → rung syllabi with the learner's concepts on each entry (K1). Facts only. */
export function standingView(store: Store): FieldView[] {
  const db = store.db;
  const subfields = db.all<{ id: string; field: string; name: string; ladder: string; n: number }>(
    `SELECT s.id, s.field, s.name, s.ladder, COUNT(c.id) AS n FROM subfields s
     JOIN concepts c ON c.subfield_id = s.id GROUP BY s.id ORDER BY s.field, s.name`,
  );
  const concepts = db.all<{ id: string; title: string; slug: string; placed_at: string | null; estimate: number | null; confidence: number | null; evidence_count: number | null }>(
    `SELECT c.id, c.title, g.slug, c.placed_at, m.estimate, m.confidence, m.evidence_count FROM concepts c
     JOIN goals g ON g.id = c.goal_id LEFT JOIN mastery m ON m.concept_id = c.id WHERE c.subfield_id IS NOT NULL`,
  );
  const conceptById = new Map(
    concepts.map((c) => [
      c.id,
      {
        id: c.id,
        title: c.title,
        goalSlug: c.slug,
        mastered:
          conceptStatus({ estimate: c.estimate, confidence: c.confidence ?? 0, evidenceCount: c.evidence_count ?? 0 }, true, !!c.placed_at) === "mastered",
      },
    ]),
  );

  const out = new Map<string, FieldView>();
  for (const s of subfields) {
    const l = ladder(s.ladder);
    const rungRows = db.all<{ rung: number; capability: string }>("SELECT rung, capability FROM rungs WHERE subfield_id = ? ORDER BY rung", s.id);
    let rungs: RungView[] | null = null;
    if (rungRows.length) {
      const entries = db.all<{ id: number; rung: number; text: string }>("SELECT id, rung, text FROM syllabus_entries WHERE subfield_id = ? ORDER BY rung, position", s.id);
      const matches = db.all<{ entry_id: number; concept_id: string; coverage: "full" | "part" }>(
        "SELECT m.entry_id, m.concept_id, m.coverage FROM syllabus_matches m JOIN syllabus_entries e ON e.id = m.entry_id WHERE e.subfield_id = ?",
        s.id,
      );
      rungs = rungRows.map((r) => ({
        rung: r.rung,
        name: l.rungs[r.rung]?.name ?? `Rung ${r.rung + 1}`,
        capability: r.capability,
        entries: entries
          .filter((e) => e.rung === r.rung)
          .map((e) => {
            const concepts = matches.filter((m) => m.entry_id === e.id).flatMap((m) => {
              const c = conceptById.get(m.concept_id);
              return c ? [{ ...c, coverage: m.coverage }] : [];
            });
            return { id: e.id, text: e.text, concepts, mastered: entryMastered(concepts) };
          }),
      }));
    }
    const f = out.get(s.field) ?? { field: s.field, subfields: [] };
    f.subfields.push({ id: s.id, name: s.name, ladder: { id: l.id, name: l.name }, conceptCount: s.n, rungs });
    out.set(s.field, f);
  }
  const order = (f: string) => (FIELDS as readonly string[]).indexOf(f);
  return [...out.values()].sort((a, b) => order(a.field) - order(b.field));
}
