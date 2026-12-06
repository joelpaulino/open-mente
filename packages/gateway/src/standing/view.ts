import { computeMastery, conceptStatus, type Grader } from "../state/mastery.ts";
import type { Store } from "../state/store.ts";
import { FIELDS, ladder } from "./ladders.ts";

export interface EntryView {
  id: number;
  text: string;
  /** The learner's concepts that cover this entry, from any goal. */
  concepts: { id: string; title: string; goalSlug: string; mastered: boolean; coverage: "full" | "part"; /** Broken down into its own roadmap (H2): proven there, never examined itself. */ expanded?: boolean }[];
  /** Computed by code: a mastered concept covers all of it, or 2+ concepts cover parts and all are mastered. */
  mastered: boolean;
}

export function entryMastered(concepts: EntryView["concepts"]): boolean {
  if (concepts.some((c) => c.coverage === "full" && c.mastered)) return true;
  const parts = concepts.filter((c) => c.coverage === "part");
  return parts.length >= 2 && parts.every((c) => c.mastered);
}

/** A rung's syllabus is met when at least this share of its entries is mastered (DESIGN §13a). */
export const RUNG_MET = 0.8;

export interface RungView {
  rung: number;
  name: string;
  capability: string;
  entries: EntryView[];
  masteredCount: number;
  /** ≥ 80% of this rung's entries mastered. */
  met: boolean;
}

/**
 * Standing in a subfield (K2), computed by code. Rungs are 0-based; -1 = not on the ladder yet.
 * - provisional: highest rung whose syllabus is met, with every rung below it met too (today's mastery);
 * - held: the highest rung ever reached; kept when mastery decays (then `rusty`), never silently lowered;
 * - examined: confirmed by a standing exam (K3), null until then.
 */
export interface StandingOf {
  provisional: number;
  held: number;
  examined: number | null;
  rusty: boolean;
  /** The rung above the one held, and how many entries (at or below it) are still to master. */
  next: { rung: number; name: string; entriesLeft: number } | null;
}

export interface SubfieldView {
  id: string;
  name: string;
  field: string;
  ladder: { id: string; name: string };
  conceptCount: number;
  /** null until the syllabus is written. */
  rungs: RungView[] | null;
  standing: StandingOf | null;
}

export interface FieldView {
  field: string;
  subfields: SubfieldView[];
}

/** Mastered entries still needed for a rung to be met. */
export function entriesToMeet(r: { entries: readonly unknown[]; masteredCount: number }): number {
  return Math.max(0, Math.ceil(RUNG_MET * r.entries.length - 1e-9) - r.masteredCount);
}

/** Highest rung r with rungs 0..r all met; -1 when the first isn't. */
export function provisionalRung(rungs: readonly { met: boolean }[]): number {
  let r = -1;
  while (r + 1 < rungs.length && rungs[r + 1]!.met) r++;
  return r;
}

/**
 * Fields → subfields → rung syllabi with the learner's concepts on each entry (K1), and each
 * subfield's standing (K2). Mastery is recomputed from evidence as of `now`, so it reflects decay.
 * Records a newly reached rung (its only write).
 */
/**
 * Whether a concept is mastered by graded evidence as of `now` (standing's rule: placement doesn't
 * count). A concept broken down into a sub-goal (H2) is proven when every required concept of that
 * roadmap is, at any depth: the evidence lives there.
 */
