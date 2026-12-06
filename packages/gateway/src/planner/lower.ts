import { z } from "zod";
import type { Config } from "../config.ts";
import { chainFor, resolveTarget, streamWithFallback, type ModelTarget, type Streamer } from "../models/runtime.ts";
import type { ConceptView, Goal } from "../state/store.ts";
import { withUsage } from "../usage/scope.ts";
import { extractJson } from "./draft.ts";
import { PlannerError } from "./planner.ts";
import { TARGET } from "./prompt.ts";
import { text as lenientText } from "../lenient.ts";
import { audienceLines } from "../learner/band.ts";

/**
 * Lowering the target of a goal with a roadmap (G2b, DESIGN D47): the planner suggests which concepts
 * the lower level doesn't need. The learner confirms; those become optional, never deleted.
 */
export const LowerSchema = z.object({
  summary: lenientText(800, 5),
  beyond: z
    .array(z.object({ n: z.coerce.number().int().min(1), reason: z.string().trim().max(300).default("") }))
    .max(60)
    .default([]),
});

export interface LowerSuggestion {
  summary: string;
  beyond: { conceptId: string; title: string; reason: string }[];
}

export const LOWER_SYSTEM = `You are OpenMente's curriculum planner. A learner has lowered the target level of a goal whose roadmap they are working through. Say which concepts the new level does not need.

Return ONLY one JSON object, in a \`\`\`json code block:
{ "summary": "1–2 sentences: what the lower level leaves out", "beyond": [ { "n": 7, "reason": "short: why the new level doesn't need it" } ] }

Rules:
- n is the concept's number in the list. List only concepts the new level genuinely doesn't require; when in doubt, keep a concept.
- Never list a concept that a kept concept builds on (its prerequisite).
- An empty list is fine. Write in the learner's language.`;

export function lowerUserPrompt(goal: Goal, concepts: ConceptView[], target: Goal["targetLevel"], targetNote: string | null): string {
  const index = new Map(concepts.map((c, i) => [c.id, i + 1]));
  return [
    `Goal: ${goal.statement}`,
    `Target level was: ${TARGET[goal.targetLevel]}${goal.targetNote ? ` — ${goal.targetNote}` : ""}`,
    `New target level: ${TARGET[target]}${targetNote ? ` — ${targetNote}` : ""}`,
    `Learner's language: ${goal.language}`,
    ...audienceLines(goal),
    "",
    "The roadmap (number. title — mastery criteria [needs: numbers]):",
    ...concepts.map((c, i) => `${i + 1}. ${c.title} — ${c.masteryCriteria}${c.prereqs.length ? ` [needs: ${c.prereqs.map((p) => index.get(p)).filter(Boolean).join(", ")}]` : ""}`),
    "",
    "Reply with the JSON only.",
  ].join("\n");
}

/**
 * Concepts that can't be optional because something staying required builds on them, directly or
 * through other concepts. Returns the problem for each, or nothing when the choice is consistent.
 */
export function requiredDependents(concepts: ConceptView[], optionalIds: Set<string>): string[] {
  const byId = new Map(concepts.map((c) => [c.id, c]));
  const problems: string[] = [];
  for (const c of concepts) {
    if (optionalIds.has(c.id)) continue;
    for (const p of c.prereqs) {
      if (optionalIds.has(p)) problems.push(`"${byId.get(p)?.title ?? "?"}" is needed by "${c.title}", which stays required.`);
    }
  }
  return problems;
}

export interface LowerOptions {
  streamer: Streamer;
  config: Config;
  goal: Goal;
  /** The goal's concepts that are currently required and can be set aside. */
  concepts: ConceptView[];
  /** Required concepts that aren't offered (topics with their own roadmap): what they need stays too. */
  kept?: ConceptView[];
  target: Goal["targetLevel"];
  targetNote: string | null;
  signal?: AbortSignal;
  resolve?: (ref: string, config: Config) => Promise<ModelTarget>;
}

export function suggestLowering(opts: LowerOptions): Promise<LowerSuggestion> {
  return withUsage({ purpose: "plan", role: "planner", goalId: opts.goal.id }, async () => {
    const prompt = lowerUserPrompt(opts.goal, opts.concepts, opts.target, opts.targetNote);
    let problems: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await streamWithFallback(
        opts.streamer,
        chainFor(opts.config, "planner"),
        opts.config,
        {
          systemPrompt: LOWER_SYSTEM,
          messages: [{ role: "user", content: attempt === 0 ? prompt : `${prompt}\n\nYour previous reply had problems: ${problems.join(" ")}`, timestamp: Date.now() }],
        },
        () => {},
        opts.resolve ?? resolveTarget,
        { maxTokens: 8_000, ...(opts.signal ? { signal: opts.signal } : {}) },
      );
      let parsed;
      try {
        parsed = LowerSchema.safeParse(extractJson(result.text));
      } catch (err) {
        problems = [(err as Error).message];
        continue;
      }
      if (!parsed.success) {
        problems = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`);
        continue;
      }
      // Code keeps only real concepts, and drops anything a kept concept still needs.
      const chosen = new Map<string, string>();
      for (const b of parsed.data.beyond) {
        const c = opts.concepts[b.n - 1];
        if (c) chosen.set(c.id, b.reason);
      }
      let changed = true;
      while (changed) {
        changed = false;
        for (const c of [...opts.concepts, ...(opts.kept ?? [])]) {
          if (chosen.has(c.id)) continue;
          for (const p of c.prereqs) if (chosen.delete(p)) changed = true;
        }
      }
      return {
        summary: parsed.data.summary,
        beyond: opts.concepts.filter((c) => chosen.has(c.id)).map((c) => ({ conceptId: c.id, title: c.title, reason: chosen.get(c.id) ?? "" })),
      };
    }
    throw new PlannerError("The model couldn't suggest what to set aside. You can still lower the target and choose concepts yourself.", problems);
  });
}
