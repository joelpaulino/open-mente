import type { PlanResult } from "../../src/planner/planner.ts";
import type { Fit } from "../../src/planner/timefit.ts";

export interface Expectations {
  concepts?: [number, number];
  /** Each group passes if any of its keywords appears in a concept title, criteria or anchor. */
  mustCover?: string[][];
  /** Each syllabus unit (any-of keywords) must be covered by a concept's anchorRef or title. */
  syllabusUnits?: string[][];
  packsOnly?: string[];
  packsInclude?: string[];
  minTotalHours?: number;
  /** Soft: expected feasibility for the given hours/deadline. */
  fit?: Fit[];
}

export interface Check {
  name: string;
  pass: boolean;
  hard: boolean;
  detail?: string;
}

const lc = (s: string | null | undefined) => (s ?? "").toLowerCase();

/** Deterministic properties a good roadmap must have (DESIGN §8.5). */
export function checkPlan(result: PlanResult, expect: Expectations): Check[] {
  const { draft, timeFit } = result;
  const checks: Check[] = [];
  const text = draft.concepts.map((c) => lc(`${c.title} ${c.masteryCriteria} ${c.anchorRef}`));
  const covered = (group: string[]) => text.some((t) => group.some((k) => t.includes(k.toLowerCase())));

  if (expect.concepts) {
    const [min, max] = expect.concepts;
    const n = draft.concepts.length;
    checks.push({ name: "concept count", pass: n >= min && n <= max, hard: true, detail: `${n} (want ${min}–${max})` });
  }
  for (const group of expect.mustCover ?? []) {
    checks.push({ name: `covers ${group[0]}`, pass: covered(group), hard: true });
  }
  for (const unit of expect.syllabusUnits ?? []) {
    const anchors = draft.concepts.map((c) => lc(`${c.anchorRef} ${c.title}`));
    const pass = anchors.some((a) => unit.some((k) => a.includes(k.toLowerCase())));
    checks.push({ name: `syllabus: ${unit[0]}`, pass, hard: true });
  }
  if (expect.packsOnly) {
    const bad = draft.concepts.filter((c) => !expect.packsOnly!.includes(c.pack));
    checks.push({ name: "packs only " + expect.packsOnly.join("/"), pass: bad.length === 0, hard: true, detail: bad.map((c) => `${c.key}:${c.pack}`).join(", ") || undefined });
  }
  for (const p of expect.packsInclude ?? []) {
    checks.push({ name: `uses ${p} pack`, pass: draft.concepts.some((c) => c.pack === p), hard: true });
  }
  if (expect.minTotalHours) {
    checks.push({ name: `≥ ${expect.minTotalHours} h total`, pass: timeFit.totalHours >= expect.minTotalHours, hard: true, detail: `${timeFit.totalHours} h` });
  }
  if (expect.fit) {
    checks.push({ name: `fit ${expect.fit.join("/")}`, pass: expect.fit.includes(timeFit.fit), hard: false, detail: timeFit.fit });
  }
  checks.push({ name: "capstone rubric ≥ 3", pass: draft.capstone.rubric.length >= 3, hard: false, detail: String(draft.capstone.rubric.length) });
  return checks;
}