export function evidenceMastery(store: Store, now: Date): (conceptId: string) => boolean {
  const db = store.db;
  const evidence = new Map<string, { score: number; grader: Grader; ts: string; weight: number }[]>();
  for (const e of db.all<{ concept_id: string; score: number; grader: Grader; ts: string; weight: number }>("SELECT concept_id, score, grader, ts, weight FROM evidence")) {
    const list = evidence.get(e.concept_id) ?? [];
    list.push(e);
    evidence.set(e.concept_id, list);
  }
  const studiedAs = new Map(db.all<{ id: string; same_as: string }>("SELECT id, same_as FROM concepts WHERE same_as IS NOT NULL").map((r) => [r.id, r.same_as]));
  const kids = new Map<string, { id: string; optional: number }[]>();
  for (const r of db.all<{ id: string; optional: number; parent: string }>(
    "SELECT c.id, c.optional, g.parent_concept_id AS parent FROM concepts c JOIN goals g ON g.id = c.goal_id WHERE g.parent_concept_id IS NOT NULL",
  )) {
    kids.set(r.parent, [...(kids.get(r.parent) ?? []), r]);
  }
  // A sub-goal with no roadmap yet proves nothing; the concept's own evidence (from before) still can.
  const memo = new Map<string, boolean>();
  const mastered = (id: string, depth = 0): boolean => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    const required = (kids.get(id) ?? []).filter((k) => !k.optional);
    // A concept studied in another goal (D93) is proven by that goal's concept: the evidence is there.
    const own = conceptStatus(computeMastery(evidence.get(studiedAs.get(id) ?? id) ?? [], now), true, false) === "mastered";
    const value = required.length > 0 && depth < 6 ? required.every((k) => mastered(k.id, depth + 1)) : own;
    memo.set(id, value);
    return value;
  };
  return (id) => mastered(id);
}

/**
 * For each concept inside a sub-goal: the topics above it (the concepts its goal, and the goals above,
 * expand). A topic and what's under it are the same work, so they never count twice (H4).
 */
export function topicsAbove(store: Store): (conceptId: string) => string[] {
  const parentOf = new Map(
    store.db
      .all<{ id: string; parent: string }>("SELECT c.id, g.parent_concept_id AS parent FROM concepts c JOIN goals g ON g.id = c.goal_id WHERE g.parent_concept_id IS NOT NULL")
      .map((r) => [r.id, r.parent]),
  );
  return (id) => {
    const out: string[] = [];
    for (let p = parentOf.get(id); p && out.length < 6; p = parentOf.get(p)) out.push(p);
    return out;
  };
}

/**
 * One learner's standing (D99): the ladders are shared, what is counted on them is that learner's
 * concepts and evidence, and the rung held is theirs. `learnerId` left out: the learner being shown.
 */
