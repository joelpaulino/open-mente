import type { SchoolGrade } from "../state/store.ts";

/**
 * Age bands (D100): a learner's school grade (or a goal's own) sets the band, and the band sets how
 * everything that learner reads is written. No grade: no band, and everything is written as before.
 */
export type BandId = "k2" | "35" | "68" | "912";

export interface Band {
  id: BandId;
  /** As said to a person: "kindergarten to grade 2". */
  label: string;
  ages: string;
  /** The highest grade of the band: what a text may read at, plus `READING_SLACK`. */
  topGrade: number;
  /** Average words a sentence may have (the check used where the reading-grade formula doesn't apply). */
  sentenceWords: number;
  /** The longest lesson to write, in minutes of reading and thinking. Starting values, to adjust with use. */
  lessonMinutes: number;
  /** Options a multiple-choice question has. */
  choiceOptions: number;
  /** How to write for the band: what the writers are told. */
  rules: string;
}

export const BANDS: Record<BandId, Band> = {
  k2: {
    id: "k2",
    label: "kindergarten to grade 2",
    ages: "5–8",
    topGrade: 2,
    sentenceWords: 8,
    lessonMinutes: 10,
    choiceOptions: 3,
    rules:
      "Very short sentences, one idea each, in words a young child knows; a new word is said in other words the first time. Start from something to do or look at (count, sort, draw, fold, point), then say the idea in one line. Examples come from a child's day: toys, snacks, pets, the playground, family. Numbers stay small. No formulas beyond simple arithmetic, no jargon, no long paragraphs: two or three sentences at a time.",
  },
  "35": {
    id: "35",
    label: "grades 3 to 5",
    ages: "8–11",
    topGrade: 5,
    sentenceWords: 12,
    lessonMinutes: 15,
    choiceOptions: 4,
    rules:
      "Short, plain sentences. Each new term is named, said in everyday words, and used again soon. Begin with something to try or notice before explaining it. Examples come from school, games, sports, food, money a child handles, animals. One step at a time, with the reason for each step. Paragraphs of three or four sentences at most.",
  },
  "68": {
    id: "68",
    label: "grades 6 to 8",
    ages: "11–14",
    topGrade: 8,
    sentenceWords: 17,
    lessonMinutes: 25,
    choiceOptions: 4,
    rules:
      "Plain, direct sentences. Proper terms are used, each defined when it first appears. Begin with a question or a short activity that makes the idea needed, then explain it. Examples come from things a young teenager meets: sports statistics, phones and games, saving money, science class, maps. Show the pattern before the rule, and say why the rule works.",
  },
  "912": {
    id: "912",
    label: "grades 9 to 12",
    ages: "14–18",
    topGrade: 12,
    sentenceWords: 24,
    lessonMinutes: 45,
    choiceOptions: 4,
    rules:
      "Clear, direct prose for a high-school student: the subject's proper terms, each defined on first use; examples from school subjects and from what a teenager is beginning to do (a first job, driving, choosing courses). Rigorous, without assuming university background.",
  },
};

const bandOfGrade = (n: number): BandId => (n <= 2 ? "k2" : n <= 5 ? "35" : n <= 8 ? "68" : "912");

/** A grade as a number: kindergarten is 0. */
export const gradeNumber = (grade: SchoolGrade): number => (grade === "K" ? 0 : Number(grade));

export function bandOf(grade: SchoolGrade | null | undefined): Band | null {
  return grade ? BANDS[bandOfGrade(gradeNumber(grade))] : null;
}

/** "kindergarten", "grade 4". */
export const gradeLabel = (grade: SchoolGrade): string => (grade === "K" ? "kindergarten" : `grade ${grade}`);

/** About how old a student of a grade is. */
const agesOf = (grade: SchoolGrade): string => `${gradeNumber(grade) + 5}–${gradeNumber(grade) + 6}`;

/**
 * What every writer and grader is told about who will read their words, for a goal with a grade
 * (its own, else its learner's). Empty without one, so prompts read as they did.
 */
