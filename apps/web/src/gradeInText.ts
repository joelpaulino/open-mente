import type { SchoolGrade } from "./api.ts";

const WORDS: Record<string, SchoolGrade> = { first: "1", second: "2", third: "3", fourth: "4", fifth: "5", sixth: "6", seventh: "7", eighth: "8", ninth: "9", tenth: "10", eleventh: "11", twelfth: "12" };
const ORDINAL = "(?:\\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)";
const JOIN = "\\s*(?:and|or|to|through|thru|&|/|-|–|—|→)\\s*";
/** Several grades at once ("6th to 8th grade", "grade 7 and 8", "grades 6-8"): there is no telling which one is meant. */
const SEVERAL = new RegExp(`${ORDINAL}${JOIN}${ORDINAL}[- ]grade|\\bgrades?[- ]\\d{1,2}(?:st|nd|rd|th)?${JOIN}\\d|\\bgrades\\b|${ORDINAL}[- ]grade\\w*${JOIN}${ORDINAL}`);
/** The grade is someone's job, not the learner's ("I teach 5th grade"), or before kindergarten. */
const NOT_THE_LEARNER = /\bteach(?:er|ers|es|ing)?\b|\bpre-?k/;

/**
 * The school grade a goal's own words name ("a 7th grade math course", "for my second grader", "Grade 4
 * fractions", "kindergarten counting"), or null. Used to set the goal form's Grade menu before it is touched,
 * so a goal written for a grade is taught and shown for that grade without a second step. English only.
 *
 * It errs toward none: "grade 4" counts only where it reads as a school grade (at the start, or after
 * "for", "in" or "of"), since "get a grade 9 in GCSE maths" and "grade 5 piano" are marks and levels; and
 * several grades, or a grade that is the writer's job, set nothing.
 */
export function gradeInText(text: string): SchoolGrade | null {
  const t = text.toLowerCase().replace(/\s+/g, " ").trim();
  if (SEVERAL.test(t) || NOT_THE_LEARNER.test(t)) return null;
  // ("grade 2 to grade 4": two of them, wherever they stand.)
  if (new Set([...t.matchAll(/\bgrade[- ](\d{1,2})\b/g)].map((m) => m[1])).size > 1) return null;
  const found = new Set<SchoolGrade>();
  if (/\bkindergart(?:en|ner|ener)s?\b/.test(t)) found.add("K");
  for (const m of t.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)[- ]grade(?:r|rs)?\b/g)) add(found, m[1]!);
  for (const m of t.matchAll(/(?:^|\b(?:for|in|of) )grade[- ](\d{1,2})\b(?![.,]?\d|%| ?points?| ?percent)/g)) add(found, m[1]!);
  for (const m of t.matchAll(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)[- ]grade(?:r|rs)?\b/g)) found.add(WORDS[m[1]!]!);
  return found.size === 1 ? [...found][0]! : null;
}

function add(found: Set<SchoolGrade>, digits: string): void {
  const n = Number(digits);
  if (n >= 1 && n <= 12) found.add(String(n) as SchoolGrade);
}