export function standingView(store: Store, now: Date = new Date(), learnerId: string | undefined = store.currentLearner()?.id): FieldView[] {
  if (!learnerId) return [];
  const db = store.db;
  const subfields = db.all<{ id: string; field: string; name: string; ladder: string; n: number }>(
    `SELECT s.id, s.field, s.name, s.ladder, COUNT(c.id) AS n FROM subfields s
     JOIN concepts c ON c.subfield_id = s.id JOIN goals g ON g.id = c.goal_id WHERE g.learner_id = ? GROUP BY s.id ORDER BY s.field, s.name`,
    learnerId,
  );
  const concepts = db.all<{ id: string; title: string; slug: string; placed_at: string | null }>(
    "SELECT c.id, c.title, g.slug, c.placed_at FROM concepts c JOIN goals g ON g.id = c.goal_id WHERE c.subfield_id IS NOT NULL AND g.learner_id = ?",
    learnerId,
  );
  const proven = evidenceMastery(store, now);
  const above = topicsAbove(store);
  const expanded = new Set(db.all<{ id: string }>("SELECT parent_concept_id AS id FROM goals WHERE parent_concept_id IS NOT NULL UNION SELECT id FROM concepts WHERE covered_by IS NOT NULL").map((r) => r.id));
  const conceptById = new Map(
    concepts.map((c) => [
      c.id,
      {
        id: c.id,
        title: c.title,
        goalSlug: c.slug,
        // By graded evidence only, as of now. Being placed out (by a starting-point check, or past
        // material other goals proved) lets a goal skip a concept; it isn't proof for standing, so it
        // can't hold a rung up after the real evidence fades or its goal is deleted.
        // A topic with its own roadmap is proven there (H4).
        mastered: proven(c.id),
        ...(expanded.has(c.id) ? { expanded: true } : {}),
      },
    ]),
  );

  const out = new Map<string, FieldView>();
  for (const s of subfields) {
    const l = ladder(s.ladder);
    const rungRows = db.all<{ rung: number; capability: string }>("SELECT rung, capability FROM rungs WHERE subfield_id = ? ORDER BY rung", s.id);
    let rungs: RungView[] | null = null;
    let standing: StandingOf | null = null;
    if (rungRows.length) {
      const entries = db.all<{ id: number; rung: number; text: string }>("SELECT id, rung, text FROM syllabus_entries WHERE subfield_id = ? ORDER BY rung, position", s.id);
      const matches = db.all<{ entry_id: number; concept_id: string; coverage: "full" | "part" }>(
        `SELECT m.entry_id, m.concept_id, m.coverage FROM syllabus_matches m JOIN syllabus_entries e ON e.id = m.entry_id
         JOIN concepts c ON c.id = m.concept_id JOIN goals g ON g.id = c.goal_id WHERE e.subfield_id = ? AND g.learner_id = ?`,
        s.id,
        learnerId,
      );
      rungs = rungRows.map((r) => {
        const rungEntries = entries
          .filter((e) => e.rung === r.rung)
          .map((e) => {
            const all = matches.filter((m) => m.entry_id === e.id).flatMap((m) => {
              const c = conceptById.get(m.concept_id);
              return c ? [{ ...c, coverage: m.coverage }] : [];
            });
            // A topic and a concept of its own roadmap are one piece of work: when both cover the entry,
            // only the concept counts, so two "parts" from the same work can't prove it.
            const covered = new Set(all.flatMap((c) => above(c.id)));
            const covering = all.filter((c) => !covered.has(c.id));
            return { id: e.id, text: e.text, concepts: covering, mastered: entryMastered(covering) };
          });
        const masteredCount = rungEntries.filter((e) => e.mastered).length;
        return {
          rung: r.rung,
          name: l.rungs[r.rung]?.name ?? `Rung ${r.rung + 1}`,
          capability: r.capability,
          entries: rungEntries,
          masteredCount,
          met: rungEntries.length > 0 && masteredCount / rungEntries.length >= RUNG_MET,
        };
      });
      standing = standingOf(store, learnerId, s.id, rungs, now);
    }
    const f = out.get(s.field) ?? { field: s.field, subfields: [] };
    f.subfields.push({ id: s.id, name: s.name, field: s.field, ladder: { id: l.id, name: l.name }, conceptCount: s.n, rungs, standing });
    out.set(s.field, f);
  }
  const order = (f: string) => (FIELDS as readonly string[]).indexOf(f);
  return [...out.values()].sort((a, b) => order(a.field) - order(b.field));
}

function standingOf(store: Store, learnerId: string, subfieldId: string, rungs: RungView[], now: Date): StandingOf {
  const db = store.db;
  const provisional = provisionalRung(rungs);
  const row = db.get<{ held_rung: number; examined_rung: number | null }>("SELECT held_rung, examined_rung FROM standing WHERE learner_id = ? AND subfield_id = ?", learnerId, subfieldId);
  let held = row?.held_rung ?? -1;
  if (provisional > held) {
    held = provisional;
    db.run(
      `INSERT INTO standing (learner_id, subfield_id, held_rung, reached_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (learner_id, subfield_id) DO UPDATE SET held_rung = excluded.held_rung, reached_at = excluded.reached_at`,
      learnerId,
      subfieldId,
      held,
      now.toISOString(),
    );
  }
  const examined = row?.examined_rung ?? null;
  const top = Math.max(held, examined ?? -1);
  const nextRung = rungs[top + 1];
  return {
    provisional,
    held,
    examined,
    rusty: top >= 0 && provisional < top,
    // Entries still needed to meet every rung up to the next one (a rung is met at 80%, not 100%).
    next: nextRung
      ? { rung: nextRung.rung, name: nextRung.name, entriesLeft: rungs.slice(0, top + 2).reduce((n, r) => n + (r.met ? 0 : entriesToMeet(r)), 0) }
      : null,
  };
}
