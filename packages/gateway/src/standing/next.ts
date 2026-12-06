import { StateError, type Goal, type Store, type TargetLevel } from "../state/store.ts";
import { level, fieldText } from "./text.ts";
import { entriesToMeet, entryMastered, standingView, type SubfieldView } from "./view.ts";

/**
 * Next rung (K5, DESIGN §13a): what separates the learner from the rung above the one they hold,
 * a goal made from that gap in one click, what the planner is told they've already proven, and
 * placing a new roadmap's concepts past material other goals have already proven.
 */

export interface Gap {
  rung: number;
  rungName: string;
  /** Unmastered entries at or below the next rung, lowest rung first. */
  entries: { text: string; rungName: string; inGoals: boolean }[];
  /** How many of them are needed (a rung is met at 80%). */
  needed: number;
}

const top = (s: SubfieldView) => (s.standing ? Math.max(s.standing.held, s.standing.examined ?? -1) : -1);

export function gap(s: SubfieldView): Gap | null {
  if (!s.rungs || !s.standing?.next) return null;
  const upTo = s.rungs.slice(0, s.standing.next.rung + 1).filter((r) => !r.met);
  return {
    rung: s.standing.next.rung,
    rungName: s.standing.next.name,
    entries: upTo.flatMap((r) => r.entries.filter((e) => !e.mastered).map((e) => ({ text: e.text, rungName: r.name, inGoals: e.concepts.length > 0 }))),
    needed: upTo.reduce((n, r) => n + entriesToMeet(r), 0),
  };
}

/** How far up its ladder a rung is → the goal's target level. */
function targetFor(s: SubfieldView, rung: number): TargetLevel {
  const f = s.rungs && s.rungs.length > 1 ? rung / (s.rungs.length - 1) : 0;
  return f >= 0.8 ? "expert" : f >= 0.5 ? "proficient" : f >= 0.2 ? "working" : "familiar";
}

