import { sourcesFor } from "../library/library.ts";
import { createHash } from "node:crypto";
import { bandOf } from "../learner/band.ts";
import { packFor } from "../packs/registry.ts";
import type { ConceptView, Goal, Profile, Store } from "../state/store.ts";

/**
 * What the next study session covers — decided by code from the learner's state (DESIGN §8.4),
 * before any model writes material for it.
 */
export interface Blueprint {
  goalId: string;
  focus: { conceptId: string; title: string; pack: string; status: ConceptView["status"]; masteryCriteria: string } | null;
  /** Misconceptions on the focus concept the lesson must address. */
  remediation: string[];
  minutes: number;
  plan: { reviewsMin: number; learnMin: number; checkMin: number; practiceMin: number };
  practiceCount: number;
  /** A refresher for something learned before (maintenance, or everything mastered), not a first lesson. */
  refresh?: boolean;
  /** The learner picked this concept ("Study"), instead of the roadmap's next one. */
  chosen?: boolean;
  /** What the learner asked this session to focus on, in their words (H1). */
  context?: string;
  /** Built ahead by the lesson queue (QU1): the learner asked for it, so it stays as built until it is started. */
  queued?: boolean;
  mode: Goal["mode"];
  nextSlot: { start: string; minutes: number } | null;
}

const DEFAULT_MINUTES = 45;

/** Items that fit the practice time: 3–6 quick ones, or 1–3 long ones (a piece of writing). */
export function practiceCountFor(practiceMin: number, minutesPerItem: number): number {
  const fit = Math.round(practiceMin / minutesPerItem);
  return minutesPerItem >= 10 ? Math.max(1, Math.min(3, fit)) : Math.max(3, Math.min(6, fit));
}

/** The learner's next study time at or after `now` (a slot that started ≤30 min ago still counts). */
export function nextSlot(profile: Profile | null, at: Date): { start: string; minutes: number } | null {
  if (!profile?.slots.length) return null;
  // Whole minutes: slot times are on the minute, so the same slot always has the same start.
  const now = new Date(Math.floor(at.getTime() / 60_000) * 60_000);
  const tz = profile.timezone;
  // Local wall-clock parts for "now" in the learner's time zone.
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday ?? "Sun");
  const nowMin = weekday * 1440 + Number(parts.hour) * 60 + Number(parts.minute);
  let best: { delta: number; minutes: number } | null = null;
  for (const s of profile.slots) {
    const [h, m] = s.start.split(":").map(Number);
    let delta = s.weekday * 1440 + h! * 60 + m! - nowMin;
    if (delta < -30) delta += 7 * 1440;
    if (!best || delta < best.delta) best = { delta, minutes: s.minutes };
  }
  return best ? { start: new Date(now.getTime() + best.delta * 60_000).toISOString(), minutes: best.minutes } : null;
}

/**
 * Focus: the earliest concept in progress, else the earliest ready one (the frontier). Relaxed
 * goals may continue past unmastered prerequisites only when nothing is ready.
 */
function pickFocus(concepts: ConceptView[], mode: Goal["mode"]): ConceptView | null {
  return (
    concepts.find((c) => c.status === "in_progress") ??
    concepts.find((c) => c.status === "ready") ??
    (mode === "relaxed" ? (concepts.find((c) => c.status === "locked") ?? null) : null)
  );
}

/**
 * Maintenance (P3): the concept practiced longest ago (never practiced first), so a goal whose
 * point is keeping knowledge fresh cycles through everything. Also used once a goal is fully
 * mastered, instead of having nothing to study.
 */
function pickStale(store: Store, concepts: ConceptView[]): ConceptView | null {
  if (concepts.length === 0) return null;
  const last = new Map(
    store.db
      .all<{ concept_id: string; ts: string }>(
        `SELECT concept_id, MAX(ts) AS ts FROM evidence WHERE concept_id IN (${concepts.map(() => "?").join(",")}) GROUP BY concept_id`,
        ...concepts.map((c) => c.id),
      )
      .map((r) => [r.concept_id, r.ts]),
  );
  return [...concepts].sort((a, b) => (last.get(a.id) ?? "").localeCompare(last.get(b.id) ?? ""))[0]!;
}

/**
 * The session's plan. `chosenId`: the learner picked this concept to study (relaxed mode: any
 * concept, in any order; strict: one that's open) — the session is about it, and a mastered one
 * gets a refresher.
 */
