import { randomUUID } from "node:crypto";
import { DraftSchema, PACKS, validateDraft, type ConceptDraft } from "../planner/draft.ts";
import { StateError } from "./errors.ts";
import type { Store } from "./store.ts";

/**
 * Changes to a roadmap that is already approved (D94): what the goal's tutor can propose and the
 * learner apply. A concept or milestone is referred to by its id, or, for one added earlier in the
 * same set, by the key it was given there.
 */
export type RoadmapChange =
  | { op: "add"; key: string; title: string; masteryCriteria: string; estHours: number; pack?: (typeof PACKS)[number]; kind?: "knowledge" | "skill"; prereqs?: string[]; milestone: string; /** The concept it comes right after; absent: at the end of its milestone. */ after?: string | null }
  | { op: "remove"; concept: string }
  | { op: "known"; concept: string }
  /** Studied once (D93): this concept is the same as one of another goal (its id), and is studied there. */
  | { op: "sameAs"; concept: string; other: string }
  /** No longer the same as another goal's concept: studied here again. */
  | { op: "studyHere"; concept: string }
  | { op: "move"; concept: string; milestone?: string; /** null: first in its milestone. */ after?: string | null }
  | { op: "edit"; concept: string; title?: string; masteryCriteria?: string; estHours?: number; prereqs?: string[] }
  | { op: "addMilestone"; key: string; title: string; checkpoint: string; /** The milestone it comes right after; absent: last. */ after?: string | null }
  | { op: "editMilestone"; milestone: string; title?: string; checkpoint?: string };

/** A change that can't be made, and which one of the set it was. */
export class RoadmapChangeError extends StateError {
  readonly index: number;
  constructor(index: number, message: string) {
    super("invalid", message);
    this.index = index;
  }
}

/** Thrown to undo a set that was only being tried. */
class DryRun extends Error {
  readonly lines: string[];
  constructor(lines: string[]) {
    super("dry run");
    this.lines = lines;
  }
}

const q = (s: string) => `"${s}"`;
const hours = (h: number) => `${Math.round(h * 10) / 10} h`;

/**
 * Apply a set of changes to a goal's approved roadmap, all or none. Returns one plain line per
 * change, as the learner is shown it. With `dryRun` nothing is kept: the lines say what would happen
 * (not to be called from inside another transaction, which would keep what was tried).
 *
 * What it won't do: remove a concept that has work recorded on it, a roadmap of its own, or that
 * another goal studies as its own; leave a concept before one it needs; leave the roadmap in a
 * shape a plan can't have (fewer than three concepts, an empty milestone, a cycle).
 */
