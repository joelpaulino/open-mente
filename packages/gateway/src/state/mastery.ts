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
 * Self-reports (flashcard ratings) are weighed the same way but don't push graded answers back:
 * a run of them can't stand in for graded work. Evidence also fades with age, by a half-life, so
 * a concept mastered months ago with no review loses confidence.
 */
export type Grader = "deterministic" | "llm" | "self";

export interface EvidenceInput {
  score: number;
  grader: Grader;
  ts: string | Date;
}

export interface MasteryEstimate {
  estimate: number | null;
  confidence: number;
  evidenceCount: number;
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

const DAY_MS = 86_400_000;

export function computeMastery(evidence: readonly EvidenceInput[], now: Date = new Date()): MasteryEstimate {
  // How much evidence there is (for confidence): every piece at its weight, faded only by age.
  let backing = 0;
  // The estimate: newest first, each piece also faded by the graded work that followed it.
  let weightSum = 0;
  let scoreSum = 0;
  let gradedSince = 0;
  const newestFirst = evidence.map((e) => ({ ...e, at: new Date(e.ts).getTime() })).sort((a, b) => b.at - a.at);
  for (const e of newestFirst) {
    const aged = GRADER_WEIGHT[e.grader] * Math.pow(0.5, Math.max(0, (now.getTime() - e.at) / DAY_MS) / HALF_LIFE_DAYS);
    backing += aged;
    const w = aged * Math.pow(FOLLOWED, gradedSince / GRADER_WEIGHT.llm);
    weightSum += w;
    scoreSum += w * Math.min(1, Math.max(0, e.score));
    if (e.grader !== "self") gradedSince += GRADER_WEIGHT[e.grader];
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
  // Placed out by the starting-point check (M6): mastered, until confident evidence says otherwise.
  if (placed && !(m && m.estimate !== null && m.confidence >= MASTERED.confidence && m.estimate < MASTERED.estimate)) return "mastered";
  if (m && m.evidenceCount > 0) return "in_progress";
  return prereqsMastered ? "ready" : "locked";
}
