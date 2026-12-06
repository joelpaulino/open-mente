import type { Store } from "../state/store.ts";

/** How far back missed study times are counted, and how many make a nudge (strict mode, DESIGN §10). */
export const MISSED_WINDOW_DAYS = 14;
export const MISSED_NUDGE_AT = 2;
/** A session started this close to a study time counts as keeping it. */
const GRACE_MS = 3 * 3600_000;

/**
 * Study times in the last two weeks (since the goal was created) that ended without a session of
 * this goal being started around them. Times are computed in the learner's time zone.
 */
export function missedStudyTimes(store: Store, goalId: string, now: Date): { missed: number; scheduled: number; nudge: boolean } {
  const goal = store.getGoal(goalId);
  const profile = store.learnerOf(goal.id);
  if (!profile.slots.length) return { missed: 0, scheduled: 0, nudge: false };
  const since = Math.max(now.getTime() - MISSED_WINDOW_DAYS * 86_400_000, new Date(goal.createdAt).getTime());
  // Study times belong to the learner, not to one goal: studying any of their goals keeps the slot.
  const started = store.db.all<{ started_at: string }>("SELECT started_at FROM sessions WHERE started_at IS NOT NULL AND goal_id IN (SELECT id FROM goals WHERE learner_id = ?)", goal.learnerId).map((r) => new Date(r.started_at).getTime());

  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: profile.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const local = (t: number) => Object.fromEntries(fmt.formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  /** UTC instant of a local wall-clock time (two passes, so it's right across DST changes). */
  const toUtc = (wall: number) => {
    let t = wall;
    for (let i = 0; i < 2; i++) {
      const p = local(t);
      t += wall - Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!);
    }
    return t;
  };
  // Walk calendar days in the learner's zone (not 24h steps, which skip or repeat days around DST).
  const today = local(now.getTime());
  let missed = 0;
  let scheduled = 0;
  for (let day = 0; day <= MISSED_WINDOW_DAYS; day++) {
    const date = new Date(Date.UTC(+today.year!, +today.month! - 1, +today.day! - day));
    for (const s of profile.slots.filter((x) => x.weekday === date.getUTCDay())) {
      const [h, m] = s.start.split(":").map(Number);
      const start = toUtc(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), h!, m!));
      const end = start + s.minutes * 60_000;
      // Only once the grace period has passed can a study time count as missed.
      if (start < since || end + GRACE_MS > now.getTime()) continue;
      scheduled++;
      if (!started.some((x) => x >= start - GRACE_MS && x <= end + GRACE_MS)) missed++;
    }
  }
  return { missed, scheduled, nudge: missed >= MISSED_NUDGE_AT };
}
