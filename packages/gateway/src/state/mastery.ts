/**
 * Mastery is computed by code from evidence (DESIGN §2, §7) — the model never writes it.
 *
 * estimate   = weighted mean of evidence scores (0..1), or null with no evidence. What counts most
 *              is the most recent graded work (D92): mastery says what the learner can do now.
 * confidence = 1 - exp(-W / K): how much weight of evidence backs the estimate (0..1).
 *
 * Weights: deterministic checks count most, LLM grading less, self-report least. Each piece of
 * evidence then counts for less the more graded work has come after it (`FOLLOWED`), so the last
 * five or six graded answers carry the estimate and early struggles fade as the learner improves.
 * Self-reports (flashcard ratings) fade the same way, and against each other, but don't push
 * graded answers back: however many there are, they nudge the estimate and can't stand in for
 * graded work. Evidence recorded at the same moment (the items of one exam) shares a rank.
 * Evidence also fades with age, by a half-life, so a concept mastered months ago with no review
 * loses confidence.
 *
 * Once mastered, a concept stays mastered through one slip, and while its estimate holds at `HELD`
 * or more (`stillHeld`, which the store applies and remembers).
 */
export type Grader = "deterministic" | "llm" | "self";

export interface EvidenceInput {
  score: number;
  grader: Grader;
  ts: string | Date;
  /** How much this answer counts beside its grader's weight (default 1): a multiple-choice answer counts half (D102). */
  weight?: number;
}

/**
 * What an answer to a practice item counts for, by the item's type: a multiple-choice answer can
 * be right by guessing (one time in four), so it counts half.
 */
export const itemWeight = (type: string): number => (type === "choice" ? 0.5 : 1);

export interface MasteryEstimate {
  estimate: number | null;
  confidence: number;
  evidenceCount: number;
  /** Was mastered and hasn't lapsed since (set by the store, which remembers it). */
  held?: boolean;
}

export const GRADER_WEIGHT: Record<Grader, number> = { deterministic: 1, llm: 0.6, self: 0.25 };
export const HALF_LIFE_DAYS = 45;
/**
 * What a piece of evidence keeps of its weight for each graded answer that came after it (one
 * model-graded answer's worth; a deterministic check counts as more than one).
 */
export const FOLLOWED = 0.7;
/** Weight at which confidence reaches ~63%; ≈ three fresh deterministic results. */
const CONFIDENCE_SCALE = 3;

export const MASTERED = { estimate: 0.8, confidence: 0.6 } as const;
/** A mastered concept stays mastered while its estimate is at least this; below it, one slip is forgiven and a second isn't. */
export const HELD = 0.6;

/**
 * Whether a concept that was mastered still is, by what has been answered since: yes while the
 * estimate holds at `HELD`, and yes after a single slip whatever that did to the estimate (one
 * wrong checked problem takes eight perfect answers to about 51%). Two graded answers short of the
 * mark in a row, with the estimate under `HELD`, and it has lapsed.
 */
export function stillHeld(m: MasteryEstimate, evidence: readonly EvidenceInput[]): boolean {
  if (m.estimate === null) return false;
  if (m.estimate >= HELD) return true;
  const graded = evidence.filter((e) => e.grader !== "self").map((e) => ({ score: e.score, at: validTime(e.ts) })).sort((a, b) => b.at - a.at);
  let slips = 0;
  while (slips < graded.length && graded[slips]!.score < MASTERED.estimate) slips++;
  return slips <= 1;
}

/** When a piece of evidence was recorded; one whose time can't be read counts as the oldest. */
const validTime = (ts: string | Date): number => {
  const at = new Date(ts).getTime();
  return Number.isFinite(at) ? at : 0;
};

const DAY_MS = 86_400_000;

export function computeMastery(evidence: readonly EvidenceInput[], now: Date = new Date()): MasteryEstimate {
  // How much evidence there is (for confidence): every piece at its weight, faded only by age.
  let backing = 0;
  // The estimate: newest first, each piece also faded by the graded work that followed it.
  let weightSum = 0;
  let scoreSum = 0;
  // What has come after a piece of evidence, in model-graded answers' worth: graded work, which fades
  // everything before it, and self-reports, which fade only the self-reports before them.
  let gradedSince = 0;
  let selfSince = 0;
  const newestFirst = evidence.map((e) => ({ ...e, at: validTime(e.ts) })).sort((a, b) => b.at - a.at);
  for (let i = 0; i < newestFirst.length; ) {
    // Everything recorded at one moment is one sitting: it shares a rank, whatever order it was written in.
    let j = i + 1;
    while (j < newestFirst.length && newestFirst[j]!.at === newestFirst[i]!.at) j++;
    const together = newestFirst.slice(i, j);
    for (const e of together) {
      const aged = GRADER_WEIGHT[e.grader] * (e.weight ?? 1) * Math.pow(0.5, Math.max(0, (now.getTime() - e.at) / DAY_MS) / HALF_LIFE_DAYS);
      backing += aged;
      const w = aged * Math.pow(FOLLOWED, (gradedSince + (e.grader === "self" ? selfSince : 0)) / GRADER_WEIGHT.llm);
      weightSum += w;
      scoreSum += w * Math.min(1, Math.max(0, e.score));
    }
    for (const e of together) {
      // A self-report counts as a whole answer among self-reports: the last few ratings are what they say.
      if (e.grader === "self") selfSince += GRADER_WEIGHT.llm;
      else gradedSince += GRADER_WEIGHT[e.grader] * (e.weight ?? 1);
    }
    i = j;
  }
  if (weightSum === 0) return { estimate: null, confidence: 0, evidenceCount: evidence.length };
  return {
    estimate: scoreSum / weightSum,
    confidence: 1 - Math.exp(-backing / CONFIDENCE_SCALE),
    evidenceCount: evidence.length,
  };
}

export type ConceptStatus = "mastered" | "in_progress" | "ready" | "locked";

/**
 * Where a concept stands: mastered; in progress (has evidence); ready (every prerequisite
 * mastered — the learner's frontier); or locked behind unmastered prerequisites.
 */
export function conceptStatus(m: MasteryEstimate | undefined, prereqsMastered: boolean, placed = false): ConceptStatus {
  if (m && m.estimate !== null && m.estimate >= MASTERED.estimate && m.confidence >= MASTERED.confidence) return "mastered";
  // Mastered before and not lapsed since (the store decides that, with `stillHeld`): a slip, or time passing, doesn't undo it.
  if (m?.held && m.estimate !== null) return "mastered";
  // Placed out by the starting-point check (M6): mastered, until confident evidence says otherwise.
  if (placed && !(m && m.estimate !== null && m.confidence >= MASTERED.confidence && m.estimate < MASTERED.estimate)) return "mastered";
  if (m && m.evidenceCount > 0) return "in_progress";
  return prereqsMastered ? "ready" : "locked";
}
