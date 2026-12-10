import { randomUUID } from "node:crypto";
import { StateError } from "./errors.ts";
import { changeRoadmap, type RoadmapChange } from "./roadmap-change.ts";
import { createEmptyCard, fsrs, Rating, type Card, type Grade } from "ts-fsrs";
import { orderedConcepts, type Draft } from "../planner/draft.ts";
import { StoredPlanSchema, type StoredPlan } from "../planner/planner.ts";
import { ExtensionSchema, mergeExtension, type Extension } from "../planner/extend.ts";
import { timeFit } from "../planner/timefit.ts";
import { Db } from "./db.ts";
import { packFor } from "../packs/registry.ts";
import { computeMastery, conceptStatus, itemWeight, MASTERED, stillHeld, type ConceptStatus, type Grader, type MasteryEstimate } from "./mastery.ts";

export type GoalKind = "competence" | "course" | "exam" | "skill" | "maintenance";
export type SelfEstimate = "new" | "some" | "rusty" | "comfortable";
export type TargetLevel = "familiar" | "working" | "proficient" | "expert";

export interface Slot {
  weekday: number;
  start: string;
  minutes: number;
}

/** SQL for the id of the learner the app is showing (D99): pages that look across goals look across that learner's. */
export const SHOWN_LEARNER = "(SELECT id FROM learners WHERE current = 1)";
/** SQL for the ids of the concepts of the learner the app is showing. */
export const SHOWN_CONCEPTS = `(SELECT c.id FROM concepts c JOIN goals g ON g.id = c.goal_id WHERE g.learner_id = ${SHOWN_LEARNER})`;

