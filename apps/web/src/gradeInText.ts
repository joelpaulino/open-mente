import type { SchoolGrade } from "./api.ts";

const WORDS: Record<string, SchoolGrade> = { first: "1", second: "2", third: "3", fourth: "4", fifth: "5", sixth: "6", seventh: "7", eighth: "8", ninth: "9", tenth: "10", eleventh: "11", twelfth: "12" };

/**
 * The school grade a goal's own words name ("a 7th grade math course", "for my second grader", "Grade 4
 * fractions", "kindergarten counting"), or null. Used to set the goal form's Grade menu before it is touched,
 * so a goal written for a grade is taught and shown for that grade without a second step. English only;
 * when two different grades are named there is no telling which is meant, so none is taken.
 */
export function gradeInText(text: string): SchoolGrade | null {
  const found = new Set<SchoolGrade>();
  const t = text.toLowerCase();
  if (/\bkindergart(en|ner|ener)s?\b/.test(t)) found.add("K");
  for (const m of t.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)[- ]grade(?:r|rs)?\b/g)) add(found, m[1]!);
  for (const m of t.matchAll(/\bgrade[- ](\d{1,2})\b/g)) add(found, m[1]!);
  for (const m of t.matchAll(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)[- ]grade(?:r|rs)?\b/g)) found.add(WORDS[m[1]!]!);
  return found.size === 1 ? [...found][0]! : null;
}

function add(found: Set<SchoolGrade>, digits: string): void {
  const n = Number(digits);
  if (n >= 1 && n <= 12) found.add(String(n) as SchoolGrade);
}
