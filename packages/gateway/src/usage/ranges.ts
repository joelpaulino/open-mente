export const RANGES = ["week", "month", "30d", "all"] as const;
export type Range = (typeof RANGES)[number];

/** UTC instant of local midnight on `y-m-d` in `timeZone`. */
export function zonedMidnight(y: number, m: number, d: number, timeZone: string): Date {
  const guess = Date.UTC(y, m - 1, d);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(new Date(guess))
    .reduce<Record<string, number>>((acc, p) => (p.type === "literal" ? acc : { ...acc, [p.type]: Number(p.value) }), {});
  const asLocal = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!);
  return new Date(guess - (asLocal - guess));
}

/** [from, to) for a named range in the learner's time zone. Weeks start on Monday. */
export function rangeBounds(range: Range, now: Date, timeZone: string): { from: string; to: string } {
  const to = new Date(now.getTime() + 1).toISOString();
  const local = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(now);
  const get = (t: string) => local.find((p) => p.type === t)!.value;
  const [y, m, d] = [Number(get("year")), Number(get("month")), Number(get("day"))];
  if (range === "all") return { from: "0000", to };
  if (range === "month") return { from: zonedMidnight(y, m, 1, timeZone).toISOString(), to };
  const back = range === "30d" ? 29 : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday"));
  const start = new Date(Date.UTC(y, m - 1, d - back));
  return { from: zonedMidnight(start.getUTCFullYear(), start.getUTCMonth() + 1, start.getUTCDate(), timeZone).toISOString(), to };
}