/** A school grade, kindergarten to 12 (D100). Null: no grade (an adult, or not said). */
export const GRADES = ["K", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"] as const;
export type SchoolGrade = (typeof GRADES)[number];

/** What a learner tells the app about themselves: who they are and when they can study. */
export interface Profile {
  name: string | null;
  language: string;
  timezone: string;
  slots: Slot[];
  grade?: SchoolGrade | null | undefined;
}

/** One of the people who learn with this app (D99): its owner, or a student they added. */
export interface Learner extends Profile {
  id: string;
  grade: SchoolGrade | null;
  /** The learner the app is showing. */
  current: boolean;
}

export interface GoalInput {
  kind: GoalKind;
  statement: string;
  why?: string | null | undefined;
  deadline?: string | null | undefined;
  weeklyHours: number;
  selfEstimate?: SelfEstimate | null | undefined;
  selfEstimateNote?: string | null | undefined;
  targetLevel: TargetLevel;
  targetNote?: string | null | undefined;
  mode: "relaxed" | "strict";
  integrity?: "feedback" | "no_outside_help" | undefined;
  language: string;
  /** Whose goal it is (D99). Left out: the learner being shown. */
  learnerId?: string | undefined;
  /** The grade this goal is taught at, when it isn't its learner's (D100). Null or left out: the learner's. */
  grade?: SchoolGrade | null | undefined;
}

/** Fields a learner can change after creating a goal. Kind is fixed: it changes what the goal means. */
/** (Nor whose it is: a goal doesn't change hands.) */
export type GoalPatch = Partial<Omit<GoalInput, "kind" | "language" | "learnerId">>;

const PATCH_COLUMNS: Record<keyof GoalPatch, string> = {
  statement: "statement",
  why: "why",
  deadline: "deadline",
  weeklyHours: "weekly_hours",
  selfEstimate: "self_estimate",
  selfEstimateNote: "self_estimate_note",
  targetLevel: "target_level",
  targetNote: "target_note",
  mode: "mode",
  integrity: "integrity",
  grade: "grade",
};

/** What a roadmap is planned from: once one is approved, changing these needs a new roadmap. */
const SCOPE_FIELDS = new Set<keyof GoalPatch>(["statement", "targetLevel", "targetNote", "selfEstimate", "selfEstimateNote"]);

const PATCH_LABELS: Record<keyof GoalPatch, string> = {
  statement: "goal",
  why: "why",
  deadline: "deadline",
  weeklyHours: "hours per week",
  selfEstimate: "starting point",
  selfEstimateNote: "starting point note",
  targetLevel: "target level",
  targetNote: "target note",
  mode: "mode",
  integrity: "graded-work setting",
  grade: "grade",
};

export interface Goal extends Required<Omit<GoalInput, "integrity" | "grade">> {
  /** The goal's own grade, if it has one (D100). */
  grade?: SchoolGrade | null;
  /** The grade it is taught at: its own, else its learner's; null when neither has one. Read by everything that writes for the learner. */
  audienceGrade?: SchoolGrade | null;
  id: string;
  slug: string;
  integrity: "feedback" | "no_outside_help";
  status: "active" | "paused" | "done" | "maintenance";
  createdAt: string;
  updatedAt: string;
  /** A research space (RS1): the goal owns its material, and its path is planned from it. */
  space?: boolean;
  /** How deeply the learner chose to understand a space's material. */
  depth?: "gist" | "conversational" | "working" | "expert" | null;
  /** A sub-goal (H2): the goal and the concept of it that this goal expands. */
  parentGoalId?: string | null;
  parentConceptId?: string | null;
  /** What the learner said this topic should cover, when they broke it down. */
  context?: string | null;
}

/** Sub-goals nest this deep below a top goal (D57). */
export const MAX_SUBGOAL_DEPTH = 3;

export interface ConceptInput {
  title: string;
  pack: string;
  masteryCriteria: string;
  kind?: "knowledge" | "skill";
  estHours?: number | null;
}

export interface ConceptView {
  id: string;
  title: string;
  kind: "knowledge" | "skill";
  pack: string;
  masteryCriteria: string;
  estHours: number | null;
  prereqs: string[];
  mastery: MasteryEstimate;
  /** Lessons finished on this concept. */
  lessons: number;
  status: ConceptStatus;
  openMisconceptions: string[];
  /** Placed out by the starting-point check (M6). */
  placed: boolean;
  /** Strict mode: locked until this earlier milestone's checkpoint is passed (M6). */
  gatedBy: string | null;
  /** A whole subject in itself (H3): not taught in this goal's sessions; it gets its own roadmap when reached. */
  big: boolean;
  /** The learner chose to study a big topic as one concept: lessons don't suggest breaking it down again. */
  oneConcept?: boolean;
  /** Broken down into its own roadmap (H2): studied there, and mastered when that roadmap is. */
  subgoal?: { slug: string; statement: string; planned: boolean; mastered: number; total: number; /** A goal of its own that covers this topic (D96), not a sub-goal made for it. */ shared?: boolean } | null;
  /**
   * The same concept as one in another goal (D93): studied there, not here. Its mastery, lessons
   * and status here are that concept's.
   */
  sameAs?: { conceptId: string; title: string; goalSlug: string; goalStatement: string } | null;
  /** Beyond the goal's target since it was lowered (G2b): kept and studiable, but not required. */
  optional: boolean;
}

export interface CardView {
  id: string;
  conceptId: string;
  front: string;
  back: string;
  due: string;
  reps: number;
  lapses: number;
}

export interface SourceView {
  id: number;
  kind: "syllabus" | "exam_spec" | "notes";
  title: string;
  text: string;
  createdAt: string;
}

/** Additions proposed for a higher target (G2), waiting for the learner's review. */
export interface ExtensionView {
  id: number;
  status: "draft" | "approved" | "discarded";
  targetLevel: TargetLevel;
  targetNote: string | null;
  extension: Extension;
  model: string;
  /** Hours the additions add, and the roadmap's time fit with them. */
  addedHours: number;
  timeFit: ReturnType<typeof timeFit>;
  createdAt: string;
}

export interface PlanView {
  id: number;
  status: "draft" | "approved" | "discarded";
  plan: StoredPlan;
  createdAt: string;
  approvedAt: string | null;
}

export interface MilestoneView {
  id: string;
  title: string;
  checkpoint: string;
  conceptIds: string[];
  /** Checkpoint passed, or every concept placed out (M6). */
  passedAt: string | null;
}

export interface ItemRow {
  id: string;
  conceptId: string;
  pack: string;
  type: string;
  body: unknown;
  difficulty: number;
  model: string | null;
  createdAt: string;
  attempts: AttemptRow[];
  /** Made for an assessment (M6). */
  assessmentId: string | null;
  /** That assessment is still open: exam rules apply (one answer, no feedback or solution yet). */
  examOpen: boolean;
}

export interface AttemptRow {
  id: number;
  kind: "answer" | "reveal";
  response: string | null;
  /** The steps written above the answer, in math and science (PW1): kept, not graded. */
  working: string | null;
  score: number;
  correct: boolean;
  feedback: string | null;
  /** Model that graded it (model-graded answers only). */
  model: string | null;
  ts: string;
  /** A second opinion, if the learner asked for one. Its score is already the attempt's score. */
  appeal: { reason: string | null; originalScore: number; feedback: string; model: string | null; ts: string } | null;
}

export type SessionStatus = "preparing" | "ready" | "active" | "done" | "discarded" | "failed";

export type QueueState = "waiting" | "building" | "ready" | "failed";

/** A lesson in the queue, with what the queue page shows of it (QU1). */
export interface QueueRow {
  id: string;
  goalId: string;
  goalSlug: string;
  goalStatement: string;
  learnerId: string;
  learnerName: string | null;
  conceptId: string;
  conceptTitle: string;
  context: string | null;
  position: number;
  state: QueueState;
  stage: string | null;
  message: string | null;
  sessionId: string | null;
  createdAt: string;
}

type QueueDbRow = {
  id: string;
  goal_id: string;
  concept_id: string;
  context: string | null;
  position: number;
  state: QueueState;
  stage: string | null;
  message: string | null;
  session_id: string | null;
  created_at: string;
  slug: string;
  statement: string;
  learner_id: string;
  learner_name: string | null;
  title: string;
};

const toQueueRow = (r: QueueDbRow): QueueRow => ({
  id: r.id,
  goalId: r.goal_id,
  goalSlug: r.slug,
  goalStatement: r.statement,
  learnerId: r.learner_id,
  learnerName: r.learner_name,
  conceptId: r.concept_id,
  conceptTitle: r.title,
  context: r.context,
  position: r.position,
  state: r.state,
  stage: r.stage,
  message: r.message,
  sessionId: r.session_id,
  createdAt: r.created_at,
});

export interface SessionRow {
  id: string;
  goalId: string;
  status: SessionStatus;
  inputsHash: string;
  blueprint: unknown;
  assets: unknown;
  progress: Record<string, unknown>;
  error: string | null;
  summary: unknown;
  createdAt: string;
  preparedAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
}

export interface JournalEntry {
  ts: string;
  kind: string;
  text: string;
}

/** A worksheet (D103): a named, ordered set of practice items of one goal. */
export interface WorksheetRow {
  id: string;
  goalId: string;
  /** Short, printed on the sheet. */
  code: string;
  title: string;
  /** How many problems were asked for. */
  asked: number | null;
  createdAt: string;
  itemIds: string[];
}

interface LearnerRow {
  id: string;
  name: string | null;
  language: string;
  timezone: string;
  grade: SchoolGrade | null;
  current: number;
}

/** Goals with the grade they are taught at (their own, else their learner's). */
const GOALS = "SELECT g.*, COALESCE(g.grade, l.grade) AS audience_grade FROM goals g JOIN learners l ON l.id = g.learner_id";

interface GoalRow {
  id: string;
  learner_id: string;
  grade: SchoolGrade | null;
  audience_grade: SchoolGrade | null;
  slug: string;
  kind: GoalKind;
  statement: string;
  why: string | null;
  deadline: string | null;
  weekly_hours: number;
  self_estimate: SelfEstimate | null;
  self_estimate_note: string | null;
  target_level: TargetLevel;
  target_note: string | null;
  mode: "relaxed" | "strict";
  integrity: "feedback" | "no_outside_help";
  language: string;
  status: Goal["status"];
  created_at: string;
  updated_at: string;
  parent_goal_id: string | null;
  parent_concept_id: string | null;
  context: string | null;
  space: number | null;
  depth: Goal["depth"];
}

const toGoal = (r: GoalRow): Goal => ({
  id: r.id,
  learnerId: r.learner_id,
  grade: r.grade,
  audienceGrade: r.audience_grade,
  slug: r.slug,
  kind: r.kind,
  statement: r.statement,
  why: r.why,
  deadline: r.deadline,
  weeklyHours: r.weekly_hours,
  selfEstimate: r.self_estimate,
  selfEstimateNote: r.self_estimate_note,
  targetLevel: r.target_level,
  targetNote: r.target_note,
  mode: r.mode,
  integrity: r.integrity,
  language: r.language,
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  parentGoalId: r.parent_goal_id ?? null,
  parentConceptId: r.parent_concept_id ?? null,
  context: r.context ?? null,
  space: !!r.space,
  // Chosen once; after that it is whatever the target says (Edit goal can change the target, so they can't disagree).
  depth: r.depth ? ({ familiar: "gist", working: "conversational", proficient: "working", expert: "expert" } as const)[r.target_level] : null,
});

// (In a file of its own so that modules this one loads can raise it.)
export { StateError };

/** URL- and filesystem-safe slug from a goal statement. */
export function slugify(text: string): string {
  const slug = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug || "goal";
}

/** Self-rated recall → evidence score (spaced-repetition reviews are self-graded). */
const RATING_SCORE: Record<Grade, number> = { [Rating.Again]: 0, [Rating.Hard]: 0.6, [Rating.Good]: 0.85, [Rating.Easy]: 1 };

/**
 * All learner state goes through this class. Mastery is recomputed here whenever evidence
 * changes, so callers can't write it directly.
 */
export class Store {
  readonly db: Db;
  readonly #now: () => Date;
  // Long-term scheduling only (WU1): reviews are the warm-up at the start of a lesson, not drills within one, so a card
  // isn't brought back the same day (FSRS's short-term learning steps): "Forgot" brings it back the next day, "Good"
  // a few days later.
  readonly #scheduler = fsrs({ enable_fuzz: false, enable_short_term: false });

  constructor(path: string, now: () => Date = () => new Date()) {
    this.db = new Db(path);
    this.#now = now;
  }

  close(): void {
    this.db.close();
  }

  private iso(): string {
    return this.#now().toISOString();
  }

  // ---------- profile ----------

  // Learners (D99): any number of them, one shown at a time (`current`). "The profile" is the
  // current learner's; code that works for a goal reads that goal's learner (`learnerOf`), since
  // work goes on in the background for learners the app isn't showing.

  #learner(row: LearnerRow): Learner {
    const slots = this.db.all<Slot>("SELECT weekday, start, minutes FROM slots WHERE learner_id = ? ORDER BY weekday, start", row.id);
    return { id: row.id, name: row.name, language: row.language, timezone: row.timezone, grade: row.grade, current: row.current === 1, slots };
  }

  /** Every learner, the first one added first. */
  listLearners(): Learner[] {
    return this.db.all<LearnerRow>("SELECT * FROM learners ORDER BY created_at, rowid").map((r) => this.#learner(r));
  }

  getLearner(id: string): Learner {
    const row = this.db.get<LearnerRow>("SELECT * FROM learners WHERE id = ?", id);
    if (!row) throw new StateError("not_found", "Learner not found.");
    return this.#learner(row);
  }

  /** The learner the app is showing, or null before anyone has been set up. */
  currentLearner(): Learner | null {
    const row = this.db.get<LearnerRow>("SELECT * FROM learners WHERE current = 1");
    return row ? this.#learner(row) : null;
  }

  /** The id of the learner the app is showing; refuses when nobody has been set up. */
  currentLearnerId(): string {
    const row = this.db.get<{ id: string }>("SELECT id FROM learners WHERE current = 1");
    if (!row) throw new StateError("conflict", "Set up a learner first.");
    return row.id;
  }

  /**
   * The learner being shown, for a goal made without naming one. The app asks for a profile before
   * a goal (`POST /api/goals`), so with nobody set up this is a script or a test working on the
   * store directly: the goal goes to a first learner made with defaults, as the workspace files
   * already assume when there is no profile.
   */
  #firstLearnerId(language: string): string {
    const current = this.db.get<{ id: string }>("SELECT id FROM learners WHERE current = 1");
    return current?.id ?? this.addLearner({ name: null, language, timezone: "UTC", slots: [] }).id;
  }

  /** The id of the learner a concept is studied by (its goal's learner). */
  learnerOfConcept(conceptId: string): string {
    const row = this.db.get<{ learner_id: string }>("SELECT g.learner_id FROM concepts c JOIN goals g ON g.id = c.goal_id WHERE c.id = ?", conceptId);
    if (!row) throw new StateError("not_found", "Concept not found.");
    return row.learner_id;
  }

  /** The learner a goal belongs to. */
  learnerOf(goalId: string): Learner {
    const row = this.db.get<{ learner_id: string }>("SELECT learner_id FROM goals WHERE id = ? OR slug = ?", goalId, goalId);
    if (!row) throw new StateError("not_found", "Goal not found.");
    return this.getLearner(row.learner_id);
  }

  /** Add a learner and show them. */
  addLearner(p: Profile): Learner {
    return this.db.tx(() => {
      const id = randomUUID();
      const now = this.iso();
      this.db.run("UPDATE learners SET current = 0 WHERE current = 1");
      this.db.run("INSERT INTO learners (id, name, language, timezone, grade, current, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)", id, p.name, p.language, p.timezone, p.grade ?? null, now, now);
      for (const s of p.slots) this.db.run("INSERT INTO slots (learner_id, weekday, start, minutes) VALUES (?, ?, ?, ?)", id, s.weekday, s.start, s.minutes);
      return this.getLearner(id);
    });
  }

  /** Change a learner's details and study times. */
  updateLearner(id: string, p: Profile): Learner {
    return this.db.tx(() => {
      this.getLearner(id);
      // The grade is kept when the caller doesn't speak of it (the study-times form before LR2, tests).
      this.db.run(
        `UPDATE learners SET name = ?, language = ?, timezone = ?, grade = ${p.grade === undefined ? "grade" : "?"}, updated_at = ? WHERE id = ?`,
        ...[p.name, p.language, p.timezone, ...(p.grade === undefined ? [] : [p.grade]), this.iso(), id],
      );
      this.db.run("DELETE FROM slots WHERE learner_id = ?", id);
      for (const s of p.slots) this.db.run("INSERT INTO slots (learner_id, weekday, start, minutes) VALUES (?, ?, ?, ?)", id, s.weekday, s.start, s.minutes);
      return this.getLearner(id);
    });
  }

  /** Show another learner. */
  switchLearner(id: string): Learner {
    return this.db.tx(() => {
      this.getLearner(id);
      this.db.run("UPDATE learners SET current = 0 WHERE current = 1");
      this.db.run("UPDATE learners SET current = 1 WHERE id = ?", id);
      return this.getLearner(id);
    });
  }

  /**
   * The time zone the shared monthly budget is counted in: the first learner's (whoever set the app
   * up), so the month doesn't move when another learner is shown.
   */
  budgetTimezone(): string {
    return this.db.get<{ timezone: string }>("SELECT timezone FROM learners ORDER BY created_at, rowid LIMIT 1")?.timezone ?? "UTC";
  }

  /** The current learner's profile (null before anyone has been set up). */
  getProfile(): Profile | null {
    return this.currentLearner();
  }

  /** Save the current learner's profile; the first save sets up the first learner. */
  saveProfile(p: Profile): Profile {
    const current = this.currentLearner();
    return current ? this.updateLearner(current.id, p) : this.addLearner(p);
  }

  // ---------- goals ----------

  createGoal(input: GoalInput): Goal {
    return this.db.tx(() => {
      const base = slugify(input.statement);
      let slug = base;
      for (let n = 2; this.db.get("SELECT 1 FROM goals WHERE slug = ?", slug); n++) slug = `${base}-${n}`;
      const id = randomUUID();
      const now = this.iso();
      this.db.run(
        `INSERT INTO goals (id, learner_id, slug, kind, statement, why, deadline, weekly_hours, self_estimate, self_estimate_note,
           target_level, target_note, mode, integrity, language, created_at, updated_at, grade)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        // The learner it is for: named (a goal made from another goal is that goal's learner's), else the one being shown.
        input.learnerId ?? this.#firstLearnerId(input.language),
        slug,
        input.kind,
        input.statement,
        input.why ?? null,
        input.deadline ?? null,
        input.weeklyHours,
        input.selfEstimate ?? null,
        input.selfEstimateNote ?? null,
        input.targetLevel,
        input.targetNote ?? null,
        input.mode,
        input.integrity ?? "feedback",
        input.language,
        now,
        now,
        input.grade ?? null,
      );
      this.addJournal(id, "goal", `Goal set: ${input.statement}`);
      return this.getGoal(id);
    });
  }

  getGoal(id: string): Goal {
    const row = this.db.get<GoalRow>(`${GOALS} WHERE g.id = ? OR g.slug = ?`, id, id);
    if (!row) throw new StateError("not_found", "Goal not found.");
    return toGoal(row);
  }

  /**
   * Edit a goal's settings; the slug (and so the workspace folder) never changes. The goal, target and starting point (SCOPE_FIELDS) are what its roadmap was
   * planned from: with an approved roadmap they change only together with a rebuild (`rebuild`, which
   * reopens it as a draft, as "Rebuild roadmap" does), and not at all once there's progress.
   */
  updateGoal(id: string, patch: GoalPatch, opts: { rebuild?: boolean } = {}): Goal {
    return this.db.tx(() => {
      const before = this.getGoal(id);
      const changed = (Object.keys(patch) as (keyof GoalPatch)[]).filter(
        (k) => patch[k] !== undefined && (patch[k] ?? null) !== ((before as unknown as Record<string, unknown>)[k] ?? null),
      );
      if (changed.length === 0) return before;
      const rescoped = changed.some((k) => SCOPE_FIELDS.has(k)) && !!this.db.get("SELECT 1 FROM concepts WHERE goal_id = ?", before.id);
      if (rescoped && this.hasProgress(before.id)) {
        throw new StateError(
          "conflict",
          "You've started this roadmap, so the goal, target and starting point it was planned for can't change. To learn something else, create a new goal.",
        );
      }
      if (rescoped && !opts.rebuild) {
        throw new StateError("conflict", "This roadmap was planned for the goal as it is: changing the goal, target or starting point means rebuilding it.");
      }
      const sets = changed.map((k) => `${PATCH_COLUMNS[k]} = ?`).join(", ");
      const values = changed.map((k) => (patch[k] ?? null) as string | number | null);
      this.db.run(`UPDATE goals SET ${sets}, updated_at = ? WHERE id = ?`, ...values, this.iso(), before.id);
      // The roadmaps made from this goal are taught at its grade (D100): they follow a change, unless one was given a grade of its own since.
      if (changed.includes("grade")) {
        for (const g of this.descendants(before.id)) {
          if ((g.grade ?? null) === (before.grade ?? null)) this.db.run("UPDATE goals SET grade = ?, updated_at = ? WHERE id = ?", patch.grade ?? null, this.iso(), g.id);
        }
      }
      const after = this.getGoal(before.id);
      const describe = (k: keyof GoalPatch) => {
        if (k === "weeklyHours") return `hours per week ${before.weeklyHours} → ${after.weeklyHours}`;
        if (k === "deadline") return `deadline ${before.deadline ?? "none"} → ${after.deadline ?? "none"}`;
        if (k === "mode") return `mode ${before.mode} → ${after.mode}`;
        return PATCH_LABELS[k];
      };
      this.addJournal(before.id, "goal", `Goal updated: ${changed.map(describe).join("; ")}.`);
      if (rescoped) this.reopenPlan(before.id);
      return after;
    });
  }

  /** Delete a goal and everything recorded under it. The caller handles workspace files. */
  deleteGoal(id: string): Goal {
    return this.db.tx(() => {
      const goal = this.getGoal(id);
      // Other goals may study some of their concepts here (D93): what is recorded on those goes back to them first.
      for (const g of [goal, ...this.descendants(goal.id)]) this.releaseSameAs(g.id);
      this.db.run("DELETE FROM goals WHERE id = ?", goal.id);
      return goal;
    });
  }

  // ---------- sub-goals (H2) ----------

  /** A topic studied in a roadmap of its own: a sub-goal made for it, or a goal the learner already had that covers it (D96). */
  hasOwnRoadmap(conceptId: string): boolean {
    return !!this.db.get("SELECT 1 FROM goals WHERE parent_concept_id = ? UNION ALL SELECT 1 FROM concepts WHERE id = ? AND covered_by IS NOT NULL", conceptId, conceptId);
  }

  /** The goals a goal's progress rests on: its topics' sub-goals and the goals that cover its topics, and theirs in turn. */
  private restsOn(goalId: string, seen = new Set<string>()): Set<string> {
    for (const r of this.db.all<{ id: string }>(
      "SELECT id FROM goals WHERE parent_goal_id = ? UNION SELECT covered_by AS id FROM concepts WHERE goal_id = ? AND covered_by IS NOT NULL",
      goalId,
      goalId,
    )) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      this.restsOn(r.id, seen);
    }
    return seen;
  }

  /**
   * Goals that could cover a topic (D96): the learner's other goals with a roadmap, outside the
   * topic's own family, that don't themselves rest on that family (no circles), and aren't research
   * spaces. `fit` marks those that look like the same subject, judged by what is in them, not only
   * by their names: the topic (its title, what mastering it means, what the learner said it should
   * cover) is compared with the goal's name and the titles of its concepts. A goal fits when its
   * name and the topic's say the same thing, when everything the topic is called is in the goal, or
   * when half or more of the topic's words are. `matches` are the goal's concepts that share words
   * with the topic: what the learner is shown as the reason. By code, free; a hint for the learner, who decides.
   */
  coverCandidates(conceptId: string): { slug: string; statement: string; mastered: number; total: number; fit: boolean; matches: string[] }[] {
    const c = this.db.get<{ goal_id: string; title: string; mastery_criteria: string }>("SELECT goal_id, title, mastery_criteria FROM concepts WHERE id = ?", conceptId);
    if (!c) throw new StateError("not_found", "Concept not found.");
    const mine = this.family(c.goal_id);
    const context = this.db.get<{ context: string | null }>("SELECT context FROM goals WHERE parent_concept_id = ?", conceptId)?.context ?? "";
    const LITTLE = new Set(
      "a an the of to and or for in on with at by from as is are it its this that i my me you your want learn learning understand understanding become be get study basics basic introduction intro review how what why when about level can able using use them each one two more most well enough simple short first key main idea ideas concept concepts topic topics part know knows explain explains solve solves compute computes apply applies given problem problems question questions words own".split(" "),
    );
    // (Accents aside, and a plural's s: "matrices" and "matrix" still differ, which the tutor's own check is for.)
    const words = (s: string) => new Set(s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !LITTLE.has(w)).map((w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w)));
    const called = words(c.title);
    const topic = words(`${c.title} ${c.mastery_criteria} ${context}`);
    const out = [];
    for (const g of this.db.all<{ id: string; slug: string; statement: string; space: number | null }>("SELECT id, slug, statement, space FROM goals WHERE id != ? AND learner_id = (SELECT learner_id FROM goals WHERE id = ?) ORDER BY created_at DESC", c.goal_id, c.goal_id)) {
      if (g.space || this.family(g.id) === mine) continue;
      if ([...this.restsOn(g.id)].some((x) => this.family(x) === mine)) continue;
      const concepts = this.concepts(g.id);
      const required = concepts.filter((x) => !x.optional);
      if (!required.length) continue;
      const name = words(g.statement);
      const inside = new Set(name);
      // The goal's concepts that share words with the topic, the ones sharing most first.
      const shared = [];
      for (const x of concepts) {
        const w = words(x.title);
        for (const v of w) inside.add(v);
        const n = [...w].filter((v) => topic.has(v)).length;
        if (n) shared.push({ title: x.title, n: n + [...w].filter((v) => called.has(v)).length });
      }
      const [small, big] = called.size <= name.size ? [called, name] : [name, called];
      const sameName = small.size > 0 && [...small].every((w) => big.has(w));
      const hit = [...topic].filter((w) => inside.has(w)).length;
      const overlap = topic.size ? hit / topic.size : 0;
      const fit = sameName || (called.size > 0 && [...called].every((w) => inside.has(w))) || (hit >= 2 && overlap >= 0.5);
      out.push({ slug: g.slug, statement: g.statement, mastered: required.filter((x) => x.status === "mastered").length, total: required.length, fit, matches: shared.sort((a, b) => b.n - a.n).slice(0, 3).map((x) => x.title), score: (sameName ? 1 : 0) + overlap });
    }
    return out.sort((a, b) => Number(b.fit) - Number(a.fit) || b.score - a.score).map(({ score: _score, ...g }) => g);
  }

  /**
   * A topic is covered by a goal the learner already has (D96): it is studied there, in that goal's
   * roadmap, and counts here when that roadmap is mastered. That goal stays its own (it isn't moved
   * under this one, and can cover topics of other goals too). A sub-goal that was made for the topic
   * and has no roadmap yet is removed (returned, for its folder); one with a roadmap is in the way.
   */
  coverWith(conceptId: string, goalSlug: string): { goalId: string; removed: Goal | null } {
    return this.db.tx(() => {
      const c = this.db.get<{ id: string; goal_id: string; title: string; same_as: string | null; covered_by: string | null }>("SELECT id, goal_id, title, same_as, covered_by FROM concepts WHERE id = ?", conceptId);
      if (!c) throw new StateError("not_found", "Concept not found.");
      const target = this.getGoal(goalSlug);
      if (!this.coverCandidates(conceptId).some((g) => g.slug === target.slug)) {
        throw new StateError("invalid", "That goal can't cover this topic: it needs a roadmap of its own, outside this goal and the goals it rests on.");
      }
      if (c.same_as) throw new StateError("conflict", "This concept is studied in another goal already.");
      // (Work recorded on the topic itself stays with it, as when a topic is given a roadmap of its own.)
      if (this.concepts(c.goal_id).find((x) => x.id === c.id)?.status === "mastered") throw new StateError("conflict", "You've already mastered this topic here.");
      const sub = this.db.get<{ id: string }>("SELECT id FROM goals WHERE parent_concept_id = ?", c.id);
      let removed: Goal | null = null;
      if (sub) {
        if (this.db.get("SELECT 1 FROM concepts WHERE goal_id = ?", sub.id)) throw new StateError("conflict", "This topic already has a roadmap of its own. Start that roadmap over first.");
        removed = this.deleteGoal(sub.id);
      }
      this.db.run("UPDATE concepts SET covered_by = ? WHERE id = ?", target.id, c.id);
      this.addJournal(c.goal_id, "plan", `"${c.title}" is covered by your goal "${target.statement}": it is studied there, and counts here when that roadmap is mastered.`);
      this.addJournal(target.id, "plan", `This goal now also covers "${c.title}" in "${this.getGoal(c.goal_id).statement}".`);
      return { goalId: c.goal_id, removed };
    });
  }

  /** The topic is no longer covered by another goal: it is a topic of this roadmap again, to be planned or studied here. */
  uncover(conceptId: string): { goalId: string } {
    const c = this.db.get<{ goal_id: string; title: string; covered_by: string | null }>("SELECT goal_id, title, covered_by FROM concepts WHERE id = ?", conceptId);
    if (!c) throw new StateError("not_found", "Concept not found.");
    if (!c.covered_by) throw new StateError("conflict", "This topic isn't covered by another goal.");
    this.db.run("UPDATE concepts SET covered_by = NULL WHERE id = ?", conceptId);
    this.addJournal(c.goal_id, "plan", `"${c.title}" is a topic of this roadmap again, not covered by another goal.`);
    return { goalId: c.goal_id };
  }

  /** The topics, in other goals, that this goal covers (D96). */
  covers(goalId: string): { goalSlug: string; goalStatement: string; conceptTitle: string }[] {
    return this.db.all("SELECT g.slug AS goalSlug, g.statement AS goalStatement, c.title AS conceptTitle FROM concepts c JOIN goals g ON g.id = c.goal_id WHERE c.covered_by = ? ORDER BY g.created_at", goalId);
  }

  /** The goals above this one, top goal first. */
  ancestors(goalId: string): Goal[] {
    const out: Goal[] = [];
    let g = this.getGoal(goalId);
    while (g.parentGoalId && out.length < 10) {
      g = this.getGoal(g.parentGoalId);
      out.unshift(g);
    }
    return out;
  }

  /** Every goal below this one, at any depth. */
  descendants(goalId: string): Goal[] {
    const out: Goal[] = [];
    const walk = (id: string) => {
      for (const r of this.db.all<GoalRow>(`${GOALS} WHERE g.parent_goal_id = ? ORDER BY g.created_at`, id)) {
        out.push(toGoal(r));
        walk(r.id);
      }
    };
    walk(goalId);
    return out;
  }

  /**
   * Break a concept down into its own roadmap: a sub-goal named after the concept, inheriting the
   * parent's settings (mode, integrity, language, target, hours). Its roadmap is planned on its own
   * page, with the parent's context; nothing in the parent changes except where the concept is studied.
   */
  createSubgoal(conceptId: string, context: string | null): Goal {
    return this.db.tx(() => {
      const { goal: parent, concept } = this.conceptWithGoal(conceptId);
      if (this.hasOwnRoadmap(conceptId)) throw new StateError("conflict", "This concept already has its own roadmap.");
      this.notShared(conceptId, "get its own roadmap");
      // Its progress would be replaced by an empty roadmap's, and what builds on it would lock again.
      if (concept.status === "mastered") throw new StateError("conflict", "You've mastered this concept: it doesn't need its own roadmap.");
      if (this.ancestors(parent.id).length + 1 > MAX_SUBGOAL_DEPTH) {
        throw new StateError("conflict", `Roadmaps nest ${MAX_SUBGOAL_DEPTH} levels deep at most. Study this one in lessons.`);
      }
      const goal = this.createGoal({
        kind: parent.kind === "maintenance" ? "maintenance" : parent.kind === "skill" ? "skill" : "competence",
        learnerId: parent.learnerId,
        grade: parent.grade ?? null,
        statement: concept.title,
        why: `Part of "${parent.statement}".`,
        deadline: null, // time is the top goal's (D57)
        weeklyHours: parent.weeklyHours,
        selfEstimate: null,
        targetLevel: parent.targetLevel,
        targetNote: concept.masteryCriteria.slice(0, 500),
        mode: parent.mode,
        integrity: parent.integrity,
        language: parent.language,
      });
      this.db.run("UPDATE goals SET parent_goal_id = ?, parent_concept_id = ?, context = ? WHERE id = ?", parent.id, conceptId, context?.trim() || null, goal.id);
      this.addJournal(parent.id, "plan", `"${concept.title}" now has its own roadmap.`);
      return this.getGoal(goal.id);
    });
  }

  /** The goals of the learner being shown (none before anyone is set up). */
  listGoals(): Goal[] {
    return this.db.all<GoalRow>(`${GOALS} WHERE g.learner_id = (SELECT id FROM learners WHERE current = 1) ORDER BY g.created_at`).map(toGoal);
  }

  /** One learner's goals. */
  goalsOf(learnerId: string): Goal[] {
    return this.db.all<GoalRow>(`${GOALS} WHERE g.learner_id = ? ORDER BY g.created_at`, learnerId).map(toGoal);
  }

  /** Every learner's goals: for work that goes on whoever is being shown (preparing lessons, reminders, upkeep). */
  allGoals(): Goal[] {
    return this.db.all<GoalRow>(`${GOALS} ORDER BY g.created_at`).map(toGoal);
  }

  // ---------- concepts & prerequisites ----------

  addConcept(goalId: string, c: ConceptInput): string {
    this.getGoal(goalId);
    const id = randomUUID();
    const position = this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM concepts WHERE goal_id = ?", goalId)!.n;
    try {
      this.db.run(
        "INSERT INTO concepts (id, goal_id, title, kind, pack, mastery_criteria, est_hours, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        goalId,
        c.title,
        c.kind ?? "knowledge",
        c.pack,
        c.masteryCriteria,
        c.estHours ?? null,
        position,
      );
    } catch (err) {
      if (String(err).includes("UNIQUE")) throw new StateError("conflict", `Concept "${c.title}" already exists in this goal.`);
      throw err;
    }
    this.db.run("INSERT INTO mastery (concept_id, estimate, confidence, evidence_count, updated_at) VALUES (?, NULL, 0, 0, ?)", id, this.iso());
    return id;
  }

  /** Record that `prereq` must be mastered before `concept`. Rejects edges that would make a cycle. */
  addPrereq(prereq: string, concept: string): void {
    if (prereq === concept) throw new StateError("invalid", "A concept can't be its own prerequisite.");
    const goals = this.db.all<{ goal_id: string }>("SELECT DISTINCT goal_id FROM concepts WHERE id IN (?, ?)", prereq, concept);
    if (goals.length !== 1 || this.db.all("SELECT 1 FROM concepts WHERE id IN (?, ?)", prereq, concept).length !== 2) {
      throw new StateError("invalid", "Both concepts must exist in the same goal.");
    }
    if (this.reaches(concept, prereq)) {
      throw new StateError("invalid", "That prerequisite would create a cycle.");
    }
    this.db.run("INSERT OR IGNORE INTO prereqs (from_concept, to_concept) VALUES (?, ?)", prereq, concept);
  }

  /** Is `target` reachable from `start` by following prerequisite → dependent edges? */
  private reaches(start: string, target: string): boolean {
    const seen = new Set<string>();
    const stack = [start];
    while (stack.length) {
      const node = stack.pop()!;
      if (node === target) return true;
      if (seen.has(node)) continue;
      seen.add(node);
      for (const r of this.db.all<{ to_concept: string }>("SELECT to_concept FROM prereqs WHERE from_concept = ?", node)) {
        stack.push(r.to_concept);
      }
    }
    return false;
  }

  /** Concepts in a valid learning order (prerequisites first; ties by creation order). */
  concepts(goalId: string): ConceptView[] {
    const rows = this.db.all<{
      id: string;
      title: string;
      kind: "knowledge" | "skill";
      pack: string;
      mastery_criteria: string;
      est_hours: number | null;
      position: number;
      estimate: number | null;
      confidence: number | null;
      evidence_count: number | null;
    }>(
      `SELECT c.*, m.estimate, m.confidence, m.evidence_count, m.mastered_at FROM concepts c
       LEFT JOIN mastery m ON m.concept_id = c.id WHERE c.goal_id = ? ORDER BY c.position`,
      goalId,
    );
    const edges = this.db.all<{ from_concept: string; to_concept: string }>(
      `SELECT p.from_concept, p.to_concept FROM prereqs p JOIN concepts c ON c.id = p.to_concept WHERE c.goal_id = ?`,
      goalId,
    );
    const misconceptions = this.db.all<{ concept_id: string; description: string }>(
      `SELECT mi.concept_id, mi.description FROM misconceptions mi JOIN concepts c ON c.id = mi.concept_id
       WHERE c.goal_id = ? AND mi.status = 'open' ORDER BY mi.created_at`,
      goalId,
    );

    // Lessons finished on each concept: progress the roadmap can show before the concept is mastered.
    const lessonsOf = new Map(
      this.db
        .all<{ concept: string | null; n: number }>("SELECT json_extract(blueprint, '$.focus.conceptId') AS concept, COUNT(*) AS n FROM sessions WHERE goal_id = ? AND status = 'done' GROUP BY concept", goalId)
        .map((r) => [r.concept, r.n]),
    );
    const prereqsOf = new Map<string, string[]>(rows.map((r) => [r.id, []]));
    for (const e of edges) prereqsOf.get(e.to_concept)?.push(e.from_concept);

    const mastery = new Map<string, MasteryEstimate>(
      rows.map((r) => [r.id, { estimate: r.estimate, confidence: r.confidence ?? 0, evidenceCount: r.evidence_count ?? 0, ...((r as unknown as { mastered_at: string | null }).mastered_at ? { held: true } : {}) }]),
    );
    const statusOf = new Map<string, ConceptStatus>();
    const placed = new Set(rows.filter((r) => (r as unknown as { placed_at: string | null }).placed_at).map((r) => r.id));
    // Concepts that are the same as one in another goal (D93): where that one stands is where these stand.
    // (Read directly, not through `concepts()` of the other goal: two goals may each point at the other.)
    const sameOf = new Map<string, NonNullable<ConceptView["sameAs"]>>();
    for (const o of this.db.all<{ here: string; id: string; title: string; slug: string; statement: string; placed_at: string | null; estimate: number | null; confidence: number | null; evidence_count: number | null; mastered_at: string | null; lessons: number }>(
      `SELECT c.id AS here, o.id, o.title, g.slug, g.statement, o.placed_at, m.estimate, m.confidence, m.evidence_count, m.mastered_at,
         (SELECT COUNT(*) FROM sessions s WHERE s.goal_id = o.goal_id AND s.status = 'done' AND json_extract(s.blueprint, '$.focus.conceptId') = o.id) AS lessons
       FROM concepts c JOIN concepts o ON o.id = c.same_as JOIN goals g ON g.id = o.goal_id LEFT JOIN mastery m ON m.concept_id = o.id WHERE c.goal_id = ?`,
      goalId,
    )) {
      sameOf.set(o.here, { conceptId: o.id, title: o.title, goalSlug: o.slug, goalStatement: o.statement });
      mastery.set(o.here, { estimate: o.estimate, confidence: o.confidence ?? 0, evidenceCount: o.evidence_count ?? 0, ...(o.mastered_at ? { held: true } : {}) });
      // Placed out in either goal counts (until confident evidence says otherwise, as for any placement).
      if (o.placed_at) placed.add(o.here);
      lessonsOf.set(o.here, o.lessons);
    }
    // Concepts broken down into sub-goals (H2): their progress is the sub-goal's required concepts.
    const subOf = new Map<string, NonNullable<ConceptView["subgoal"]>>();
    for (const g of this.db.all<{ id: string; slug: string; statement: string; parent_concept_id: string }>(
      "SELECT id, slug, statement, parent_concept_id FROM goals WHERE parent_goal_id = ? AND parent_concept_id IS NOT NULL",
      goalId,
    )) {
      const required = this.concepts(g.id).filter((c) => !c.optional);
      subOf.set(g.parent_concept_id, { slug: g.slug, statement: g.statement, planned: required.length > 0, mastered: required.filter((c) => c.status === "mastered").length, total: required.length });
    }
    // Topics covered by a goal the learner already has (D96): the same, but that goal is its own, and may cover topics elsewhere too.
    for (const r of this.db.all<{ id: string; goal: string; slug: string; statement: string }>(
      "SELECT c.id, g.id AS goal, g.slug, g.statement FROM concepts c JOIN goals g ON g.id = c.covered_by WHERE c.goal_id = ?",
      goalId,
    )) {
      const required = this.concepts(r.goal).filter((c) => !c.optional);
      subOf.set(r.id, { slug: r.slug, statement: r.statement, planned: required.length > 0, mastered: required.filter((c) => c.status === "mastered").length, total: required.length, shared: true });
    }
    const subMastered = (id: string) => {
      const sub = subOf.get(id)!;
      return sub.total > 0 && sub.mastered === sub.total;
    };
    const isMastered = (id: string) => (subOf.has(id) ? subMastered(id) : conceptStatus(mastery.get(id), true, placed.has(id)) === "mastered");

    // Strict mode (DESIGN §10): a milestone's concepts wait for every earlier checkpoint to be passed.
    const goal = this.getGoal(goalId);
    const gateOf = new Map<string, string>();
    if (goal.mode === "strict") {
      const ms = this.db.all<{ id: string; title: string; passed_at: string | null }>("SELECT id, title, passed_at FROM milestones WHERE goal_id = ? ORDER BY position", goalId);
      const byId = new Map(rows.map((r) => [r.id, r]));
      const packOf = new Map(rows.filter((r) => !(r as unknown as { optional: number }).optional).map((r) => [r.id, { pack: r.pack, kind: r.kind }]));
      let blocking: string | null = null;
      const earlier = new Set<string>();
      for (const m of ms) {
        const members = this.db.all<{ concept_id: string }>("SELECT concept_id FROM milestone_concepts WHERE milestone_id = ?", m.id).map((r) => r.concept_id);
        // A concept also in the blocking (or an earlier) milestone isn't gated by it.
        if (blocking) for (const c of members) if (!earlier.has(c)) gateOf.set(c, blocking);
        for (const c of members) earlier.add(c);
        // A milestone with nothing required that can be tested has no checkpoint to pass: it never blocks.
        // Topics with their own roadmap (or waiting for one) aren't in the checkpoint: they hold the
        // milestone only until they're mastered there, so one made of such topics can't lock the rest forever.
        // Nor are concepts studied in another goal (D93).
        const apart = (c: string) => subOf.has(c) || sameOf.has(c) || !!(byId.get(c) as unknown as { big: number } | undefined)?.big;
        const checkpoint = members.some((c) => packOf.has(c) && packFor(packOf.get(c)!) && !apart(c));
        const waiting = members.some((c) => packOf.has(c) && apart(c) && !isMastered(c));
        if (!m.passed_at && !blocking && (checkpoint || waiting)) blocking = m.title;
      }
    }

    // Kahn's algorithm, picking the earliest-created ready concept each step.
    const indegree = new Map(rows.map((r) => [r.id, prereqsOf.get(r.id)!.length]));
    const order: typeof rows = [];
    const remaining = [...rows];
    while (remaining.length) {
      const i = remaining.findIndex((r) => indegree.get(r.id) === 0);
      const next = remaining.splice(i === -1 ? 0 : i, 1)[0]!;
      order.push(next);
      for (const e of edges) if (e.from_concept === next.id) indegree.set(e.to_concept, (indegree.get(e.to_concept) ?? 1) - 1);
    }

    return order.map((r) => {
      const prereqs = prereqsOf.get(r.id)!;
      let status = conceptStatus(mastery.get(r.id), prereqs.every(isMastered), placed.has(r.id));
      const sub = subOf.get(r.id);
      // A broken-down concept: mastered when its roadmap is; in progress once that has any mastery; else as its prerequisites allow.
      if (sub) status = subMastered(r.id) ? "mastered" : sub.mastered > 0 ? "in_progress" : prereqs.every(isMastered) ? "ready" : "locked";
      const gatedBy = status === "ready" ? (gateOf.get(r.id) ?? null) : null;
      if (gatedBy) status = "locked";
      statusOf.set(r.id, status);
      return {
        id: r.id,
        title: r.title,
        kind: r.kind,
        pack: r.pack,
        masteryCriteria: r.mastery_criteria,
        estHours: r.est_hours,
        prereqs,
        mastery: mastery.get(r.id)!,
        lessons: lessonsOf.get(r.id) ?? 0,
        status,
        openMisconceptions: misconceptions.filter((m) => m.concept_id === r.id).map((m) => m.description),
        placed: placed.has(r.id),
        gatedBy,
        optional: !!(r as unknown as { optional: number }).optional,
        big: (r as unknown as { big: number }).big === 1,
        ...((r as unknown as { big: number }).big === -1 ? { oneConcept: true } : {}),
        ...(sub ? { subgoal: sub } : {}),
        ...(sameOf.has(r.id) ? { sameAs: sameOf.get(r.id)! } : {}),
      };
    });
  }

  // ---------- the same concept in two goals (D93) ----------

  /** The concept a concept is studied as: itself, or the concept of another goal it is the same as. What is done on it is recorded there. */
  studiedAs(conceptId: string): string {
    return this.db.get<{ same_as: string | null }>("SELECT same_as FROM concepts WHERE id = ?", conceptId)?.same_as ?? conceptId;
  }

  /** Refuse to give a concept a roadmap of its own (or make it a big topic) while it is shared between goals. */
  private notShared(conceptId: string, what: string): void {
    if (this.db.get("SELECT 1 FROM concepts WHERE id = ? AND same_as IS NOT NULL", conceptId)) throw new StateError("conflict", `This concept is studied in another goal: it can't ${what} here. Choose "Study it here instead" first.`);
    if (this.db.get("SELECT 1 FROM concepts WHERE same_as = ?", conceptId)) throw new StateError("conflict", `Another goal studies this concept here, as one concept: it can't ${what}.`);
  }

  /**
   * A goal's concepts are about to go (the goal deleted, its roadmap started over). Where another
   * goal studies one of them, what is recorded on it is handed to that goal's concept, which is its
   * own again; any further goal that shared it follows that one. Nothing done is lost with the goal.
   */
  private releaseSameAs(goalId: string): void {
    for (const t of this.db.all<{ id: string }>("SELECT DISTINCT o.id FROM concepts o JOIN concepts c ON c.same_as = o.id WHERE o.goal_id = ?", goalId)) {
      const followers = this.db.all<{ id: string; goal_id: string }>("SELECT id, goal_id FROM concepts WHERE same_as = ? ORDER BY rowid", t.id).filter((f) => f.goal_id !== goalId);
      const heir = followers[0];
      if (!heir) continue;
      this.moveWork(t.id, heir.id);
      this.db.run("UPDATE concepts SET same_as = NULL WHERE id = ?", heir.id);
      // The rest follow the heir, except one in the heir's own family, which is its own again.
      for (const f of followers.slice(1)) this.db.run("UPDATE concepts SET same_as = ? WHERE id = ?", this.family(f.goal_id) === this.family(heir.goal_id) ? null : heir.id, f.id);
      this.recomputeMastery(heir.id);
    }
  }

  /** A goal's family: the top goal above it (itself, for a top goal). A goal, the goals above it and its topics' roadmaps are one plan. */
  private family(goalId: string): string {
    return this.ancestors(goalId)[0]?.id ?? goalId;
  }

  /**
   * Everything recorded on one concept becomes another's: graded work, flashcards, misunderstandings
   * (one noted on both, once), and what was earned by it: a placement out of it, and having been mastered.
   */
  private moveWork(from: string, to: string): void {
    this.db.run("UPDATE concepts SET placed_at = COALESCE(placed_at, (SELECT placed_at FROM concepts WHERE id = ?)) WHERE id = ?", from, to);
    const held = this.db.get<{ mastered_at: string | null }>("SELECT mastered_at FROM mastery WHERE concept_id = ?", from)?.mastered_at;
    if (held) {
      // Kept on the receiving concept's row, so the recomputation that follows still sees it was mastered.
      this.db.run(
        `INSERT INTO mastery (concept_id, estimate, confidence, evidence_count, updated_at, mastered_at) VALUES (?, NULL, 0, 0, ?, ?)
         ON CONFLICT (concept_id) DO UPDATE SET mastered_at = COALESCE(mastery.mastered_at, excluded.mastered_at)`,
        to, this.iso(), held,
      );
    }
    this.db.run("UPDATE evidence SET concept_id = ? WHERE concept_id = ?", to, from);
    this.db.run("UPDATE cards SET concept_id = ? WHERE concept_id = ?", to, from);
    this.db.run("DELETE FROM misconceptions WHERE concept_id = ? AND status = 'open' AND description IN (SELECT description FROM misconceptions WHERE concept_id = ? AND status = 'open')", from, to);
    this.db.run("UPDATE misconceptions SET concept_id = ? WHERE concept_id = ?", to, from);
    this.db.run("DELETE FROM mastery WHERE concept_id = ?", from);
  }

  /**
   * Concepts of the learner's other goals that one of this goal's could be the same as: each goal's
   * own concepts (not ones that are themselves studied elsewhere, nor broken down or big), newest goal first.
   */
  sameAsCandidates(goalId: string): { goal: { slug: string; statement: string }; concepts: { id: string; title: string; status: ConceptStatus; estimate: number | null }[] }[] {
    const out = [];
    const mine = this.family(goalId);
    for (const g of this.db.all<{ id: string; slug: string; statement: string }>("SELECT id, slug, statement FROM goals WHERE id != ? AND learner_id = (SELECT learner_id FROM goals WHERE id = ?) ORDER BY created_at DESC", goalId, goalId)) {
      // Not the goals above this one or its topics' roadmaps: they are one plan, whose parts already depend on each other.
      if (this.family(g.id) === mine) continue;
      const concepts = this.concepts(g.id).filter((c) => !c.sameAs && !c.subgoal && !c.big).map((c) => ({ id: c.id, title: c.title, status: c.status, estimate: c.mastery.estimate }));
      if (concepts.length) out.push({ goal: { slug: g.slug, statement: g.statement }, concepts });
    }
    return out;
  }

  /**
   * This concept is the same as one in another goal: from now on it is studied there. What was done
   * on it here goes with it (graded work, flashcards, open misunderstandings), so nothing is lost and
   * the other concept's score reflects all of it. Concepts that were the same as this one follow.
   */
  linkSameAs(conceptId: string, otherId: string): { goalId: string; otherGoalId: string } {
    return this.db.tx(() => {
      const here = this.db.get<{ id: string; goal_id: string; title: string; big: number }>("SELECT id, goal_id, title, big FROM concepts WHERE id = ?", conceptId);
      const find = (id: string) => this.db.get<{ id: string; goal_id: string; title: string; same_as: string | null; big: number }>("SELECT id, goal_id, title, same_as, big FROM concepts WHERE id = ?", id);
      let other = find(otherId);
      // One that is itself studied elsewhere stands for the concept it points to.
      if (other?.same_as) other = find(other.same_as);
      if (!here || !other) throw new StateError("not_found", "Concept not found.");
      if (here.goal_id === other.goal_id) throw new StateError("invalid", "Those are two concepts of the same goal.");
      // One learner's work never stands for another's (D99).
      if (this.learnerOfConcept(here.id) !== this.learnerOfConcept(other.id)) throw new StateError("not_found", "Concept not found.");
      if (here.big === 1 || other.big === 1) throw new StateError("conflict", "A big topic has its own roadmap: it can't stand for a concept of another goal.");
      if (this.hasOwnRoadmap(here.id) || this.hasOwnRoadmap(other.id)) throw new StateError("conflict", "A concept with its own roadmap can't be shared this way.");
      // One goal's family (a goal, the goals above it and its topics' roadmaps) is one plan: its concepts depend on each other already.
      if (this.family(here.goal_id) === this.family(other.goal_id)) throw new StateError("invalid", "Those two concepts are in the same goal's roadmaps: it is for a concept that two separate goals both teach.");
      // A lesson under way on it would go on recording here.
      if (this.db.get("SELECT 1 FROM sessions WHERE goal_id = ? AND status = 'active' AND json_extract(blueprint, '$.focus.conceptId') = ?", here.goal_id, here.id)) {
        throw new StateError("conflict", "You have a lesson on this concept under way: finish it first.");
      }
      this.db.run("UPDATE concepts SET same_as = ? WHERE id = ?", other.id, here.id);
      // Concepts that were studied as this one are studied as that one now; one in that goal's own family is its own again.
      for (const f of this.db.all<{ id: string; goal_id: string }>("SELECT id, goal_id FROM concepts WHERE same_as = ?", here.id)) {
        this.db.run("UPDATE concepts SET same_as = ? WHERE id = ?", this.family(f.goal_id) === this.family(other.goal_id) ? null : other.id, f.id);
      }
      this.moveWork(here.id, other.id);
      this.recomputeMastery(other.id);
      const there = this.db.get<{ statement: string }>("SELECT statement FROM goals WHERE id = ?", other.goal_id)!.statement;
      this.addJournal(here.goal_id, "plan", `"${here.title}" is the same concept as "${other.title}" in "${there}": it is studied there from now on, and what you had done on it here went with it.`);
      return { goalId: here.goal_id, otherGoalId: other.goal_id };
    });
  }

  /** Study it here after all: the concept is this goal's own again. What was done on it stays with the other concept. */
  unlinkSameAs(conceptId: string): { goalId: string } {
    return this.db.tx(() => {
      const here = this.db.get<{ goal_id: string; title: string; same_as: string | null }>("SELECT goal_id, title, same_as FROM concepts WHERE id = ?", conceptId);
      if (!here) throw new StateError("not_found", "Concept not found.");
      if (!here.same_as) throw new StateError("conflict", "This concept is already studied here.");
      this.db.run("UPDATE concepts SET same_as = NULL WHERE id = ?", conceptId);
      this.addJournal(here.goal_id, "plan", `"${here.title}" is studied in this goal again.`);
      return { goalId: here.goal_id };
    });
  }

  /**
   * Lower a goal's target (G2b): the chosen concepts become optional, and the target changes. Nothing
   * is deleted; optional concepts keep their evidence and can be made required again by raising it.
   */
  lowerTarget(goalId: string, targetLevel: TargetLevel, targetNote: string | null, conceptIds: string[]): Goal {
    return this.db.tx(() => {
      const before = this.getGoal(goalId);
      const mine = new Set(this.db.all<{ id: string }>("SELECT id FROM concepts WHERE goal_id = ?", goalId).map((r) => r.id));
      for (const id of conceptIds) {
        if (!mine.has(id)) throw new StateError("invalid", "Only this goal's concepts can be made optional.");
        this.db.run("UPDATE concepts SET optional = 1 WHERE id = ?", id);
      }
      // Additions proposed for a higher target no longer fit; approving them would undo this.
      this.db.run("UPDATE plan_extensions SET status = 'discarded' WHERE goal_id = ? AND status = 'draft'", goalId);
      this.db.run("UPDATE goals SET target_level = ?, target_note = ?, updated_at = ? WHERE id = ?", targetLevel, targetNote, this.iso(), goalId);
      this.addJournal(
        goalId,
        "plan",
        `Target lowered from ${before.targetLevel} to ${targetLevel}: ${conceptIds.length} concept${conceptIds.length === 1 ? "" : "s"} now optional (kept, with their progress).`,
      );
      return this.getGoal(goalId);
    });
  }

  /**
   * Whether a concept is a big topic (H3). Turning it off is the learner's choice to study it in
   * ordinary sessions as one concept; that's remembered (and written into the approved plan, so a
   * rebuild keeps it), and lessons stop suggesting to break it down.
   */
  setBig(conceptId: string, big: boolean): void {
    this.db.tx(() => {
      const { goal, concept } = this.conceptWithGoal(conceptId);
      if (big && (concept.subgoal || concept.status === "mastered")) throw new StateError("conflict", "This concept is mastered or already has its own roadmap.");
      if (big) this.notShared(conceptId, "become a big topic");
      this.db.run("UPDATE concepts SET big = ? WHERE id = ?", big ? 1 : -1, conceptId);
      const approved = this.db.get<{ id: number; body: string }>("SELECT id, body FROM plans WHERE goal_id = ? AND status = 'approved'", goal.id);
      if (approved) {
        const body = JSON.parse(approved.body) as { draft: { concepts: { title: string; big?: boolean | null }[] } };
        const c = body.draft.concepts.find((x) => x.title === concept.title);
        if (c) {
          c.big = big;
          this.db.run("UPDATE plans SET body = ? WHERE id = ?", JSON.stringify(body), approved.id);
        }
      }
      this.addJournal(goal.id, "plan", big ? `"${concept.title}" marked as a big topic: it gets its own roadmap.` : `"${concept.title}" is studied in lessons, as one concept.`);
    });
  }

  /** Titles of the goal's optional concepts. */
  optionalTitles(goalId: string): Set<string> {
    return new Set(this.db.all<{ title: string }>("SELECT title FROM concepts WHERE goal_id = ? AND optional = 1", goalId).map((r) => r.title));
  }

  // ---------- evidence → mastery ----------

  recordEvidence(asked: string, e: { kind: string; score: number; grader: Grader; note?: string; artifactRef?: string; /** Default 1; a multiple-choice answer counts half (`itemWeight`). */ weight?: number }): MasteryEstimate {
    return this.db.tx(() => {
      if (!this.db.get("SELECT 1 FROM concepts WHERE id = ?", asked)) throw new StateError("not_found", "Concept not found.");
      // Work on a concept studied in another goal (D93) is that goal's concept's: one place for all of it.
      const conceptId = this.studiedAs(asked);
      this.db.run(
        "INSERT INTO evidence (concept_id, kind, score, grader, note, artifact_ref, ts, weight) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        conceptId,
        e.kind,
        e.score,
        e.grader,
        e.note ?? null,
        e.artifactRef ?? null,
        this.iso(),
        e.weight ?? 1,
      );
      this.resolveOutgrownMisconceptions(conceptId);
      return this.recomputeMastery(conceptId);
    });
  }

  /**
   * A misconception is resolved (by code) once the concept's last 3 graded results, all recorded
   * after it was noted, are each 80% or better: the learner has shown it's gone. Reveals and
   * self-rated reviews don't count.
   */
  private resolveOutgrownMisconceptions(conceptId: string): void {
    const open = this.db.all<{ id: number; description: string; created_at: string }>(
      "SELECT id, description, created_at FROM misconceptions WHERE concept_id = ? AND status = 'open'",
      conceptId,
    );
    if (open.length === 0) return;
    const recent = this.db.all<{ score: number; ts: string }>(
      "SELECT score, ts FROM evidence WHERE concept_id = ? AND kind != 'revealed' AND grader != 'self' ORDER BY ts DESC, id DESC LIMIT 3",
      conceptId,
    );
    if (recent.length < 3 || recent.some((r) => r.score < 0.8)) return;
    const goalId = this.db.get<{ goal_id: string }>("SELECT goal_id FROM concepts WHERE id = ?", conceptId)!.goal_id;
    for (const m of open) {
      // Strictly after: the result that noted it (same moment) doesn't count toward clearing it.
      if (recent.every((r) => r.ts > m.created_at)) {
        this.resolveMisconception(m.id);
        this.addJournal(goalId, "misconception", `No longer an issue: ${m.description}`);
      }
    }
  }

  /**
   * A piece of evidence takes a new score: a lesson's check question was answered again, and the
   * new answer is the one that counts (D92). It keeps its place in time, so answering again can't
   * move it ahead of work done since.
   */
  rescoreEvidence(asked: string, artifactRef: string, score: number): MasteryEstimate {
    return this.db.tx(() => {
      const conceptId = this.studiedAs(asked);
      this.db.run("UPDATE evidence SET score = ? WHERE concept_id = ? AND artifact_ref = ?", score, conceptId, artifactRef);
      return this.recomputeMastery(conceptId);
    });
  }

  /** The open misunderstanding of this wording noted on a concept (or on the concept it is studied as, D93), cleared. */
  resolveMisconceptionNamed(conceptId: string, description: string): void {
    const m = this.db.get<{ id: number }>("SELECT id FROM misconceptions WHERE concept_id = ? AND description = ? AND status = 'open'", this.studiedAs(conceptId), description);
    if (m) this.resolveMisconception(m.id);
  }

  /**
   * Bring every stored estimate up to date with its evidence: at start-up, because estimates fade
   * with time whether or not anything new is recorded, and because how they are computed can change
   * between versions of the app (D92).
   */
  recomputeAllMastery(): void {
    this.db.tx(() => {
      for (const { concept_id } of this.db.all<{ concept_id: string }>("SELECT DISTINCT concept_id FROM evidence")) this.recomputeMastery(concept_id);
    });
  }

  /** The only writer of the mastery table. */
  recomputeMastery(conceptId: string): MasteryEstimate {
    const evidence = this.db.all<{ score: number; grader: Grader; ts: string; weight: number }>(
      "SELECT score, grader, ts, weight FROM evidence WHERE concept_id = ? ORDER BY ts, id",
      conceptId,
    );
    const m = computeMastery(evidence, this.#now());
    // Mastered once, a concept is held as mastered through a slip, until recent work really falls away (D92): remembered here.
    const was = this.db.get<{ mastered_at: string | null }>("SELECT mastered_at FROM mastery WHERE concept_id = ?", conceptId)?.mastered_at ?? null;
    const reached = m.estimate !== null && m.estimate >= MASTERED.estimate && m.confidence >= MASTERED.confidence;
    const masteredAt = reached ? (was ?? this.iso()) : was && stillHeld(m, evidence) ? was : null;
    this.db.run(
      `INSERT INTO mastery (concept_id, estimate, confidence, evidence_count, updated_at, mastered_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (concept_id) DO UPDATE SET estimate = excluded.estimate, confidence = excluded.confidence,
         evidence_count = excluded.evidence_count, updated_at = excluded.updated_at, mastered_at = excluded.mastered_at`,
      conceptId,
      m.estimate,
      m.confidence,
      m.evidenceCount,
      this.iso(),
      masteredAt,
    );
    return masteredAt ? { ...m, held: true } : m;
  }

  /** The concept's graded evidence over time, oldest first (the last `limit`): a skill's rubric trend (P3). */
  evidenceTrend(conceptId: string, limit = 12): { score: number; kind: string; ts: string }[] {
    return this.db
      .all<{ score: number; kind: string; ts: string }>(
        // Graded work only: not reveals, and not self-rated flashcard reviews.
        "SELECT score, kind, ts FROM evidence WHERE concept_id = ? AND kind != 'revealed' AND grader != 'self' ORDER BY ts DESC, id DESC LIMIT ?",
        conceptId,
        limit,
      )
      .reverse();
  }

  addMisconception(conceptId: string, description: string): number {
    return this.db.run(
      "INSERT INTO misconceptions (concept_id, description, created_at) VALUES (?, ?, ?)",
      this.studiedAs(conceptId),
      description,
      this.iso(),
    ).lastInsertRowid;
  }

  resolveMisconception(id: number): void {
    this.db.run("UPDATE misconceptions SET status = 'resolved', resolved_at = ? WHERE id = ?", this.iso(), id);
  }

  // ---------- spaced repetition (FSRS) ----------

  /** A card for a concept; one with the same question already there is kept instead (WU1): a lesson written again doesn't add it twice. */
  addCard(conceptId: string, front: string, back: string): string {
    const same = this.db.get<{ id: string }>("SELECT id FROM cards WHERE concept_id = ? AND lower(trim(front)) = lower(trim(?))", this.studiedAs(conceptId), front);
    if (same) return same.id;
    const id = randomUUID();
    const card = createEmptyCard(this.#now());
    this.db.run(
      "INSERT INTO cards (id, concept_id, front, back, fsrs, due, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id,
      this.studiedAs(conceptId),
      front,
      back,
      JSON.stringify(card),
      card.due.toISOString(),
      this.iso(),
    );
    return id;
  }

  dueCards(goalId: string, limit = 50): CardView[] {
    return this.cardsWhere("c.goal_id = ? AND k.due <= ?", [goalId, this.iso()], limit);
  }

  allCards(goalId: string): CardView[] {
    return this.cardsWhere("c.goal_id = ?", [goalId], 10_000);
  }

  private cardsWhere(where: string, params: string[], limit: number): CardView[] {
    return this.db
      .all<{ id: string; concept_id: string; front: string; back: string; due: string; fsrs: string }>(
        `SELECT k.id, k.concept_id, k.front, k.back, k.due, k.fsrs FROM cards k JOIN concepts c ON c.id = k.concept_id
         WHERE ${where} ORDER BY k.due LIMIT ?`,
        ...params,
        limit,
      )
      .map((r) => {
        const card = JSON.parse(r.fsrs) as Card;
        return { id: r.id, conceptId: r.concept_id, front: r.front, back: r.back, due: r.due, reps: card.reps, lapses: card.lapses };
      });
  }

  /** Schedule the next review with FSRS and record the recall as (self-graded) evidence. */
  reviewCard(cardId: string, rating: Grade): { due: string; mastery: MasteryEstimate } {
    return this.db.tx(() => {
      const row = this.db.get<{ concept_id: string; fsrs: string }>("SELECT concept_id, fsrs FROM cards WHERE id = ?", cardId);
      if (!row) throw new StateError("not_found", "Card not found.");
      const now = this.#now();
      const { card, log } = this.#scheduler.next(JSON.parse(row.fsrs) as Card, now, rating);
      this.db.run("UPDATE cards SET fsrs = ?, due = ? WHERE id = ?", JSON.stringify(card), card.due.toISOString(), cardId);
      this.db.run("INSERT INTO review_log (card_id, rating, ts, fsrs_log) VALUES (?, ?, ?, ?)", cardId, rating, now.toISOString(), JSON.stringify(log));
      const mastery = this.recordEvidence(row.concept_id, { kind: "review", score: RATING_SCORE[rating], grader: "self" });
      return { due: card.due.toISOString(), mastery };
    });
  }

  // ---------- sources (syllabus, exam spec) ----------

  /** Set the goal's single source of a kind (replaces any previous one). */
  setSource(goalId: string, kind: SourceView["kind"], title: string, text: string): SourceView {
    this.getGoal(goalId);
    return this.db.tx(() => {
      this.db.run("DELETE FROM sources WHERE goal_id = ? AND kind = ?", goalId, kind);
      const id = this.db.run(
        "INSERT INTO sources (goal_id, kind, title, text, created_at) VALUES (?, ?, ?, ?, ?)",
        goalId,
        kind,
        title,
        text,
        this.iso(),
      ).lastInsertRowid;
      return this.sources(goalId).find((s) => s.id === id)!;
    });
  }

  sources(goalId: string): SourceView[] {
    return this.db.all<SourceView>(
      "SELECT id, kind, title, text, created_at AS createdAt FROM sources WHERE goal_id = ? ORDER BY id",
      goalId,
    );
  }

  // ---------- plans ----------

  /** Reject a draft roadmap: it is put aside (kept as discarded), and the goal is back to having no roadmap to review. */
  rejectDraft(goalId: string, planId: number): void {
    this.db.tx(() => {
      const row = this.db.get<{ status: string }>("SELECT status FROM plans WHERE id = ? AND goal_id = ?", planId, goalId);
      if (!row) throw new StateError("not_found", "Plan not found.");
      if (row.status !== "draft") throw new StateError("conflict", "Only a draft roadmap can be rejected.");
      this.db.run("UPDATE plans SET status = 'discarded' WHERE id = ?", planId);
      this.addJournal(goalId, "plan", "Draft roadmap rejected.");
    });
  }

  saveDraftPlan(goalId: string, plan: StoredPlan): PlanView {
    return this.db.tx(() => {
      // A new draft in place of a reopened one keeps which goals cover its topics (D96), for the topics it still has by name.
      const before = this.db.get<{ body: string }>("SELECT body FROM plans WHERE goal_id = ? AND status = 'draft' ORDER BY id DESC LIMIT 1", goalId);
      const kept = new Map<string, string>();
      if (before) for (const c of (JSON.parse(before.body) as StoredPlan).draft.concepts) if (c.coveredBy) kept.set(c.title, c.coveredBy);
      if (kept.size) {
        // By name; and where the planner renamed the topic, by the new concept whose name is closest to it
        // (half or more of the two names' words in common), each topic to one concept.
        const words = (t: string) => new Set(t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !["and", "the", "for", "with", "review", "introduction", "basics"].includes(w)));
        const close = (a: string, b: string) => {
          const [x, y] = [words(a), words(b)];
          const both = [...x].filter((w) => y.has(w)).length;
          return both ? both / (x.size + y.size - both) : 0;
        };
        const to = new Map<string, string>();
        for (const [title, slug] of kept) {
          const free = plan.draft.concepts.filter((c) => !c.coveredBy && !c.sameAs && !to.has(c.key));
          const same = free.find((c) => c.title.toLowerCase() === title.toLowerCase());
          const best = same ?? free.map((c) => ({ c, n: close(c.title, title) })).sort((a, b) => b.n - a.n).find((x) => x.n >= 0.5)?.c;
          if (best) to.set(best.key, slug);
        }
        plan = { ...plan, draft: { ...plan.draft, concepts: plan.draft.concepts.map((c) => ({ ...c, coveredBy: c.coveredBy ?? to.get(c.key) ?? null })) } };
      }
      // Only the newest draft matters; older unapproved drafts are discarded.
      this.db.run("UPDATE plans SET status = 'discarded' WHERE goal_id = ? AND status = 'draft'", goalId);
      const id = this.db.run(
        "INSERT INTO plans (goal_id, status, body, created_at) VALUES (?, 'draft', ?, ?)",
        goalId,
        JSON.stringify(plan),
        this.iso(),
      ).lastInsertRowid;
      return this.plan(id)!;
    });
  }

  plan(id: number): PlanView | undefined {
    const row = this.db.get<{ id: number; status: PlanView["status"]; body: string; created_at: string; approved_at: string | null }>(
      "SELECT * FROM plans WHERE id = ?",
      id,
    );
    if (!row) return undefined;
    return { id: row.id, status: row.status, plan: StoredPlanSchema.parse(JSON.parse(row.body)), createdAt: row.created_at, approvedAt: row.approved_at };
  }

  /**
   * The approved plan if there is one, else the newest draft. Its time fit is recomputed from the
   * goal's current hours and deadline and today's date, so editing a goal updates it instantly.
   */
  currentPlan(goalId: string): PlanView | undefined {
    const row = this.db.get<{ id: number }>(
      `SELECT id FROM plans WHERE goal_id = ? AND status IN ('approved','draft')
       ORDER BY (status = 'approved') DESC, id DESC LIMIT 1`,
      goalId,
    );
    const view = row ? this.plan(row.id) : undefined;
    if (!view) return undefined;
    const goal = this.getGoal(goalId);
    const profileMinutes = this.db.get<{ m: number | null }>("SELECT SUM(minutes) AS m FROM slots WHERE learner_id = ?", goal.learnerId)?.m ?? 0;
    const optional = this.optionalTitles(goalId);
    // A concept broken down into a sub-goal counts with that roadmap's hours once it's approved (H2).
    const expanded = new Map<string, number>();
    if (view.status === "approved") {
      for (const g of this.db.all<{ id: string; title: string }>(
        "SELECT g.id, c.title FROM goals g JOIN concepts c ON c.id = g.parent_concept_id WHERE g.parent_goal_id = ?",
        goalId,
      )) {
        const sub = this.currentPlan(g.id);
        if (sub?.status === "approved") expanded.set(g.title, sub.plan.timeFit.studyHours);
      }
    }
    // So do topics covered by a goal of its own (D96): that goal has its own hours and its own date.
    for (const r of this.db.all<{ title: string }>("SELECT title FROM concepts WHERE goal_id = ? AND covered_by IS NOT NULL", goalId)) expanded.set(r.title, 0);
    // Concepts studied in another goal (D93) take their hours there.
    const elsewhere = new Set(this.db.all<{ title: string }>("SELECT title FROM concepts WHERE goal_id = ? AND same_as IS NOT NULL", goalId).map((r) => r.title));
    view.plan.timeFit = timeFit({
      // Optional concepts (beyond a lowered target) aren't part of the required roadmap.
      // (In a draft the concepts aren't made yet: those the planner marked as the same as another goal's count there too.)
      studyHours: view.plan.draft.concepts
        .filter((c) => !optional.has(c.title) && !elsewhere.has(c.title) && !(view.status === "draft" && c.sameAs))
        .reduce((sum, c) => sum + (expanded.get(c.title) ?? c.estHours), 0),
      weeklyHours: goal.weeklyHours,
      deadline: goal.deadline,
      profileWeeklyHours: profileMinutes / 60,
      today: this.#now(),
    });
    return view;
  }

  // ---------- raising the target (G2) ----------

  saveExtension(goalId: string, e: { targetLevel: TargetLevel; targetNote: string | null; extension: Extension; model: string; attempts: number; feedback: string | null }): ExtensionView {
    return this.db.tx(() => {
      this.db.run("UPDATE plan_extensions SET status = 'discarded' WHERE goal_id = ? AND status = 'draft'", goalId);
      const id = this.db.run(
        "INSERT INTO plan_extensions (goal_id, status, target_level, target_note, body, created_at) VALUES (?, 'draft', ?, ?, ?, ?)",
        goalId,
        e.targetLevel,
        e.targetNote,
        JSON.stringify({ extension: e.extension, model: e.model, attempts: e.attempts, feedback: e.feedback }),
        this.iso(),
      ).lastInsertRowid;
      return this.extensionById(goalId, Number(id))!;
    });
  }

  private extensionById(goalId: string, id: number): ExtensionView | undefined {
    const row = this.db.get<{ id: number; status: ExtensionView["status"]; target_level: TargetLevel; target_note: string | null; body: string; created_at: string }>(
      "SELECT * FROM plan_extensions WHERE id = ? AND goal_id = ?",
      id,
      goalId,
    );
    if (!row) return undefined;
    const body = JSON.parse(row.body) as { extension: unknown; model: string };
    const extension = ExtensionSchema.parse(body.extension);
    const goal = this.getGoal(goalId);
    const base = this.currentPlan(goalId)?.plan.draft;
    const addedHours = extension.concepts.reduce((sum, c) => sum + c.estHours, 0);
    const profileMinutes = this.db.get<{ m: number | null }>("SELECT SUM(minutes) AS m FROM slots WHERE learner_id = ?", goal.learnerId)?.m ?? 0;
    return {
      id: row.id,
      status: row.status,
      targetLevel: row.target_level,
      targetNote: row.target_note,
      extension,
      model: body.model,
      addedHours,
      timeFit: timeFit({
        // Once approved, the additions are already part of the plan.
        studyHours: (base?.concepts ?? []).reduce((sum, c) => sum + c.estHours, 0) + (row.status === "approved" ? 0 : addedHours),
        weeklyHours: goal.weeklyHours,
        deadline: goal.deadline,
        profileWeeklyHours: profileMinutes / 60,
        today: this.#now(),
      }),
      createdAt: row.created_at,
    };
  }

  /** The additions waiting for review, if any. */
  pendingExtension(goalId: string): ExtensionView | undefined {
    const row = this.db.get<{ id: number }>("SELECT id FROM plan_extensions WHERE goal_id = ? AND status = 'draft' ORDER BY id DESC LIMIT 1", goalId);
    return row ? this.extensionById(goalId, row.id) : undefined;
  }

  discardExtension(goalId: string, id: number): void {
    this.db.run("UPDATE plan_extensions SET status = 'discarded' WHERE id = ? AND goal_id = ? AND status = 'draft'", id, goalId);
  }

  /**
   * Approve additions for a higher target: append the new concepts, prerequisites and milestones
   * after the existing ones (nothing existing changes, so evidence and history stay), merge them into
   * the approved plan so time fit and PLAN.md include them, and raise the goal's target.
   */
  approveExtension(goalId: string, id: number): ExtensionView {
    return this.db.tx(() => {
      const view = this.extensionById(goalId, id);
      if (!view) throw new StateError("not_found", "Those additions weren't found.");
      if (view.status !== "draft") throw new StateError("conflict", "Only proposed additions can be approved.");
      const approved = this.db.get<{ id: number }>("SELECT id FROM plans WHERE goal_id = ? AND status = 'approved'", goalId);
      if (!approved) throw new StateError("conflict", "This goal has no approved roadmap to extend.");
      const plan = this.plan(approved.id)!;
      const base = plan.plan.draft;
      const ext = view.extension;
      // Existing concepts by key, through their titles (unique per goal).
      const idByTitle = new Map(this.db.all<{ id: string; title: string }>("SELECT id, title FROM concepts WHERE goal_id = ?", goalId).map((r) => [r.title, r.id]));
      const idOf = new Map<string, string>();
      for (const c of base.concepts) {
        const cid = idByTitle.get(c.title);
        if (cid) idOf.set(c.key, cid);
      }
      const merged = mergeExtension(base, ext);
      for (const c of orderedConcepts(merged)) {
        if (idOf.has(c.key)) continue;
        const cid = this.addConcept(goalId, { title: c.title, pack: c.pack, kind: c.kind, masteryCriteria: c.masteryCriteria, estHours: c.estHours });
        this.db.run("UPDATE concepts SET anchor_ref = ?, enrichment = ?, big = ? WHERE id = ?", c.anchorRef ?? null, c.enrichment ? 1 : 0, c.big ? 1 : 0, cid);
        idOf.set(c.key, cid);
      }
      for (const c of ext.concepts) {
        for (const p of c.prereqs) {
          const from = idOf.get(p);
          if (from) this.addPrereq(from, idOf.get(c.key)!);
        }
      }
      const start = this.db.get<{ n: number | null }>("SELECT MAX(position) AS n FROM milestones WHERE goal_id = ?", goalId)?.n ?? -1;
      ext.milestones.forEach((m, i) => {
        const mid = randomUUID();
        this.db.run("INSERT INTO milestones (id, goal_id, title, checkpoint, position) VALUES (?, ?, ?, ?, ?)", mid, goalId, m.title, m.checkpoint, start + 1 + i);
        for (const k of m.conceptKeys) this.db.run("INSERT INTO milestone_concepts (milestone_id, concept_id) VALUES (?, ?)", mid, idOf.get(k)!);
      });
      this.db.run("UPDATE plans SET body = ? WHERE id = ?", JSON.stringify({ ...plan.plan, draft: merged }), approved.id);
      // A higher target needs everything below it: concepts made optional by an earlier lowering are required again.
      // A milestone passed while some of its concepts were optional is open again if one of them isn't mastered yet.
      const wasOptional = this.db.all<{ id: string }>("SELECT id FROM concepts WHERE goal_id = ? AND optional = 1", goalId).map((r) => r.id);
      const restored = this.db.run("UPDATE concepts SET optional = 0 WHERE goal_id = ? AND optional = 1", goalId).changes;
      if (wasOptional.length) {
        const status = new Map(this.concepts(goalId).map((c) => [c.id, c.status]));
        for (const m of this.milestones(goalId)) {
          if (m.passedAt && m.conceptIds.some((c) => wasOptional.includes(c) && status.get(c) !== "mastered")) {
            this.db.run("UPDATE milestones SET passed_at = NULL WHERE id = ?", m.id);
          }
        }
      }
      const before = this.getGoal(goalId);
      this.db.run("UPDATE goals SET target_level = ?, target_note = ?, updated_at = ? WHERE id = ?", view.targetLevel, view.targetNote, this.iso(), goalId);
      this.db.run("UPDATE plan_extensions SET status = 'approved', approved_at = ? WHERE id = ?", this.iso(), id);
      this.addJournal(
        goalId,
        "plan",
        `Target raised from ${before.targetLevel} to ${view.targetLevel}: ${ext.concepts.length} concepts in ${ext.milestones.length} milestones added (about ${view.addedHours} hours)${restored ? `; ${restored} optional concept${restored === 1 ? " is" : "s are"} required again` : ""}.`,
      );
      return this.extensionById(goalId, id)!;
    });
  }

  /** Change an approved roadmap, all or none (D94); with `dryRun`, only say what would change. See `changeRoadmap`. */
  changeRoadmap(goalId: string, changes: readonly RoadmapChange[], opts: { dryRun?: boolean } = {}): string[] {
    return changeRoadmap(this, this.iso(), goalId, changes, opts);
  }

  /**
   * Turn an approved draft into the goal's concept graph and milestones. Only for a goal with no
   * concepts yet: re-planning a goal that has evidence is a later milestone (it must keep history).
   */
  approvePlan(goalId: string, planId: number): PlanView {
    return this.db.tx(() => {
      const view = this.plan(planId);
      if (!view || this.db.get<{ goal_id: string }>("SELECT goal_id FROM plans WHERE id = ?", planId)?.goal_id !== goalId) {
        throw new StateError("not_found", "Plan not found.");
      }
      if (view.status !== "draft") throw new StateError("conflict", "Only a draft plan can be approved.");
      if (this.db.get("SELECT 1 FROM concepts WHERE goal_id = ?", goalId)) {
        throw new StateError("conflict", "This goal already has a roadmap.");
      }
      const draft: Draft = view.plan.draft;
      const idOf = new Map<string, string>();
      const linked = new Set<string>();
      for (const c of orderedConcepts(draft)) {
        const id = this.addConcept(goalId, {
          title: c.title,
          pack: c.pack,
          kind: c.kind,
          masteryCriteria: c.masteryCriteria,
          estHours: c.estHours,
        });
        this.db.run("UPDATE concepts SET anchor_ref = ?, enrichment = ?, big = ? WHERE id = ?", c.anchorRef ?? null, c.enrichment ? 1 : 0, c.big ? 1 : 0, id);
        idOf.set(c.key, id);
        // Covered by a goal of the learner's before the roadmap was reopened (D96): again, if that goal can still cover it.
        if (c.coveredBy && this.coverCandidates(id).some((g) => g.slug === c.coveredBy)) {
          this.db.run("UPDATE concepts SET covered_by = (SELECT id FROM goals WHERE slug = ?) WHERE id = ?", c.coveredBy, id);
        }
        // Planned as the same as a concept of another goal (D93): studied there, if that concept is still there to be.
        if (c.sameAs && typeof c.sameAs === "object" && !c.big) {
          const other = this.db.get<{ id: string; same_as: string | null; goal_id: string; big: number }>("SELECT id, same_as, goal_id, big FROM concepts WHERE id = ?", c.sameAs.conceptId);
          const target = other?.same_as ?? other?.id;
          const own = target ? this.db.get<{ goal_id: string; big: number }>("SELECT goal_id, big FROM concepts WHERE id = ?", target) : undefined;
          // (As when linking by hand: never within one goal's family, and one concept of this roadmap per concept there.)
          if (target && own && this.learnerOf(own.goal_id).id === this.learnerOf(goalId).id && this.family(own.goal_id) !== this.family(goalId) && !linked.has(target) && own.big !== 1 && !this.hasOwnRoadmap(target)) {
            this.db.run("UPDATE concepts SET same_as = ? WHERE id = ?", target, id);
            linked.add(target);
          }
        }
      }
      for (const c of draft.concepts) for (const p of c.prereqs) this.addPrereq(idOf.get(p)!, idOf.get(c.key)!);
      draft.milestones.forEach((m, i) => {
        const mid = randomUUID();
        this.db.run("INSERT INTO milestones (id, goal_id, title, checkpoint, position) VALUES (?, ?, ?, ?, ?)", mid, goalId, m.title, m.checkpoint, i);
        for (const k of m.conceptKeys) this.db.run("INSERT INTO milestone_concepts (milestone_id, concept_id) VALUES (?, ?)", mid, idOf.get(k)!);
      });
      this.db.run("UPDATE plans SET status = 'approved', approved_at = ? WHERE id = ?", this.iso(), planId);
      this.db.run("UPDATE goals SET updated_at = ? WHERE id = ?", this.iso(), goalId);
      const tf = view.plan.timeFit;
      this.addJournal(
        goalId,
        "plan",
        `Roadmap approved: ${draft.concepts.length} concepts in ${draft.milestones.length} milestones, about ${tf.totalHours} hours (finish around ${tf.projectedFinish}).`,
      );
      return this.plan(planId)!;
    });
  }

  /**
   * Has the learner done anything on this goal's roadmap: graded work, a practice attempt, a
   * flashcard review, or a started session (even one later discarded: it holds a tutor
   * conversation)? Until then, the roadmap can be rebuilt freely.
   */
  hasProgress(goalId: string): boolean {
    const concepts = "SELECT id FROM concepts WHERE goal_id = ?";
    return !!this.db.get(
      `SELECT 1 WHERE EXISTS (SELECT 1 FROM evidence WHERE concept_id IN (${concepts}))
         OR EXISTS (SELECT 1 FROM attempts a JOIN items i ON i.id = a.item_id WHERE i.concept_id IN (${concepts}))
         OR EXISTS (SELECT 1 FROM review_log r JOIN cards c ON c.id = r.card_id WHERE c.concept_id IN (${concepts}))
         OR EXISTS (SELECT 1 FROM sessions WHERE goal_id = ? AND started_at IS NOT NULL)
         OR EXISTS (SELECT 1 FROM goals WHERE parent_goal_id = ?)`,
      goalId,
      goalId,
      goalId,
      goalId,
      goalId,
    );
  }

  /**
   * Rebuild a roadmap that hasn't been used yet: the approved plan goes back to being a draft (so the
   * learner can ask for changes or approve it again), and the concept graph, milestones and unstarted
   * sessions it produced are removed. Refused once there's progress: that history must be kept (M6).
   */
  reopenPlan(goalId: string): PlanView {
    return this.db.tx(() => {
      if (this.hasProgress(goalId)) {
        throw new StateError("conflict", "You've already made progress on this roadmap, so it can't be rebuilt yet.");
      }
      const approved = this.db.get<{ id: number }>("SELECT id FROM plans WHERE goal_id = ? AND status = 'approved'", goalId);
      if (!approved) throw new StateError("not_found", "This goal has no approved roadmap.");
      // Any newer draft is superseded by the reopened one; additions proposed for the old roadmap go too.
      this.db.run("UPDATE plans SET status = 'discarded' WHERE goal_id = ? AND status = 'draft'", goalId);
      this.db.run("UPDATE plan_extensions SET status = 'discarded' WHERE goal_id = ? AND status = 'draft'", goalId);
      // Topics covered by a goal of the learner's (D96) are remembered in the plan, so approving it again covers them again.
      const coveredBy = new Map(this.db.all<{ title: string; slug: string }>("SELECT c.title, g.slug FROM concepts c JOIN goals g ON g.id = c.covered_by WHERE c.goal_id = ?", goalId).map((r) => [r.title, r.slug]));
      if (coveredBy.size) {
        const plan = this.plan(approved.id)!.plan;
        this.db.run("UPDATE plans SET body = ? WHERE id = ?", JSON.stringify({ ...plan, draft: { ...plan.draft, concepts: plan.draft.concepts.map((c) => ({ ...c, coveredBy: coveredBy.get(c.title) ?? null })) } }), approved.id);
      }
      this.db.run("UPDATE plans SET status = 'draft', approved_at = NULL WHERE id = ?", approved.id);
      this.db.run("DELETE FROM sessions WHERE goal_id = ?", goalId);
      // Assessments of the old roadmap lose their concepts and questions.
      this.db.run("UPDATE assessments SET status = 'abandoned' WHERE goal_id = ? AND status IN ('preparing','open')", goalId);
      this.db.run("DELETE FROM milestones WHERE goal_id = ?", goalId);
      this.db.run("DELETE FROM concepts WHERE goal_id = ?", goalId);
      this.db.run("UPDATE goals SET updated_at = ? WHERE id = ?", this.iso(), goalId);
      this.addJournal(goalId, "plan", "Roadmap reopened for changes before any study.");
      return this.plan(approved.id)!;
    });
  }

  /** What starting a roadmap over would remove: shown before the learner confirms. */
  redoImpact(goalId: string): { concepts: number; withProgress: number; attempts: number; cards: number; sessions: number; subgoals: string[]; covered: string[] } {
    // This goal and every roadmap below it: their progress goes too.
    const below = this.descendants(goalId);
    const goals = [goalId, ...below.map((g) => g.id)];
    const marks = goals.map(() => "?").join(",");
    const ids = `SELECT id FROM concepts WHERE goal_id IN (${marks})`;
    const n = (sql: string) => this.db.get<{ n: number }>(sql, ...goals)!.n;
    return {
      concepts: n(`SELECT COUNT(*) AS n FROM concepts WHERE goal_id IN (${marks})`),
      withProgress: n(`SELECT COUNT(DISTINCT concept_id) AS n FROM evidence WHERE concept_id IN (${ids})`),
      attempts: n(`SELECT COUNT(*) AS n FROM attempts a JOIN items i ON i.id = a.item_id WHERE i.concept_id IN (${ids})`),
      cards: n(`SELECT COUNT(*) AS n FROM cards WHERE concept_id IN (${ids})`),
      sessions: n(`SELECT COUNT(*) AS n FROM sessions WHERE goal_id IN (${marks}) AND started_at IS NOT NULL`),
      subgoals: this.descendants(goalId).map((g) => g.statement),
      // Topics a goal of the learner's covers (D96): the link goes with the roadmap; those goals stay.
      covered: this.db.all<{ title: string }>(`SELECT title FROM concepts WHERE goal_id IN (${marks}) AND covered_by IS NOT NULL`, ...goals).map((r) => r.title),
    };
  }

  /**
   * Start a roadmap over, at any time (Joel, D58): destructive. The roadmap, its concepts and
   * everything recorded on them (graded work, practice, flashcards, sessions, checks) are removed,
   * and so are the roadmaps of topics broken down from it. The goal itself, its journal, resources
   * and usage stay; it's back to having no roadmap, so its settings can all change and the next
   * roadmap is planned from them. Returns the sub-goals removed (their folders are the caller's).
   */
  redoRoadmap(goalId: string): Goal[] {
    return this.db.tx(() => {
      const impact = this.redoImpact(goalId);
      if (impact.concepts === 0 && !this.db.get("SELECT 1 FROM plans WHERE goal_id = ? AND status IN ('approved','draft')", goalId)) {
        throw new StateError("not_found", "This goal has no roadmap to start over.");
      }
      const below = this.descendants(goalId);
      // Other goals may study some of their concepts here (D93): what is recorded on those goes back to them first.
      for (const g of [{ id: goalId }, ...below]) this.releaseSameAs(g.id);
      this.db.run("UPDATE plans SET status = 'discarded' WHERE goal_id = ? AND status IN ('approved','draft')", goalId);
      this.db.run("UPDATE plan_extensions SET status = 'discarded' WHERE goal_id = ? AND status = 'draft'", goalId);
      this.db.run("DELETE FROM sessions WHERE goal_id = ?", goalId);
      // Every check of the old roadmap goes, finished ones too: the new roadmap gets its own starting-point check.
      this.db.run("UPDATE assessments SET status = 'abandoned' WHERE goal_id = ?", goalId);
      this.db.run("DELETE FROM milestones WHERE goal_id = ?", goalId);
      // Sub-goals go first (explicitly: their rows hang on these concepts), then the concepts and all recorded on them.
      for (const g of [...below].reverse()) this.db.run("DELETE FROM goals WHERE id = ?", g.id);
      this.db.run("DELETE FROM concepts WHERE goal_id = ?", goalId);
      this.db.run("UPDATE goals SET updated_at = ? WHERE id = ?", this.iso(), goalId);
      this.addJournal(
        goalId,
        "plan",
        `Roadmap started over: ${impact.concepts} concepts removed (${impact.withProgress} with graded work, ${impact.attempts} practice answers, ${impact.cards} flashcards)${
          impact.subgoals.length ? `, and ${impact.subgoals.length} topic roadmap${impact.subgoals.length === 1 ? "" : "s"}` : ""
        }.`,
      );
      return below;
    });
  }

  milestones(goalId: string): MilestoneView[] {
    const rows = this.db.all<{ id: string; title: string; checkpoint: string; passedAt: string | null }>(
      "SELECT id, title, checkpoint, passed_at AS passedAt FROM milestones WHERE goal_id = ? ORDER BY position",
      goalId,
    );
    return rows.map((m) => ({
      ...m,
      conceptIds: this.db
        .all<{ concept_id: string }>(
          `SELECT mc.concept_id FROM milestone_concepts mc JOIN concepts c ON c.id = mc.concept_id
           WHERE mc.milestone_id = ? ORDER BY c.position`,
          m.id,
        )
        .map((r) => r.concept_id),
    }));
  }

  // ---------- practice items & attempts ----------

  /** Find a concept by id, with its goal (for prompts and ownership checks). */
  conceptWithGoal(conceptId: string): { goal: Goal; concept: ConceptView } {
    const row = this.db.get<{ goal_id: string }>("SELECT goal_id FROM concepts WHERE id = ?", conceptId);
    if (!row) throw new StateError("not_found", "Concept not found.");
    const goal = this.getGoal(row.goal_id);
    return { goal, concept: this.concepts(goal.id).find((c) => c.id === conceptId)! };
  }

  addItem(conceptId: string, pack: string, type: string, body: unknown, difficulty: number, model: string | null): string {
    const id = randomUUID();
    this.db.run(
      "INSERT INTO items (id, concept_id, pack, type, body, difficulty, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      id,
      conceptId,
      pack,
      type,
      JSON.stringify(body),
      difficulty,
      model,
      this.iso(),
    );
    return id;
  }

  item(id: string): ItemRow {
    const r = this.db.get<{ id: string; concept_id: string; pack: string; type: string; body: string; difficulty: number; model: string | null; created_at: string }>(
      "SELECT * FROM items WHERE id = ? AND retired_at IS NULL",
      id,
    );
    if (!r) throw new StateError("not_found", "Problem not found.");
    return this.toItem(r);
  }

  // ---------- worksheets (D103) ----------

  /** A worksheet from items already made for it, in order. Its code is short enough to print and type. */
  createWorksheet(goalId: string, title: string, itemIds: readonly string[], asked: number | null = null): WorksheetRow {
    return this.db.tx(() => {
      const id = randomUUID();
      // Letters and digits that aren't mistaken for each other on paper.
      const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
      let code = "";
      do code = Array.from({ length: 5 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join("");
      while (this.db.get("SELECT 1 FROM worksheets WHERE code = ?", code));
      this.db.run("INSERT INTO worksheets (id, goal_id, code, title, asked, created_at) VALUES (?, ?, ?, ?, ?, ?)", id, goalId, code, title, asked, this.iso());
      itemIds.forEach((itemId, i) => this.db.run("INSERT INTO worksheet_items (worksheet_id, item_id, position) VALUES (?, ?, ?)", id, itemId, i));
      this.addJournal(goalId, "practice", `Worksheet "${title}" made: ${itemIds.length} problem${itemIds.length === 1 ? "" : "s"}.`);
      return this.worksheet(id);
    });
  }

  worksheet(id: string): WorksheetRow {
    const r = this.db.get<{ id: string; goal_id: string; code: string; title: string; asked: number | null; created_at: string }>("SELECT * FROM worksheets WHERE id = ? OR code = ?", id, id.toUpperCase());
    if (!r) throw new StateError("not_found", "Worksheet not found.");
    const itemIds = this.db.all<{ item_id: string }>("SELECT item_id FROM worksheet_items WHERE worksheet_id = ? ORDER BY position", r.id).map((x) => x.item_id);
    return { id: r.id, goalId: r.goal_id, code: r.code, title: r.title, asked: r.asked, createdAt: r.created_at, itemIds };
  }

  /** A goal's worksheets, newest first, with how far each is done (by first answers, which are the ones that count). */
  worksheets(goalId: string): (Omit<WorksheetRow, "itemIds" | "asked"> & { problems: number; answered: number; right: number })[] {
    // One whose problems are all gone (their concepts were removed, or the roadmap was rebuilt) is gone with them.
    this.db.run("DELETE FROM worksheets WHERE goal_id = ? AND NOT EXISTS (SELECT 1 FROM worksheet_items wi WHERE wi.worksheet_id = worksheets.id)", goalId);
    return this.db
      .all<{ id: string; goal_id: string; code: string; title: string; created_at: string; problems: number; answered: number; right: number }>(
        `SELECT w.*, COUNT(wi.item_id) AS problems,
           COALESCE(SUM((SELECT 1 FROM attempts a WHERE a.item_id = wi.item_id LIMIT 1)), 0) AS answered,
           COALESCE(SUM((SELECT a.correct FROM attempts a WHERE a.item_id = wi.item_id ORDER BY a.ts, a.id LIMIT 1)), 0) AS right
         FROM worksheets w LEFT JOIN worksheet_items wi ON wi.worksheet_id = w.id WHERE w.goal_id = ? GROUP BY w.id ORDER BY w.created_at DESC, w.rowid DESC`,
        goalId,
      )
      .map((r) => ({ id: r.id, goalId: r.goal_id, code: r.code, title: r.title, createdAt: r.created_at, problems: r.problems, answered: r.answered, right: r.right }));
  }

  /**
   * Take problems off worksheets that `keep` says no to (CK9: programming problems on pure-math concepts, put there
   * before the rule was per concept). Only a worksheet nobody has started and `untouched` says wasn't saved as a
   * PDF: a printed sheet keeps its numbering, so results entered from paper land on the problems they were written
   * for. The problems go back to practice; how many were asked for goes down with them, so the sheet doesn't blame
   * the checker. Returns how many were taken off. A worksheet left with none is removed when its goal's worksheets
   * are next listed.
   */
  pruneWorksheets(
    keep: (item: { pack: string; type: string }, concept: { title: string; masteryCriteria: string }) => boolean,
    untouched: (worksheet: { goalId: string; code: string }) => boolean = () => true,
  ): number {
    const rows = this.db.all<{ worksheet_id: string; goal_id: string; code: string; item_id: string; pack: string; type: string; title: string; mastery_criteria: string }>(
      `SELECT wi.worksheet_id, w.goal_id, w.code, wi.item_id, i.pack, i.type, c.title, c.mastery_criteria
         FROM worksheet_items wi JOIN worksheets w ON w.id = wi.worksheet_id JOIN items i ON i.id = wi.item_id JOIN concepts c ON c.id = i.concept_id
        WHERE NOT EXISTS (SELECT 1 FROM worksheet_items started JOIN attempts a ON a.item_id = started.item_id WHERE started.worksheet_id = wi.worksheet_id)`,
    );
    const drop = rows.filter((r) => !keep({ pack: r.pack, type: r.type }, { title: r.title, masteryCriteria: r.mastery_criteria }) && untouched({ goalId: r.goal_id, code: r.code }));
    this.db.tx(() => {
      for (const r of drop) {
        this.db.run("DELETE FROM worksheet_items WHERE worksheet_id = ? AND item_id = ?", r.worksheet_id, r.item_id);
        this.db.run("UPDATE worksheets SET asked = asked - 1 WHERE id = ? AND asked IS NOT NULL", r.worksheet_id);
      }
    });
    return drop.length;
  }

  /** Remove a worksheet. Its problems stay with their concepts, as practice problems (answers given count as they did). */
  deleteWorksheet(id: string): void {
    const w = this.worksheet(id);
    this.db.run("DELETE FROM worksheets WHERE id = ?", w.id);
    this.addJournal(w.goalId, "practice", `Worksheet "${w.title}" deleted; its problems stay as practice.`);
  }

  /** The ids of a concept's items that belong to a worksheet: they are answered there, not on the practice page. */
  worksheetItemIds(conceptId: string): Set<string> {
    return new Set(this.db.all<{ id: string }>("SELECT i.id FROM items i JOIN worksheet_items w ON w.item_id = i.id WHERE i.concept_id = ?", conceptId).map((r) => r.id));
  }

  items(conceptId: string): ItemRow[] {
    return this.db
      .all<{ id: string; concept_id: string; pack: string; type: string; body: string; difficulty: number; model: string | null; created_at: string }>(
        "SELECT * FROM items WHERE concept_id = ? AND retired_at IS NULL ORDER BY created_at, rowid",
        conceptId,
      )
      .map((r) => this.toItem(r));
  }

  private toItem(r: { id: string; concept_id: string; pack: string; type: string; body: string; difficulty: number; model: string | null; created_at: string; assessment_id?: string | null }): ItemRow {
    const attempts = this.db
      .all<{ id: number; kind: "answer" | "reveal"; response: string | null; working: string | null; score: number; correct: number; feedback: string | null; model: string | null; ts: string; ap_reason: string | null; ap_original: number | null; ap_feedback: string | null; ap_model: string | null; ap_ts: string | null }>(
        `SELECT a.id, a.kind, a.response, a.working, a.score, a.correct, a.feedback, a.model, a.ts,
                p.reason AS ap_reason, p.original_score AS ap_original, p.feedback AS ap_feedback, p.model AS ap_model, p.ts AS ap_ts
         FROM attempts a LEFT JOIN appeals p ON p.attempt_id = a.id WHERE a.item_id = ? ORDER BY a.ts, a.id`,
        r.id,
      )
      .map(({ ap_reason, ap_original, ap_feedback, ap_model, ap_ts, ...a }) => ({
        ...a,
        correct: !!a.correct,
        appeal: ap_ts ? { reason: ap_reason, originalScore: ap_original!, feedback: ap_feedback!, model: ap_model, ts: ap_ts } : null,
      }));
    const assessmentId = r.assessment_id ?? null;
    const examOpen =
      !!assessmentId &&
      !!this.db.get(
        "SELECT 1 FROM assessments WHERE id = ? AND status IN ('preparing','open') UNION ALL SELECT 1 FROM standing_exams WHERE id = ? AND status IN ('preparing','open','grading')",
        assessmentId,
        assessmentId,
      );
    return { id: r.id, conceptId: r.concept_id, pack: r.pack, type: r.type, body: JSON.parse(r.body), difficulty: r.difficulty, model: r.model, createdAt: r.created_at, attempts, assessmentId, examOpen };
  }

  /**
   * Record an answer or a reveal. Only the first one per item counts as mastery evidence, so
   * retrying after seeing feedback (or the solution) can't inflate the estimate.
   */
  recordAttempt(
    itemId: string,
    a: { kind: "answer" | "reveal"; response: string | null; /** The steps written above the answer (PW1). */ working?: string | null; score: number; correct: boolean; feedback: string | null; grader?: Grader; model?: string | null; /** A mark made by hand from paper (WS3): the person marking saw the work, so it counts in full whatever the problem's type, and the evidence says so. */ byHand?: boolean },
  ): {
    counted: boolean;
    mastery: MasteryEstimate | null;
  } {
    return this.db.tx(() => {
      const item = this.item(itemId);
      const first = item.attempts.length === 0;
      this.db.run(
        "INSERT INTO attempts (item_id, kind, response, working, score, correct, feedback, model, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        itemId,
        a.kind,
        a.response,
        a.working ?? null,
        a.score,
        a.correct ? 1 : 0,
        a.feedback,
        a.model ?? null,
        this.iso(),
      );
      // Exam answers count when the assessment is finished, so nothing about the grade shows meanwhile.
      if (!first || item.examOpen) return { counted: false, mastery: null };
      const mastery = this.recordEvidence(item.conceptId, {
        kind: a.kind === "reveal" ? "revealed" : item.type === "code" ? "code" : item.type === "short" ? "explain" : item.type === "essay" || item.type === "revise" ? "writing" : "problem",
        score: a.score,
        grader: a.grader ?? "deterministic",
        artifactRef: `item:${itemId}`,
        weight: a.byHand ? 1 : itemWeight(item.type),
        ...(a.byHand ? { note: "marked by hand" } : {}),
      });
      return { counted: true, mastery };
    });
  }

  /**
   * Record a second opinion on a model-graded answer. It replaces the attempt's grade (up or down),
   * and if that attempt was the item's first (the one that counts), its mastery evidence too.
   */
  appealAttempt(
    itemId: string,
    attemptId: number,
    a: { reason: string | null; score: number; correct: boolean; feedback: string; model: string | null },
  ): { mastery: MasteryEstimate | null } {
    return this.db.tx(() => {
      const item = this.item(itemId);
      const attempt = item.attempts.find((x) => x.id === attemptId);
      if (!attempt) throw new StateError("not_found", "Answer not found.");
      if (attempt.appeal) throw new StateError("conflict", "This answer already has a second opinion.");
      this.db.run(
        "INSERT INTO appeals (attempt_id, reason, original_score, score, correct, feedback, model, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        attemptId,
        a.reason,
        attempt.score,
        a.score,
        a.correct ? 1 : 0,
        a.feedback,
        a.model,
        this.iso(),
      );
      this.db.run("UPDATE attempts SET score = ?, correct = ? WHERE id = ?", a.score, a.correct ? 1 : 0, attemptId);
      if (item.attempts[0]?.id !== attemptId) return { mastery: null };
      return { mastery: this.rescoreEvidence(item.conceptId, `item:${itemId}`, a.score) };
    });
  }

  // ---------- study sessions ----------

  /** `shelved`: built by the lesson queue, kept apart from the goal's current lesson until it is started (QU1). */
  createSession(goalId: string, inputsHash: string, blueprint: unknown, shelved = false): string {
    const id = randomUUID();
    this.db.run(
      "INSERT INTO sessions (id, goal_id, status, inputs_hash, blueprint, progress, created_at, shelved) VALUES (?, ?, 'preparing', ?, ?, '{}', ?, ?)",
      id,
      goalId,
      inputsHash,
      JSON.stringify(blueprint),
      this.iso(),
      shelved ? 1 : 0,
    );
    return id;
  }

  /**
   * A lesson on the shelf for this concept (and this focus, or none): one the queue built (QU1), or one set aside
   * when another lesson was opened (PK1). One under way comes first. One set aside is found whatever its focus when
   * none is asked for: its row's Continue or Start goes back to it.
   */
  shelvedSession(goalId: string, conceptId: string, context: string | null): SessionRow | undefined {
    const r = this.db.get<{ id: string }>(
      `SELECT id FROM sessions WHERE goal_id = ? AND shelved = 1 AND status IN ('ready', 'active') AND json_extract(blueprint, '$.focus.conceptId') = ?
         AND (coalesce(json_extract(blueprint, '$.context'), '') = coalesce(?, '') OR (json_extract(blueprint, '$.queued') IS NULL AND ? IS NULL))
       ORDER BY status = 'active' DESC, created_at LIMIT 1`,
      goalId,
      conceptId,
      context,
      context,
    );
    return r ? this.session(r.id) : undefined;
  }

  /** Set a lesson aside (PK1): another lesson of the goal was opened. It keeps where the learner got to. */
  parkSession(id: string): void {
    this.db.run("UPDATE sessions SET shelved = 1 WHERE id = ?", id);
  }

  /**
   * Throw away the lesson set aside on this concept (PK2) that its row stands for: the one under way first, as
   * `shelvedSession` finds it. How many were thrown away (0 or 1).
   */
  discardParked(goalId: string, conceptId: string): number {
    return this.db.run(
      `UPDATE sessions SET status = 'discarded' WHERE id = (
         SELECT id FROM sessions WHERE goal_id = ? AND shelved = 1 AND status IN ('ready', 'active')
           AND json_extract(blueprint, '$.queued') IS NULL AND json_extract(blueprint, '$.focus.conceptId') = ?
         ORDER BY status = 'active' DESC, created_at LIMIT 1)`,
      goalId,
      conceptId,
    ).changes;
  }

  /** The lessons set aside on a goal (PK1), not the queue's, oldest first. */
  parkedLessons(goalId: string): SessionRow[] {
    return this.db
      .all<{ id: string }>(
        `SELECT id FROM sessions WHERE goal_id = ? AND shelved = 1 AND status IN ('ready', 'active') AND json_extract(blueprint, '$.queued') IS NULL
           AND json_extract(blueprint, '$.focus.conceptId') IS NOT NULL ORDER BY created_at`,
        goalId,
      )
      .map((r) => this.session(r.id));
  }

  /**
   * Take a queued lesson off the shelf: it becomes the goal's current lesson, as of now (`inputsHash`: what it is
   * up to date with from here on), and is judged like any other from then on.
   */
  unshelveSession(id: string, inputsHash: string): SessionRow {
    this.db.run("UPDATE sessions SET shelved = 0, inputs_hash = ?, blueprint = json_remove(blueprint, '$.queued') WHERE id = ?", inputsHash, id);
    return this.session(id);
  }

  // ---------- the lesson queue (QU1) ----------

  /** Every learner's queued lessons, in the order they are built. */
  lessonQueue(): QueueRow[] {
    return this.db
      .all<QueueDbRow>(
        `SELECT q.*, g.slug, g.statement, g.learner_id, l.name AS learner_name, c.title
           FROM lesson_queue q JOIN goals g ON g.id = q.goal_id JOIN concepts c ON c.id = q.concept_id
           LEFT JOIN learners l ON l.id = g.learner_id
          ORDER BY q.position, q.created_at`,
      )
      .map(toQueueRow);
  }

  queueItemExists(id: string): boolean {
    return !!this.db.get("SELECT 1 FROM lesson_queue WHERE id = ?", id);
  }

  queueItem(id: string): QueueRow {
    const row = this.lessonQueue().find((q) => q.id === id);
    if (!row) throw new StateError("not_found", "That lesson isn't in the queue.");
    return row;
  }

  /** Add a lesson to the end of the queue. */
  enqueueLesson(goalId: string, conceptId: string, context: string | null): QueueRow {
    const id = randomUUID();
    const last = this.db.get<{ p: number | null }>("SELECT MAX(position) AS p FROM lesson_queue")!.p ?? 0;
    this.db.run(
      "INSERT INTO lesson_queue (id, goal_id, concept_id, context, position, state, created_at) VALUES (?, ?, ?, ?, ?, 'waiting', ?)",
      id,
      goalId,
      conceptId,
      context,
      last + 1,
      this.iso(),
    );
    return this.queueItem(id);
  }

  updateQueueItem(id: string, patch: Partial<{ state: QueueState; stage: string | null; message: string | null; sessionId: string | null }>): void {
    const sets: string[] = [];
    const values: (string | null)[] = [];
    if (patch.state) (sets.push("state = ?"), values.push(patch.state));
    if ("stage" in patch) (sets.push("stage = ?"), values.push(patch.stage ?? null));
    if ("message" in patch) (sets.push("message = ?"), values.push(patch.message ?? null));
    if ("sessionId" in patch) (sets.push("session_id = ?"), values.push(patch.sessionId ?? null));
    if (sets.length) this.db.run(`UPDATE lesson_queue SET ${sets.join(", ")} WHERE id = ?`, ...values, id);
  }

  /** Take a lesson out of the queue; a lesson it built and nobody started goes with it. */
  dequeueLesson(id: string): void {
    const row = this.db.get<{ session_id: string | null }>("SELECT session_id FROM lesson_queue WHERE id = ?", id);
    if (row?.session_id) this.db.run("UPDATE sessions SET status = 'discarded' WHERE id = ? AND shelved = 1 AND status IN ('ready','preparing','failed')", row.session_id);
    this.db.run("DELETE FROM lesson_queue WHERE id = ?", id);
  }

  /** Move a lesson one place earlier (-1) or later (1) in the queue. */
  moveQueueItem(id: string, by: -1 | 1): void {
    const rows = this.lessonQueue();
    const at = rows.findIndex((r) => r.id === id);
    const other = rows[at + by];
    if (at < 0 || !other) return;
    this.db.run("UPDATE lesson_queue SET position = ? WHERE id = ?", other.position, id);
    this.db.run("UPDATE lesson_queue SET position = ? WHERE id = ?", rows[at]!.position, other.id);
  }

  /**
   * The queue as it stands: a lesson it built that has since been started (or thrown away) has left it, and one
   * left "building" when the app last stopped waits to be built again.
   */
  tidyLessonQueue(restarting = false): void {
    // A queued lesson made unneeded by a lesson on the same concept started after it was built (studied another
    // way): thrown away, and out of the queue.
    const superseded = `SELECT q.id FROM lesson_queue q JOIN sessions s ON s.id = q.session_id
       WHERE q.state = 'ready' AND s.shelved = 1 AND EXISTS (
         SELECT 1 FROM sessions o WHERE o.goal_id = q.goal_id AND o.id != q.session_id AND o.started_at IS NOT NULL
           AND json_extract(o.blueprint, '$.focus.conceptId') = q.concept_id AND o.started_at > q.created_at
           AND coalesce(json_extract(o.blueprint, '$.context'), '') = coalesce(q.context, ''))`;
    this.db.run(`UPDATE sessions SET status = 'discarded' WHERE id IN (SELECT session_id FROM lesson_queue WHERE id IN (${superseded}))`);
    this.db.run(`DELETE FROM lesson_queue WHERE id IN (${superseded})`);
    this.db.run(
      `DELETE FROM lesson_queue WHERE state = 'ready'
         AND (session_id IS NULL OR NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = lesson_queue.session_id AND s.shelved = 1 AND s.status = 'ready'))`,
    );
    if (restarting) this.db.run("UPDATE lesson_queue SET state = 'waiting', stage = NULL WHERE state = 'building'");
    // A queued lesson whose place in the queue is gone (its concept was removed with a roadmap change, say), or one
    // left half-built when the app stopped: thrown away.
    this.db.run(
      `UPDATE sessions SET status = 'discarded' WHERE shelved = 1 AND (status = 'ready' ${restarting ? "OR status = 'preparing'" : ""})
         AND json_extract(blueprint, '$.queued') IS NOT NULL AND id NOT IN (SELECT session_id FROM lesson_queue WHERE session_id IS NOT NULL)`,
    );
    // A lesson set aside (PK1) whose concept is gone (the roadmap was changed): nothing leads back to it.
    this.db.run(
      `UPDATE sessions SET status = 'discarded' WHERE shelved = 1 AND status IN ('ready', 'active') AND json_extract(blueprint, '$.queued') IS NULL
         AND NOT EXISTS (SELECT 1 FROM concepts c WHERE c.id = json_extract(sessions.blueprint, '$.focus.conceptId'))`,
    );
  }

  updateSession(
    id: string,
    patch: Partial<{ status: SessionStatus; assets: unknown; progress: Record<string, unknown>; error: string | null; summary: unknown; preparedAt: boolean; startedAt: boolean; endedAt: boolean }>,
  ): SessionRow {
    const sets: string[] = [];
    const values: (string | null)[] = [];
    const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
    if (patch.status) (sets.push("status = ?"), values.push(patch.status));
    if ("assets" in patch) (sets.push("assets = ?"), values.push(json(patch.assets)));
    if (patch.progress) (sets.push("progress = ?"), values.push(json(patch.progress)));
    if ("error" in patch) (sets.push("error = ?"), values.push(patch.error ?? null));
    if ("summary" in patch) (sets.push("summary = ?"), values.push(json(patch.summary)));
    for (const [flag, col] of [["preparedAt", "prepared_at"], ["startedAt", "started_at"], ["endedAt", "ended_at"]] as const) {
      if (patch[flag]) (sets.push(`${col} = ?`), values.push(this.iso()));
    }
    if (sets.length) this.db.run(`UPDATE sessions SET ${sets.join(", ")} WHERE id = ?`, ...values, id);
    return this.session(id);
  }

  session(id: string): SessionRow {
    const r = this.db.get<Record<string, string | null>>("SELECT * FROM sessions WHERE id = ?", id);
    if (!r) throw new StateError("not_found", "Lesson not found.");
    const parse = (v: string | null) => (v ? JSON.parse(v) : null);
    return {
      id: r.id!,
      goalId: r.goal_id!,
      status: r.status as SessionStatus,
      inputsHash: r.inputs_hash!,
      blueprint: parse(r.blueprint!),
      assets: parse(r.assets ?? null),
      progress: parse(r.progress ?? null) ?? {},
      error: r.error ?? null,
      summary: parse(r.summary ?? null),
      createdAt: r.created_at!,
      preparedAt: r.prepared_at ?? null,
      startedAt: r.started_at ?? null,
      endedAt: r.ended_at ?? null,
    };
  }

  /** The session the learner would open next: active, else ready, else preparing, else failed. */
  currentSession(goalId: string): SessionRow | undefined {
    const r = this.db.get<{ id: string }>(
      `SELECT id FROM sessions WHERE goal_id = ? AND shelved = 0 AND status IN ('active','ready','preparing','failed')
       ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'ready' THEN 1 WHEN 'preparing' THEN 2 ELSE 3 END, created_at DESC LIMIT 1`,
      goalId,
    );
    return r ? this.session(r.id) : undefined;
  }

  /** Throw away prepared-but-unstarted sessions (stale or superseded). */
  discardUnstartedSessions(goalId: string, exceptId?: string): number {
    return this.db.run(
      "UPDATE sessions SET status = 'discarded' WHERE goal_id = ? AND shelved = 0 AND status IN ('ready','preparing','failed') AND id != ?",
      goalId,
      exceptId ?? "",
    ).changes;
  }

  /** The lessons finished on a goal, newest first (LS1): each can be read again as it was taken, at no cost. */
  finishedLessons(goalId: string): { id: string; conceptId: string; title: string; endedAt: string | null }[] {
    return this.db.all<{ id: string; conceptId: string; title: string; endedAt: string | null }>(
      `SELECT id, json_extract(blueprint, '$.focus.conceptId') AS conceptId, json_extract(blueprint, '$.focus.title') AS title, ended_at AS endedAt
         FROM sessions
        WHERE goal_id = ? AND status = 'done' AND json_extract(blueprint, '$.focus.conceptId') IS NOT NULL AND json_extract(assets, '$.lesson') IS NOT NULL
        ORDER BY coalesce(ended_at, created_at) DESC, rowid DESC`,
      goalId,
    );
  }

  doneSessions(goalId: string): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sessions WHERE goal_id = ? AND status = 'done'", goalId)!.n;
  }

  addTutorMessage(sessionId: string, role: "user" | "assistant", text: string): void {
    this.db.run("INSERT INTO tutor_messages (session_id, role, text, ts) VALUES (?, ?, ?, ?)", sessionId, role, text, this.iso());
  }

  tutorMessages(sessionId: string): { role: "user" | "assistant"; text: string; ts: string }[] {
    return this.db.all("SELECT role, text, ts FROM tutor_messages WHERE session_id = ? ORDER BY id", sessionId);
  }

  // ---------- journal ----------

  addJournal(goalId: string, kind: string, text: string): void {
    this.db.run("INSERT INTO journal (goal_id, ts, kind, text) VALUES (?, ?, ?, ?)", goalId, this.iso(), kind, text);
  }

  journal(goalId: string): JournalEntry[] {
    return this.db.all<JournalEntry>("SELECT ts, kind, text FROM journal WHERE goal_id = ? ORDER BY ts, id", goalId);
  }
}
