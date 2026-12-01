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
export function missedStudyTimes(store: Store, goalId: string, now: Date): { missed: number; scheduled: number } {
  const profile = store.getProfile();
  if (!profile?.slots.length) return { missed: 0, scheduled: 0 };
  const goal = store.getGoal(goalId);
  const since = Math.max(now.getTime() - MISSED_WINDOW_DAYS * 86_400_000, new Date(goal.createdAt).getTime());
  const started = store.db
    .all<{ started_at: string }>("SELECT started_at FROM sessions WHERE goal_id = ? AND started_at IS NOT NULL", goalId)
    .map((r) => new Date(r.started_at).getTime());

  // Local midnight of each day in the window, then each slot on its weekday.
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: profile.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" });
  const local = (t: number) => Object.fromEntries(fmt.formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  const offsetAt = (t: number) => {
    const p = local(t);
    return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!) - Math.floor(t / 60_000) * 60_000;
  };
  let missed = 0;
  let scheduled = 0;
  for (let day = 0; day <= MISSED_WINDOW_DAYS; day++) {
    const t = now.getTime() - day * 86_400_000;
    const p = local(t);
    const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday!);
    for (const s of profile.slots.filter((x) => x.weekday === weekday)) {
      const [h, m] = s.start.split(":").map(Number);
      const wall = Date.UTC(+p.year!, +p.month! - 1, +p.day!, h!, m!);
      const start = wall - offsetAt(wall);
      const end = start + s.minutes * 60_000;
      if (start < since || end > now.getTime()) continue;
      scheduled++;
      if (!started.some((x) => x >= start - GRACE_MS && x <= end + GRACE_MS)) missed++;
    }
  }
  return { missed, scheduled };
}