const clip = (t: string, max: number) => (t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`);

/**
 * A goal for the next rung, made from the gap: the learner reviews its roadmap like any other.
 * Nothing is planned here; the goal's notes carry the gap and the standing to the planner.
 */
export function createNextRungGoal(store: Store, subfieldId: string, now: Date = new Date()): Goal {
  const s = standingView(store, now).flatMap((f) => f.subfields).find((x) => x.id === subfieldId);
  if (!s) throw new StateError("not_found", "Subfield not found.");
  const g = gap(s);
  if (!g) throw new StateError("conflict", s.rungs ? "You hold the top rung here." : "The syllabus for this subfield isn't written yet.");
  if (g.entries.length === 0) throw new StateError("conflict", `Nothing is left to study for ${g.rungName}: its syllabus is met.`);
  const profile = store.getProfile();
  const weekly = (profile?.slots ?? []).reduce((m, x) => m + x.minutes, 0) / 60;
  const t = top(s);
  const statement = `Reach ${level(s, g.rung)} in ${s.name}`;
  // Asked twice (a double click, or coming back before building its roadmap): the same goal, not a copy.
  const existing = store.listGoals().find((x) => x.statement === statement && !store.db.get("SELECT 1 FROM concepts WHERE goal_id = ?", x.id));
  if (existing) return existing;
  // Entries no goal covers yet come first: they are what this goal is for. Whole entries only.
  const todo = [...g.entries].sort((a, b) => Number(a.inGoals) - Number(b.inGoals)).map((e) => e.text);
  let note = `${g.rungName}. Syllabus still to cover: `;
  for (const [i, e] of todo.entries()) {
    const next = `${i ? "; " : ""}${e}`;
    if (note.length + next.length > 480) {
      note += `${i ? "; " : ""}and ${todo.length - i} more`;
      break;
    }
    note += next;
  }
  return store.createGoal({
    kind: s.ladder.id === "practical" ? "skill" : "competence",
    statement,
    why: `The next rung on my ${s.ladder.name.toLowerCase()} ladder in ${s.name}.`,
    weeklyHours: weekly > 0 ? Math.min(40, Math.max(0.5, Math.round(weekly * 2) / 2)) : 3,
    selfEstimate: t < 0 ? "some" : s.standing!.rusty ? "rusty" : "comfortable",
    selfEstimateNote: clip(t >= 0 ? `Standing: ${level(s, t)} in ${s.name}.` : `Not on the ladder in ${s.name} yet.`, 500),
    targetLevel: targetFor(s, g.rung),
    targetNote: clip(note, 500),
    mode: "relaxed",
    language: profile?.language ?? "en",
  });
}

/**
 * What the planner is told about this learner (computed, not self-reported): standing per field and
 * the syllabus entries already proven, so a roadmap starts from them. Null when there's nothing yet.
 */
export function plannerKnown(store: Store, forGoal?: Goal, now: Date = new Date()): string | null {
  const view = standingView(store, now, forGoal?.learnerId);
  const lines: string[] = [];
  for (const f of view) {
    // Proven through other goals: rebuilding a roadmap mustn't be told to skip what that same goal taught.
    // The most advanced entries of each subfield (up to 8), so no subfield crowds out another.
    const proven = f.subfields.flatMap((s) =>
      (s.rungs ?? [])
        .flatMap((r) => r.entries.filter((e) => entryMastered(e.concepts.filter((c) => c.goalSlug !== forGoal?.slug))).map((e) => `${s.name}: ${e.text}`))
        .slice(-8),
    );
    if (!proven.length) continue;
    const t = fieldText(f);
    lines.push(`${f.field} — ${t ? t.summary : ""}`.trim(), ...proven.map((p) => `  - ${p}`));
  }
  if (!lines.length) return null;
  return [
    "What this learner has already proven in the app (computed from graded work, not self-reported):",
    ...lines,
    "Don't plan concepts that only re-teach these: start from them, and use them as prerequisites the learner already has. In \"assumptions\", name the proven areas this roadmap builds on.",
  ].join("\n");
}

/**
 * After a roadmap's concepts are matched to the syllabus: a newly matched concept with no work yet,
 * whose every syllabus entry is one it covers in full and that concepts of OTHER goals have proven by
 * graded evidence, is placed out — the new goal starts past what the learner knows. Placement is a
 * convenience for the goal: it is never itself proof (standing ignores it), so it can't chain.
 * Returns the placed concepts per goal.
 */
export function placeProven(store: Store, subfieldId: string, conceptIds: readonly string[], now: Date = new Date()): Map<string, string[]> {
  const db = store.db;
  const placed = new Map<string, string[]>();
  if (!conceptIds.length) return placed;
  // Each learner's concepts are placed by that learner's own proven work (D99): one learner at a time.
  const byLearner = new Map<string, string[]>();
  for (const id of conceptIds) {
    // (A concept deleted while it was being matched has nobody to be placed for.)
    if (!db.get("SELECT 1 FROM concepts WHERE id = ?", id)) continue;
    const learner = store.learnerOfConcept(id);
    byLearner.set(learner, [...(byLearner.get(learner) ?? []), id]);
  }
  if (byLearner.size > 1) {
    for (const ids of byLearner.values()) for (const [goalId, titles] of placeProven(store, subfieldId, ids, now)) placed.set(goalId, titles);
    return placed;
  }
  const [learnerId] = byLearner.keys();
  if (!learnerId) return placed;
  const s = standingView(store, now, learnerId).flatMap((f) => f.subfields).find((x) => x.id === subfieldId);
  if (!s?.rungs) return placed;
  const entries = s.rungs.flatMap((r) => r.entries);
  const candidates = db
    .all<{ id: string; goal_id: string; title: string; slug: string }>(
      `SELECT c.id, c.goal_id, c.title, g.slug FROM concepts c JOIN goals g ON g.id = c.goal_id WHERE c.subfield_id = ? AND c.placed_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM evidence e WHERE e.concept_id = c.id)`,
      subfieldId,
    )
    .filter((c) => conceptIds.includes(c.id));
  db.tx(() => {
    for (const c of candidates) {
      const mine = entries.filter((e) => e.concepts.some((x) => x.id === c.id));
      if (!mine.length) continue;
      // Provers: concepts of other goals (a goal's own concepts never prove each other), mastered by evidence.
      const proven = mine.every((e) => e.concepts.find((x) => x.id === c.id)!.coverage === "full" && entryMastered(e.concepts.filter((x) => x.goalSlug !== c.slug)));
      if (!proven) continue;
      db.run("UPDATE concepts SET placed_at = ? WHERE id = ?", now.toISOString(), c.id);
      placed.set(c.goal_id, [...(placed.get(c.goal_id) ?? []), c.title]);
    }
    for (const [goalId, titles] of placed) {
      // A milestone whose every concept is now placed or mastered counts as passed (as after a starting-point check).
      const after = new Map(store.concepts(goalId).map((c) => [c.id, c]));
      for (const m of store.milestones(goalId)) {
        const required = m.conceptIds.filter((id) => !after.get(id)?.optional);
        if (!m.passedAt && required.length && required.every((id) => after.get(id)?.status === "mastered")) {
          db.run("UPDATE milestones SET passed_at = ? WHERE id = ?", now.toISOString(), m.id);
        }
      }
      store.addJournal(
        goalId,
        "plan",
        `Starting past what you've proven: ${titles.length} concept${titles.length === 1 ? "" : "s"} here ${titles.length === 1 ? "is" : "are"} already covered by your work in ${s.name} (${clip(titles.join(", "), 300)}).`,
      );
    }
  });
  return placed;
}