export function buildBlueprint(store: Store, goalId: string, now: Date, chosenId?: string | null, context?: string | null): Blueprint {
  const goal = store.getGoal(goalId);
  const profile = store.learnerOf(goal.id);
  const all = store.concepts(goal.id);
  const chosen = chosenId ? (all.find((c) => c.id === chosenId && !c.subgoal && !c.big && !c.sameAs) ?? null) : null;
  // Optional concepts (beyond a lowered target) are studied only when the learner picks them.
  // Concepts broken down into their own roadmap (H2) are studied there, not in this goal's sessions.
  // Nor are big topics (H3) that don't have one yet: they wait for "Plan this topic".
  // Nor concepts that are the same as one in another goal (D93): they are studied there.
  const concepts = all.filter((c) => !c.optional && !c.subgoal && !c.big && !c.sameAs);
  // Maintenance goals refresh the stalest concept; any goal with nothing left to learn does too.
  // When the roadmap's frontier is inside a sub-goal (a broken-down concept that's open), this goal has
  // nothing of its own to teach next: relaxed mode doesn't skip past it to something locked.
  const insideSubgoal = all.some((c) => (c.subgoal || c.big || c.sameAs) && !c.optional && (c.status === "ready" || c.status === "in_progress"));
  const open = concepts.some((c) => c.status === "ready" || c.status === "in_progress");
  const frontier = chosen ? null : goal.kind === "maintenance" ? null : insideSubgoal && !open ? null : pickFocus(concepts, goal.mode);
  const refresh = chosen
    ? chosen.status === "mastered"
    : // A refresher only once everything required is mastered, topics with their own roadmap included.
      concepts.length > 0 && (goal.kind === "maintenance" || all.filter((c) => !c.optional).every((c) => c.status === "mastered"));
  const focus = chosen ?? frontier ?? (refresh ? pickStale(store, concepts) : null);
  const slot = nextSlot(profile, now);
  const minutes = slot?.minutes ?? DEFAULT_MINUTES;
  // Reviews first (capped), then the new material; practice gets the largest share for math.
  const reviewsMin = Math.min(10, Math.round(minutes * 0.15));
  const rest = minutes - reviewsMin;
  // Packs with practice (math, science, programming) give practice the largest share; others lean on the lesson.
  const pack = focus ? packFor(focus) : undefined;
  const math = !!pack;
  const plan = math
    ? { reviewsMin, learnMin: Math.round(rest * 0.4), checkMin: Math.round(rest * 0.15), practiceMin: rest - Math.round(rest * 0.4) - Math.round(rest * 0.15) }
    : { reviewsMin, learnMin: Math.round(rest * 0.6), checkMin: rest - Math.round(rest * 0.6), practiceMin: 0 };
  // A lesson written for a grade is no longer than its band's (D100): the plan says so, and the session is that much shorter
  // (a young learner's study time isn't filled up with more practice instead).
  const band = bandOf(goal.audienceGrade);
  if (band && plan.learnMin > band.lessonMinutes) plan.learnMin = band.lessonMinutes;
  return {
    goalId: goal.id,
    focus: focus ? { conceptId: focus.id, title: focus.title, pack: focus.pack, status: focus.status, masteryCriteria: focus.masteryCriteria } : null,
    remediation: focus ? [...focus.openMisconceptions].sort() : [],
    minutes,
    plan,
    practiceCount: pack ? practiceCountFor(plan.practiceMin, pack.minutesPerItem ?? 5) : 0,
    refresh,
    ...(chosen ? { chosen: true } : {}),
    ...(context?.trim() && focus ? { context: context.trim() } : {}),
    mode: goal.mode,
    nextSlot: slot,
  };
}

/**
 * What prepared material depends on. If it changes (focus moves on, a new misconception, mastery
 * shifts noticeably), prepared assets are stale and get rebuilt (DESIGN §8.4 step 6).
 */
export function inputsHash(store: Store, bp: Blueprint, nudge: number | "none" = 0): string {
  const focus = bp.focus ? store.concepts(bp.goalId).find((c) => c.id === bp.focus!.conceptId) : undefined;
  const own = bp.focus ? sourcesFor(store, bp.focus.conceptId) : { sources: [], reading: null };
  const key = {
    focus: bp.focus?.conceptId ?? null,
    // In fifths. `nudge` asks for the hash a neighbouring estimate would give (so many fifths away), or no estimate at all ("none"): see `isFresh`.
    estimate: nudge === "none" || focus?.mastery.estimate === null || focus?.mastery.estimate === undefined ? null : (Math.round(focus.mastery.estimate * 5) + nudge) / 5,
    remediation: bp.remediation,
    refresh: bp.refresh ?? false,
    // Left out unless set, so sessions prepared before "Study" keep their hash.
    ...(bp.chosen ? { chosen: true } : {}),
    ...(bp.context ? { context: bp.context } : {}),
    // The grade it was written for (D100): a lesson prepared before the grade was set or changed is made again. Left out when there is none.
    ...(store.getGoal(bp.goalId).audienceGrade ? { grade: store.getGoal(bp.goalId).audienceGrade } : {}),
    practiceCount: bp.practiceCount,
    mode: bp.mode,
    // The learner's sources for the focus (N1): attaching one, or assigning a reading, makes a prepared
    // lesson stale. Left out when there are none, so sessions prepared before N1 keep their hash.
    // Their content counts too: pasting a passage or fixing a link must rebuild the lesson that used the old one.
    ...(own.sources.length
      ? {
          sources: own.sources.map((x) => createHash("sha256").update(JSON.stringify([x.id, x.kind, x.title, x.url, x.locator, x.note, x.excerpt])).digest("hex").slice(0, 12)),
          reading: own.reading?.id ?? null,
        }
      : {}),
  };
  return createHash("sha256").update(JSON.stringify(key)).digest("hex").slice(0, 16);
}