export function changeRoadmap(store: Store, now: string, goalId: string, changes: readonly RoadmapChange[], opts: { dryRun?: boolean } = {}): string[] {
  const db = store.db;
  const run = (): string[] => {
    const approved = db.get<{ id: number }>("SELECT id FROM plans WHERE goal_id = ? AND status = 'approved'", goalId);
    if (!approved) throw new StateError("conflict", "This goal has no approved roadmap to change.");
    if (!changes.length) throw new StateError("invalid", "No changes were given.");
    const plan = store.plan(approved.id)!;
    const base = plan.plan.draft;

    // Where things stand: concepts in order, each one's milestone, the milestones in order.
    const order = db.all<{ id: string }>("SELECT id FROM concepts WHERE goal_id = ? ORDER BY position, rowid", goalId).map((r) => r.id);
    const milestones = db.all<{ id: string }>("SELECT id FROM milestones WHERE goal_id = ? ORDER BY position", goalId).map((r) => r.id);
    const milestoneOf = new Map(
      db.all<{ concept_id: string; milestone_id: string }>("SELECT mc.concept_id, mc.milestone_id FROM milestone_concepts mc JOIN milestones m ON m.id = mc.milestone_id WHERE m.goal_id = ?", goalId).map((r) => [r.concept_id, r.milestone_id]),
    );
    // The plan's own record of each concept, found through its title (unique in a goal) before any renaming.
    const titleOf = (id: string) => db.get<{ title: string }>("SELECT title FROM concepts WHERE id = ?", id)!.title;
    const mTitle = (id: string) => db.get<{ title: string }>("SELECT title FROM milestones WHERE id = ?", id)!.title;
    const draftOf = new Map<string, ConceptDraft>();
    for (const id of order) {
      const d = base.concepts.find((c) => c.title === titleOf(id));
      if (d) draftOf.set(id, d);
    }
    const newKey = new Map<string, string>();
    const refs = new Map<string, string>();
    const mRefs = new Map<string, string>();
    const lines: string[] = [];

    changes.forEach((change, index) => {
      const fail = (message: string): never => {
        throw new RoadmapChangeError(index, message);
      };
      const concept = (ref: string): string => refs.get(ref) ?? (order.includes(ref) ? ref : fail(`There is no concept ${q(ref)} in this roadmap.`));
      const milestone = (ref: string): string => mRefs.get(ref) ?? (milestones.includes(ref) ? ref : fail(`There is no milestone ${q(ref)} in this roadmap.`));
      const checkText = (what: string, value: string, min: number, max: number) => {
        if (value.trim().length < min || value.trim().length > max) fail(`${what} must be ${min} to ${max} characters.`);
        return value.trim();
      };
      const checkHours = (h: number) => (Number.isFinite(h) && h > 0 && h <= 80 ? h : fail("Hours must be more than 0 and at most 80."));
      /** Put a concept right after another, or at the end (or start) of a milestone. */
      const place = (id: string, m: string | undefined, after: string | null | undefined) => {
        const at = order.indexOf(id);
        if (at >= 0) order.splice(at, 1);
        if (after) {
          if (after === id) fail("A concept can't come after itself.");
          order.splice(order.indexOf(after) + 1, 0, id);
          return;
        }
        const inM = order.filter((c) => milestoneOf.get(c) === m && c !== id);
        if (after === null && inM.length) order.splice(order.indexOf(inM[0]!), 0, id);
        else if (inM.length) order.splice(order.indexOf(inM.at(-1)!) + 1, 0, id);
        else order.push(id); // an empty milestone: its place comes from the milestone's (below)
      };
      const setMilestone = (id: string, m: string) => {
        db.run("DELETE FROM milestone_concepts WHERE concept_id = ?", id);
        db.run("INSERT INTO milestone_concepts (milestone_id, concept_id) VALUES (?, ?)", m, id);
        milestoneOf.set(id, m);
      };
      const setPrereqs = (id: string, wanted: readonly string[]) => {
        db.run("DELETE FROM prereqs WHERE to_concept = ?", id);
        for (const p of new Set(wanted.map(concept))) {
          try {
            store.addPrereq(p, id);
          } catch (err) {
            fail(`${q(titleOf(id))} can't need ${q(titleOf(p))} first: ${(err as Error).message}`);
          }
        }
      };
      const rename = (id: string, title: string) => {
        try {
          db.run("UPDATE concepts SET title = ? WHERE id = ?", title, id);
        } catch (err) {
          if (String(err).includes("UNIQUE")) fail(`This roadmap already has a concept called ${q(title)}.`);
          throw err;
        }
      };

      switch (change.op) {
        case "add": {
          if (refs.has(change.key) || order.includes(change.key)) fail(`The key ${q(change.key)} is already in use.`);
          const title = checkText("A concept's title", change.title, 2, 120);
          const masteryCriteria = checkText("What mastering it means", change.masteryCriteria, 5, 500);
          const m = milestone(change.milestone);
          const after = change.after ? concept(change.after) : change.after;
          let id: string;
          try {
            id = store.addConcept(goalId, { title, pack: change.pack && PACKS.includes(change.pack) ? change.pack : "general", kind: change.kind === "skill" ? "skill" : "knowledge", masteryCriteria, estHours: checkHours(change.estHours) });
          } catch (err) {
            return fail((err as Error).message);
          }
          refs.set(change.key, id);
          newKey.set(id, change.key);
          setMilestone(id, after ? (milestoneOf.get(after) ?? m) : m);
          place(id, m, after);
          setPrereqs(id, change.prereqs ?? []);
          // Something new to learn in a milestone already passed: it is open again.
          db.run("UPDATE milestones SET passed_at = NULL WHERE id = ?", milestoneOf.get(id)!);
          lines.push(`Add ${q(title)} to ${q(mTitle(milestoneOf.get(id)!))} (about ${hours(change.estHours)})`);
          break;
        }
        case "remove": {
          const id = concept(change.concept);
          const title = titleOf(id);
          const n = (sql: string) => db.get<{ n: number }>(sql, id)!.n;
          const work =
            n("SELECT COUNT(*) AS n FROM evidence WHERE concept_id = ?") +
            n("SELECT COUNT(*) AS n FROM cards WHERE concept_id = ?") +
            n("SELECT COUNT(*) AS n FROM attempts a JOIN items i ON i.id = a.item_id WHERE i.concept_id = ?") +
            n("SELECT COUNT(*) AS n FROM sessions WHERE started_at IS NOT NULL AND json_extract(blueprint, '$.focus.conceptId') = ?");
          if (work) fail(`${q(title)} has work recorded on it (lessons, answers or flashcards), so it can't be removed here. It can be moved or renamed.`);
          if (db.get("SELECT 1 FROM goals WHERE parent_concept_id = ?", id)) fail(`${q(title)} has a roadmap of its own, so it can't be removed here.`);
          // (Its work is on the other goal's concept: taking it out of this roadmap is a different decision from studying it once.)
          if (db.get("SELECT 1 FROM concepts WHERE id = ? AND same_as IS NOT NULL", id)) fail(`${q(title)} is studied in another goal, so it can't be removed here. It can be studied here again first.`);
          if (db.get("SELECT 1 FROM concepts WHERE same_as = ?", id)) fail(`Another goal studies ${q(title)} as its own concept, so it can't be removed here.`);
          // What needed it now needs what it needed.
          const before = db.all<{ from_concept: string }>("SELECT from_concept FROM prereqs WHERE to_concept = ?", id).map((r) => r.from_concept);
          const dependents = db.all<{ to_concept: string }>("SELECT to_concept FROM prereqs WHERE from_concept = ?", id).map((r) => r.to_concept);
          for (const d of dependents) for (const p of before) db.run("INSERT OR IGNORE INTO prereqs (from_concept, to_concept) VALUES (?, ?)", p, d);
          db.run("DELETE FROM concepts WHERE id = ?", id);
          order.splice(order.indexOf(id), 1);
          milestoneOf.delete(id);
          for (const [k, v] of refs) if (v === id) refs.delete(k);
          lines.push(`Remove ${q(title)}`);
          break;
        }
        case "known": {
          const id = concept(change.concept);
          const row = db.get<{ title: string; placed_at: string | null; same_as: string | null }>("SELECT title, placed_at, same_as FROM concepts WHERE id = ?", id)!;
          if (row.same_as) fail(`${q(row.title)} is studied in another goal: mark it there.`);
          // (One with a roadmap of its own is mastered when that roadmap is: a mark here would change nothing.)
          if (db.get("SELECT 1 FROM goals WHERE parent_concept_id = ?", id)) fail(`${q(row.title)} has a roadmap of its own: it is known when that roadmap is done.`);
          if (row.placed_at) fail(`${q(row.title)} is already marked as known.`);
          db.run("UPDATE concepts SET placed_at = ? WHERE id = ?", now, id);
          lines.push(`Mark ${q(row.title)} as already known: lessons move past it`);
          break;
        }
        case "sameAs": {
          const id = concept(change.concept);
          const title = titleOf(id);
          const other = db.get<{ title: string; statement: string; same_as: string | null }>("SELECT c.title, c.same_as, g.statement FROM concepts c JOIN goals g ON g.id = c.goal_id WHERE c.id = ?", change.other);
          if (!other) fail(`The other goal's concept that ${q(title)} was to be studied as is no longer there.`);
          // (Linking would follow it to a third goal, which isn't what was proposed.)
          if (other!.same_as) fail(`${q(other!.title)} is itself studied in another goal now, so ${q(title)} can't be studied as it.`);
          if (db.get("SELECT 1 FROM concepts WHERE id = ? AND same_as = ?", id, change.other)) fail(`${q(title)} is already studied as ${q(other!.title)}.`);
          try {
            // (The same rules as linking by hand: not within one goal's family, not during a lesson on it, not a big topic.)
            // A lesson prepared there rests on where that concept stood before this one's work joined it.
            store.discardUnstartedSessions(store.linkSameAs(id, change.other).otherGoalId);
          } catch (err) {
            if (!(err instanceof StateError)) throw err;
            fail(`${q(title)} can't be studied as ${q(other!.title)}: ${err.message}`);
          }
          lines.push(`Study ${q(title)} once, in ${q(other!.statement)}, where it is ${q(other!.title)}: work done on it here goes there, and it counts here when it is mastered there`);
          break;
        }
        case "studyHere": {
          const id = concept(change.concept);
          const title = titleOf(id);
          if (!db.get("SELECT 1 FROM concepts WHERE id = ? AND same_as IS NOT NULL", id)) fail(`${q(title)} is already studied here.`);
          store.unlinkSameAs(id);
          lines.push(`Study ${q(title)} here again, not in the other goal`);
          break;
        }
        case "move": {
          const id = concept(change.concept);
          if (change.milestone === undefined && change.after === undefined) fail("A move says which milestone, or which concept it comes after.");
          const after = change.after ? concept(change.after) : change.after;
          const m = change.milestone !== undefined ? milestone(change.milestone) : after ? milestoneOf.get(after) : milestoneOf.get(id);
          if (after && m && milestoneOf.get(after) !== m) fail(`${q(titleOf(after))} isn't in ${q(mTitle(m))}.`);
          const from = milestoneOf.get(id);
          if (m && m !== from) {
            setMilestone(id, m);
            const mastered = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM concepts WHERE id = ? AND placed_at IS NOT NULL", id)!.n;
            if (!mastered) db.run("UPDATE milestones SET passed_at = NULL WHERE id = ? AND NOT EXISTS (SELECT 1 FROM mastery WHERE concept_id = ? AND mastered_at IS NOT NULL)", m, id);
          }
          place(id, m, after);
          lines.push(`Move ${q(titleOf(id))}${m && m !== from ? ` to ${q(mTitle(m))}` : ""}${after ? `, after ${q(titleOf(after))}` : after === null ? ", to the start of its milestone" : ""}`);
          break;
        }
        case "edit": {
          const id = concept(change.concept);
          const was = db.get<{ title: string; mastery_criteria: string; est_hours: number | null }>("SELECT title, mastery_criteria, est_hours FROM concepts WHERE id = ?", id)!;
          const said: string[] = [];
          if (change.title !== undefined && change.title.trim() !== was.title) {
            const title = checkText("A concept's title", change.title, 2, 120);
            rename(id, title);
            said.push(`Rename ${q(was.title)} to ${q(title)}`);
          }
          const title = titleOf(id);
          if (change.masteryCriteria !== undefined && change.masteryCriteria.trim() !== was.mastery_criteria) {
            const criteria = checkText("What mastering it means", change.masteryCriteria, 5, 500);
            db.run("UPDATE concepts SET mastery_criteria = ? WHERE id = ?", criteria, id);
            said.push(`${q(title)}: mastering it now means: ${criteria}`);
          }
          if (change.estHours !== undefined && change.estHours !== was.est_hours) {
            db.run("UPDATE concepts SET est_hours = ? WHERE id = ?", checkHours(change.estHours), id);
            said.push(`${q(title)}: about ${hours(change.estHours)}${was.est_hours ? ` (was ${hours(was.est_hours)})` : ""}`);
          }
          if (change.prereqs !== undefined) {
            setPrereqs(id, change.prereqs);
            const needs = db.all<{ title: string }>("SELECT c.title FROM prereqs p JOIN concepts c ON c.id = p.from_concept WHERE p.to_concept = ? ORDER BY c.position", id).map((r) => q(r.title));
            said.push(needs.length ? `${q(title)} now needs first: ${needs.join(", ")}` : `${q(title)} no longer needs anything first`);
          }
          if (!said.length) fail(`Nothing would change in ${q(was.title)}.`);
          lines.push(...said);
          break;
        }
        case "addMilestone": {
          if (mRefs.has(change.key) || milestones.includes(change.key)) fail(`The key ${q(change.key)} is already in use.`);
          const title = checkText("A milestone's title", change.title, 2, 120);
          const checkpoint = checkText("A milestone's checkpoint", change.checkpoint, 5, 600);
          const after = change.after ? milestone(change.after) : null;
          const id = randomUUID();
          db.run("INSERT INTO milestones (id, goal_id, title, checkpoint, position) VALUES (?, ?, ?, ?, ?)", id, goalId, title, checkpoint, milestones.length);
          if (change.after === null) milestones.unshift(id);
          else milestones.splice(after ? milestones.indexOf(after) + 1 : milestones.length, 0, id);
          mRefs.set(change.key, id);
          lines.push(`New milestone ${q(title)}`);
          break;
        }
        case "editMilestone": {
          const id = milestone(change.milestone);
          const was = db.get<{ title: string; checkpoint: string }>("SELECT title, checkpoint FROM milestones WHERE id = ?", id)!;
          const said: string[] = [];
          if (change.title !== undefined && change.title.trim() !== was.title) {
            const title = checkText("A milestone's title", change.title, 2, 120);
            db.run("UPDATE milestones SET title = ? WHERE id = ?", title, id);
            said.push(`Rename the milestone ${q(was.title)} to ${q(title)}`);
          }
          if (change.checkpoint !== undefined && change.checkpoint.trim() !== was.checkpoint) {
            const checkpoint = checkText("A milestone's checkpoint", change.checkpoint, 5, 600);
            db.run("UPDATE milestones SET checkpoint = ? WHERE id = ?", checkpoint, id);
            said.push(`${q(mTitle(id))}: its checkpoint is now: ${checkpoint}`);
          }
          if (!said.length) fail(`Nothing would change in the milestone ${q(was.title)}.`);
          lines.push(...said);
          break;
        }
        default:
          fail("That isn't a change a roadmap can have.");
      }
    });

    // The set as a whole. A milestone left with nothing in it goes; a new one must have been filled.
    const last = changes.length - 1;
    const whole = (message: string): never => {
      throw new RoadmapChangeError(last, message);
    };
    for (const m of [...milestones]) {
      if (order.some((c) => milestoneOf.get(c) === m)) continue;
      if ([...mRefs.values()].includes(m)) whole(`The new milestone ${q(mTitle(m))} has no concepts.`);
      // (Its checkpoint goes with it; what was graded there stays on the concepts.)
      lines.push(`Remove the milestone ${q(mTitle(m))}: nothing is left in it`);
      db.run("DELETE FROM milestones WHERE id = ?", m);
      milestones.splice(milestones.indexOf(m), 1);
    }
    // Order: milestone by milestone, and within one as placed. (A roadmap without milestones keeps its one list.)
    const final = milestones.length ? [...milestones.flatMap((m) => order.filter((c) => milestoneOf.get(c) === m)), ...order.filter((c) => !milestoneOf.has(c))] : order;
    final.forEach((id, i) => db.run("UPDATE concepts SET position = ? WHERE id = ?", i, id));
    milestones.forEach((id, i) => db.run("UPDATE milestones SET position = ? WHERE id = ?", i, id));
    const at = new Map(final.map((id, i) => [id, i]));
    for (const e of db.all<{ from_concept: string; to_concept: string }>("SELECT p.from_concept, p.to_concept FROM prereqs p JOIN concepts c ON c.id = p.to_concept WHERE c.goal_id = ?", goalId)) {
      if (at.get(e.from_concept)! > at.get(e.to_concept)!) whole(`${q(titleOf(e.to_concept))} would come before ${q(titleOf(e.from_concept))}, which it needs first.`);
    }

    // The plan's own record follows: it is what time fit, the plan file and a rebuild read.
    const keys = new Set(base.concepts.map((c) => c.key));
    const keyOf = new Map<string, string>();
    for (const id of final) {
      let key = draftOf.get(id)?.key ?? (newKey.get(id) ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+/, "").slice(0, 40);
      if (!key) key = "concept";
      if (!draftOf.has(id)) {
        for (let n = 2; keys.has(key); n++) key = `${key.replace(/-\d+$/, "")}-${n}`;
        keys.add(key);
      }
      keyOf.set(id, key);
    }
    const concepts = final.map((id) => {
      const row = db.get<{ title: string; kind: "knowledge" | "skill"; pack: string; mastery_criteria: string; est_hours: number | null }>("SELECT title, kind, pack, mastery_criteria, est_hours FROM concepts WHERE id = ?", id)!;
      const prereqs = db.all<{ from_concept: string }>("SELECT from_concept FROM prereqs WHERE to_concept = ?", id).map((r) => keyOf.get(r.from_concept)!);
      const old = draftOf.get(id);
      return { ...(old ?? {}), key: keyOf.get(id)!, title: row.title, kind: row.kind, pack: row.pack, masteryCriteria: row.mastery_criteria, estHours: row.est_hours ?? old?.estHours ?? 1, prereqs };
    });
    const draft = DraftSchema.safeParse({
      ...base,
      concepts,
      milestones: milestones.map((m) => {
        const row = db.get<{ title: string; checkpoint: string }>("SELECT title, checkpoint FROM milestones WHERE id = ?", m)!;
        return { title: row.title, checkpoint: row.checkpoint, conceptKeys: final.filter((c) => milestoneOf.get(c) === m).map((c) => keyOf.get(c)!) };
      }),
    });
    if (!draft.success) {
      const issue = draft.error.issues[0]!;
      whole(issue.path[0] === "concepts" && issue.path.length === 1 ? "A roadmap has between 3 and 60 concepts." : issue.path[0] === "milestones" && issue.path.length === 1 ? "A roadmap has between 1 and 16 milestones." : `The roadmap wouldn't be valid: ${issue.message}.`);
    }
    const problems = validateDraft(draft.data!);
    if (problems.length) whole(problems[0]!);
    // Marked as known: a milestone whose every required concept is now mastered or placed counts as passed,
    // as after the starting-point check, so what comes after it isn't held behind a checkpoint with nothing to test.
    if (changes.some((c) => c.op === "known")) {
      const after = new Map(store.concepts(goalId).map((c) => [c.id, c]));
      for (const m of store.milestones(goalId)) {
        const required = m.conceptIds.filter((c) => !after.get(c)?.optional);
        if (!m.passedAt && required.length && required.every((c) => after.get(c)?.status === "mastered")) db.run("UPDATE milestones SET passed_at = ? WHERE id = ?", now, m.id);
      }
    }
    if (opts.dryRun) throw new DryRun(lines);
    db.run("UPDATE plans SET body = ? WHERE id = ?", JSON.stringify({ ...plan.plan, draft: draft.data }), approved.id);
    // Additions proposed for a higher target were written for the roadmap as it was: they are asked for again.
    db.run("UPDATE plan_extensions SET status = 'discarded' WHERE goal_id = ? AND status = 'draft'", goalId);
    // A lesson prepared from the roadmap as it was isn't the next lesson any more.
    store.discardUnstartedSessions(goalId);
    store.addJournal(goalId, "plan", `Roadmap changed: ${lines.join("; ")}.`);
    return lines;
  };
  try {
    return db.tx(run);
  } catch (err) {
    if (err instanceof DryRun) return err.lines;
    throw err;
  }
}
