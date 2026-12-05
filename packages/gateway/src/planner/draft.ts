import { z } from "zod";
import { atMost, optionalText, text } from "../lenient.ts";

/**
 * The roadmap a planner model proposes. Parsed leniently (models add stray fields), then
 * checked structurally by `validateDraft` — the model proposes, code decides (DESIGN §8.2).
 */
export const PACKS = ["math", "science", "programming", "history", "writing", "visual-art", "general"] as const;

const key = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{0,47}$/, "keys are lowercase words joined by hyphens");

export const ConceptDraftSchema = z.object({
  key,
  title: text(120, 2),
  masteryCriteria: text(500, 5),
  estHours: z.coerce.number().positive().max(80),
  pack: z.enum(PACKS).catch("general"),
  kind: z.enum(["knowledge", "skill"]).catch("knowledge"),
  prereqs: z.array(key).default([]),
  /** For course/exam goals: the syllabus unit this concept covers. */
  anchorRef: optionalText(200),
  /** Beyond the syllabus (course/exam goals only). */
  enrichment: z.boolean().nullish(),
  /** A whole subject in itself: too big for a few sessions, so it gets its own roadmap when reached (H3). */
  big: z.boolean().nullish(),
  /**
   * The same concept as one in another of the learner's goals (D93): studied there, not planned again
   * here. From the model: the code it was given for that concept. Once checked by code (`resolveSameAs`):
   * which concept that is. Anything else is dropped.
   */
  sameAs: z
    .union([z.string().trim().min(1).max(12), z.object({ conceptId: z.string().min(1).max(80), title: z.string().max(200), goal: z.string().max(400) })])
    .nullish()
    .catch(null),
  /**
   * A topic that was covered by a goal of the learner's (D96) when its roadmap was reopened: that goal's slug,
   * so approving the roadmap again covers it again. Written by code only, never taken from the planner.
   */
  coveredBy: z.string().trim().min(1).max(200).nullish().catch(null),
  /** In a research space (RS1): the material's headings that teach this concept. Anything that isn't a list of text is dropped. */
  sections: z.preprocess((v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string").map((x: string) => x.trim().slice(0, 300)).slice(0, 12) : typeof v === "string" ? [v.trim().slice(0, 300)] : null), z.array(z.string()).nullable()).optional(),
});

export const MilestoneDraftSchema = z.object({
  title: text(120, 2),
  conceptKeys: z.array(key).min(1),
  checkpoint: text(600, 5),
});

export const DraftSchema = z.object({
  // Text and list limits are trimmed to (lenient.ts); the counts of concepts and milestones are real
  // limits, since cutting those would break the plan's structure.
  summary: text(1500, 10),
  capstone: z.object({
    description: text(800, 10),
    rubric: atMost(10, text(300, 3)).refine((a) => a.length >= 2, "at least two rubric lines"),
  }),
  concepts: z.array(ConceptDraftSchema).min(3).max(60),
  milestones: z.array(MilestoneDraftSchema).min(1).max(16),
  assumptions: atMost(12, text(400, 0)).default([]),
});

export type ConceptDraft = z.infer<typeof ConceptDraftSchema>;

/** A concept of another of the learner's goals, as the planner is told of it: a short code to refer to it by. */
export interface OtherConcept {
  code: string;
  conceptId: string;
  title: string;
  /** The goal it belongs to. */
  goal: string;
  /** Where the learner stands on it, in a few words ("mastered", "in progress, 40%", "not started"). */
  standing: string;
}

/**
 * The model says a concept is the same as one of another goal by its code; code decides whether
 * that is so: a code that was in the list becomes the concept it names, and anything else (an
 * invented code, a big topic, two concepts claiming the same one) is dropped, leaving an ordinary concept.
 */
export function resolveSameAs(draft: Draft, others: readonly OtherConcept[]): Draft {
  const byCode = new Map(others.map((o) => [o.code.toLowerCase(), o]));
  const taken = new Set<string>();
  return {
    ...draft,
    concepts: draft.concepts.map((c) => {
      const other = typeof c.sameAs === "string" ? byCode.get(c.sameAs.toLowerCase()) : undefined;
      if (!other || c.big || taken.has(other.conceptId)) return { ...c, sameAs: null };
      taken.add(other.conceptId);
      return { ...c, sameAs: { conceptId: other.conceptId, title: other.title.slice(0, 200), goal: other.goal.slice(0, 400) } };
    }),
  };
}

/** Hours of study a draft asks for in this goal: what is studied in another goal takes its hours there. */
export const draftStudyHours = (concepts: readonly ConceptDraft[]): number => concepts.reduce((s, c) => s + (c.sameAs ? 0 : c.estHours), 0);
export type MilestoneDraft = z.infer<typeof MilestoneDraftSchema>;
export type Draft = z.infer<typeof DraftSchema>;

/**
 * Structural checks a model can't be trusted to get right. Returns plain-language problems,
 * which are fed back to the model for a repair attempt.
 */
export function validateDraft(draft: Draft): string[] {
  const problems: string[] = [];
  const keys = new Set<string>();
  for (const c of draft.concepts) {
    if (keys.has(c.key)) problems.push(`Concept key "${c.key}" is used more than once.`);
    keys.add(c.key);
  }
  for (const c of draft.concepts) {
    for (const p of c.prereqs) {
      if (p === c.key) problems.push(`"${c.key}" lists itself as a prerequisite.`);
      else if (!keys.has(p)) problems.push(`"${c.key}" has prerequisite "${p}", which is not a concept key.`);
    }
  }
  const cycle = findCycle(draft.concepts);
  if (cycle) problems.push(`Prerequisites form a cycle: ${cycle.join(" → ")}.`);

  // Every concept in exactly one milestone; milestones in an order that respects prerequisites.
  const milestoneOf = new Map<string, number>();
  draft.milestones.forEach((m, i) => {
    for (const k of m.conceptKeys) {
      if (!keys.has(k)) problems.push(`Milestone "${m.title}" lists "${k}", which is not a concept key.`);
      else if (milestoneOf.has(k)) problems.push(`Concept "${k}" appears in more than one milestone.`);
      else milestoneOf.set(k, i);
    }
  });
  for (const c of draft.concepts) {
    const mi = milestoneOf.get(c.key);
    if (mi === undefined) {
      problems.push(`Concept "${c.key}" is not in any milestone.`);
      continue;
    }
    for (const p of c.prereqs) {
      const pi = milestoneOf.get(p);
      if (pi !== undefined && pi > mi) {
        problems.push(`"${c.key}" (milestone ${mi + 1}) needs "${p}", which comes later (milestone ${pi + 1}).`);
      }
    }
  }
  return problems;
}

function findCycle(concepts: readonly ConceptDraft[]): string[] | null {
  const prereqs = new Map(concepts.map((c) => [c.key, c.prereqs]));
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];
  const visit = (k: string): string[] | null => {
    if (state.get(k) === "done") return null;
    if (state.get(k) === "visiting") return [...stack.slice(stack.indexOf(k)), k];
    state.set(k, "visiting");
    stack.push(k);
    for (const p of prereqs.get(k) ?? []) {
      if (!prereqs.has(p)) continue;
      const found = visit(p);
      if (found) return found;
    }
    stack.pop();
    state.set(k, "done");
    return null;
  };
  for (const c of concepts) {
    const found = visit(c.key);
    if (found) return found.reverse();
  }
  return null;
}

/** Concepts in learning order: milestone order, prerequisites first within a milestone. */
export function orderedConcepts(draft: Draft): ConceptDraft[] {
  const byKey = new Map(draft.concepts.map((c) => [c.key, c]));
  const placed = new Set<string>();
  const out: ConceptDraft[] = [];
  const place = (k: string) => {
    if (placed.has(k)) return;
    const c = byKey.get(k);
    if (!c) return;
    placed.add(k);
    for (const p of c.prereqs) place(p);
    out.push(c);
  };
  for (const m of draft.milestones) for (const k of m.conceptKeys) place(k);
  for (const c of draft.concepts) place(c.key);
  return out;
}

/** Pull a JSON object out of model output: fenced ```json block, or the outermost {…}. */
export function extractJson(text: string): unknown {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  // Where the JSON might be. The first fenced block is usual, but a JSON string that itself holds a
  // Markdown code fence (a Python example in a lesson) ends that block early, so also try up to the
  // last fence, and the outermost braces.
  const firstFence = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned)?.[1];
  const lastFence = /```(?:json)?\s*([\s\S]*)```/i.exec(cleaned)?.[1];
  const braces = cleaned.indexOf("{") >= 0 ? cleaned.slice(cleaned.indexOf("{"), cleaned.lastIndexOf("}") + 1) : "";
  const candidates = [...new Set([firstFence, lastFence, braces].filter((c): c is string => !!c?.trim()))];
  if (candidates.length === 0) throw new Error("The reply contained no JSON object.");
  // Only an object counts (a code block inside a string can hold a bare number or list that parses),
  // and the longest one wins: it's the whole reply rather than a fragment of it.
  let best: { value: object; length: number } | null = null;
  let firstError: Error | null = null;
  for (const candidate of candidates) {
    for (const attempt of [candidate, escapeControlCharsInStrings(candidate)]) {
      try {
        const value: unknown = JSON.parse(attempt);
        if (value && typeof value === "object" && !Array.isArray(value)) {
          if (!best || attempt.length > best.length) best = { value, length: attempt.length };
          break;
        }
        firstError ??= new Error("it isn't a JSON object");
      } catch (err) {
        firstError ??= err as Error;
      }
    }
  }
  if (best) return best.value;
  throw new Error(`The reply's JSON doesn't parse: ${firstError!.message}`);
}

const CONTROL_ESCAPES: Record<string, string> = { "\n": "\\n", "\r": "\\r", "\t": "\\t", "\b": "\\b", "\f": "\\f" };
const escapeControl = (ch: string) => CONTROL_ESCAPES[ch] ?? `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;

/**
 * Models writing code inside JSON strings often leave real line breaks and tabs in them, which JSON
 * forbids. Escape control characters that appear inside string literals; leave everything else.
 * A backslash right before one (a Python line continuation) is kept as a literal backslash.
 */
export function escapeControlCharsInStrings(json: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const ch of json) {
    const control = ch < " ";
    if (inString) {
      if (escaped) {
        escaped = false;
        if (control) {
          // out already ends with the backslash: double it, then escape the control character.
          out += "\\" + escapeControl(ch);
          continue;
        }
      } else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      else if (control) {
        out += escapeControl(ch);
        continue;
      }
    } else if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}
