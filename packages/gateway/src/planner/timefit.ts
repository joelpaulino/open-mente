/**
 * Time fit (DESIGN §8.2 step 5). Deterministic: the model estimates hours per concept;
 * code decides whether the plan fits the learner's week and deadline.
 */

/** Reviews, checkpoints and re-teaching on top of first-time study. */
export const PRACTICE_OVERHEAD = 1.25;
/** Within this fraction of the available time counts as "tight". */
const TIGHT_MARGIN = 0.9;

export type Fit = "no_deadline" | "on_track" | "tight" | "infeasible";

export interface TimeFit {
  studyHours: number;
  totalHours: number;
  weeklyHours: number;
  weeks: number;
  projectedFinish: string;
  deadline: string | null;
  weeksAvailable: number | null;
  requiredWeeklyHours: number | null;
  fit: Fit;
  /** The goal asks for more hours a week than the learner's study times add up to. */
  overcommitted: boolean;
  profileWeeklyHours: number;
}

const DAY = 86_400_000;
const round1 = (x: number) => Math.round(x * 10) / 10;

export function timeFit(opts: {
  studyHours: number;
  weeklyHours: number;
  deadline: string | null;
  profileWeeklyHours: number;
  today?: Date;
}): TimeFit {
  const today = opts.today ?? new Date();
  const totalHours = opts.studyHours * PRACTICE_OVERHEAD;
  const weeks = totalHours / opts.weeklyHours;
  const projectedFinish = new Date(today.getTime() + Math.ceil(weeks * 7) * DAY).toISOString().slice(0, 10);

  let fit: Fit = "no_deadline";
  let weeksAvailable: number | null = null;
  let requiredWeeklyHours: number | null = null;
  if (opts.deadline) {
    weeksAvailable = Math.max(0, (new Date(`${opts.deadline}T23:59:59Z`).getTime() - today.getTime()) / (7 * DAY));
    const available = weeksAvailable * opts.weeklyHours;
    // Round up: applying the suggested hours must actually make the plan fit.
    requiredWeeklyHours = weeksAvailable > 0 ? Math.ceil((totalHours / weeksAvailable) * 10 - 1e-9) / 10 : Infinity;
    fit = totalHours > available ? "infeasible" : totalHours > available * TIGHT_MARGIN ? "tight" : "on_track";
  }

  return {
    studyHours: round1(opts.studyHours),
    totalHours: round1(totalHours),
    weeklyHours: opts.weeklyHours,
    weeks: round1(weeks),
    projectedFinish,
    deadline: opts.deadline,
    weeksAvailable: weeksAvailable === null ? null : round1(weeksAvailable),
    requiredWeeklyHours,
    fit,
    overcommitted: opts.profileWeeklyHours > 0 && opts.weeklyHours > opts.profileWeeklyHours + 1e-9,
    profileWeeklyHours: round1(opts.profileWeeklyHours),
  };
}