export function audienceLines(goal: { audienceGrade?: SchoolGrade | null | undefined }): string[] {
  const grade = goal.audienceGrade;
  const band = bandOf(grade);
  if (!grade || !band) return [];
  return [
    `Who it is for: a student in ${gradeLabel(grade)} (about ${agesOf(grade)} years old). Everything the student reads must suit that age, in content and in wording; what is asked of them must be what that grade is taught. ${band.rules} A multiple-choice question has ${band.choiceOptions} options.`,
  ];
}

/**
 * How a student in kindergarten to grade 2 is asked a check question (LR5): they can't yet write out steps or an
 * explanation, so each question is answered with a number, a word or two, or a pick. Null for older students.
 */
export function youngChecksLine(goal: { audienceGrade?: SchoolGrade | null | undefined }, /** Whether multiple choice can be written here. */ choice = true): string | null {
  if (bandOf(goal.audienceGrade)?.id !== "k2") return null;
  return (
    `Check questions for this young student (this takes the place of the general rules about check questions): each is answered with a number or a word or two${choice ? ", or by picking an option" : ""}; never ask them to show steps, to explain, or to write a sentence. ` +
    'Kind "problem", whose question asks only for the answer ("What is 8 + 4?"), with a rubric of just the correct answer. ' +
    (choice ? 'Where picking is the natural way to answer: kind "choice"; for this student more than one may be a "choice", but at least one check question is of kind "problem". ' : "") +
    'None of kind "explain".'
  );
}

/** How far above the band's top grade a text may read before it is sent back: formulas are rough, and terms of the subject count against it. */
export const READING_SLACK = 2;

export interface ReadingLevel {
  /** Flesch–Kincaid grade, for English; null where the formula doesn't apply. */
  grade: number | null;
  /** Average words a sentence. */
  sentenceWords: number;
  words: number;
}

/** Prose only: what is read as sentences, without formulas, code, links or markup. */
function prose(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\$\$[\s\S]*?\$\$/g, " ")
    .replace(/\$[^$\n]*\$/g, " number ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/[*_~>|]/g, " ");
}

/** Syllables of an English word, near enough for a reading formula. */
function syllables(word: string): number {
  // A numeral is read as a short word ("7", "12"): one syllable, not none.
  if (/^[\p{N}]/u.test(word)) return 1;
  const w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (w.length <= 3) return w ? 1 : 0;
  const groups = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "").match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups?.length ?? 1);
}

/**
 * How hard a text reads, by code (D100): sentence length in any language, and for English the
 * Flesch–Kincaid grade. Null when there is too little prose to measure.
 */
export function readingLevel(text: string, language: string): ReadingLevel | null {
  // Written without spaces between words (Chinese, Japanese, Thai, …): words can't be counted this way, so nothing is measured.
  if (/^(zh|ja|th|lo|km|my)\b/i.test(language)) return null;
  const clean = prose(text);
  // A line break ends a sentence too: steps and list items are read one at a time. (A closing quote or bracket may follow the full stop.)
  const sentences = clean.split(/[.!?。！？]+["'”’)\]]*\s+|\n+/).map((s) => s.trim()).filter((s) => /\p{L}/u.test(s));
  const words = clean.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];
  if (sentences.length < 3 || words.length < 30) return null;
  const sentenceWords = words.length / sentences.length;
  const english = /^en\b/i.test(language);
  const grade = english ? 0.39 * sentenceWords + 11.8 * (words.reduce((n, w) => n + syllables(w), 0) / words.length) - 15.59 : null;
  return { grade: grade === null ? null : Math.max(0, Math.round(grade * 10) / 10), sentenceWords: Math.round(sentenceWords * 10) / 10, words: words.length };
}

/** Whether a text reads above what the band allows. */
export function tooHard(level: ReadingLevel, band: Band): boolean {
  return level.grade !== null ? level.grade > band.topGrade + READING_SLACK : level.sentenceWords > band.sentenceWords * 1.25;
}
