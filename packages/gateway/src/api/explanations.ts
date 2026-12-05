import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { loadConfig, openmenteHome } from "../config.ts";
import { sourcesFor } from "../library/library.ts";
import { ModelCallError, type Streamer } from "../models/runtime.ts";
import { audienceFor, gradeTeachBack, keepExplanation, keptExplanations, TEACH_RUBRIC, type Audience, type Place } from "../session/teachback.ts";
import { StateError, type Store } from "../state/store.ts";
import { withUsage } from "../usage/scope.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { friendlyModelError } from "./setup.ts";

export interface ExplanationsDeps {
  store?: Store;
  streamer: Streamer;
  home?: string;
  now?: () => Date;
}

const ReviewSchema = z.strictObject({ explanation: z.string().trim().min(20, "Explain it in a few sentences at least.").max(6000) });
const NEWCOMER: Audience = { label: "a curious friend who hasn't studied this", knows: "nothing about this subject; ordinary school knowledge only" };

/**
 * Explanations you keep (F4): `/api/goals/:id/explanations` lists the learner's best explanation of
 * each concept; `/api/explanations/:conceptId/review` grades a re-explanation written from memory.
 * A re-explanation is a review: the first one for a concept each day counts as evidence.
 */
export async function handleExplanations(deps: ExplanationsDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const list = /^\/api\/goals\/([A-Za-z0-9-]+)\/explanations$/.exec(path);
  const review = /^\/api\/explanations\/([A-Za-z0-9-]+)\/review$/.exec(path);
  if (!list && !review) return false;
  const { store } = deps;
  if (!store) throw new HttpError(503, "state_unavailable", "Explanations aren't available.");
  const now = deps.now?.() ?? new Date();
  const method = req.method ?? "GET";
  try {
    if (list && method === "GET") {
      const goal = store.getGoal(list[1]!);
      sendJson(res, 200, { explanations: keptExplanations(store, goal.id, now), rubric: TEACH_RUBRIC });
      return true;
    }
    if (review && method === "POST") {
      const { explanation } = ReviewSchema.parse(await readJsonBody(req));
      const { goal, concept } = store.conceptWithGoal(review[1]!);
      const previous = keptExplanations(store, goal.id, now).find((e) => e.conceptId === concept.id);
      if (!previous) throw new HttpError(409, "conflict", "Teach this concept back in a lesson first; then you can explain it again from memory.");
      const home = deps.home ?? openmenteHome();
      const config = await loadConfig(home);
      if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
      let audience = NEWCOMER;
      try {
        audience = audienceFor(store, concept.id, now);
      } catch {
        // standing couldn't be read: explain to a newcomer
      }
      // Gaps can point back to the learner's sources for the concept (there's no lesson here).
      const places: Place[] = sourcesFor(store, concept.id).sources.map((x) => ({ kind: "source" as const, label: `${x.title}${x.locator ? `, ${x.locator}` : ""}` }));
      const g = await withUsage({ goalId: goal.id, feature: "teach_back" }, () =>
        gradeTeachBack({ streamer: deps.streamer, config }, goal, { concept, audience, keyIdeas: [], places, explanation, questions: [], answers: [] }),
      );
      // A review counts once a day per concept: explaining it five times in a row isn't five proofs.
      // "A day" is the learner's day, not UTC's.
      const tz = store.getProfile()?.timezone ?? "UTC";
      let day = now.toISOString().slice(0, 10);
      try {
        day = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
      } catch {
        // an unknown time zone: fall back to the UTC date
      }
      const ref = `reexplain:${concept.id}:${day}`;
      // (Looked for where the concept's work is recorded: on the other goal's concept, when it is studied there, D93.)
      const counted = !store.db.get("SELECT 1 FROM evidence WHERE concept_id = ? AND artifact_ref = ?", store.studiedAs(concept.id), ref);
      if (counted) {
        store.recordEvidence(concept.id, { kind: "explain", score: g.score, grader: "llm", note: "re-explained from memory", artifactRef: ref });
        if (g.misconception) store.addMisconception(concept.id, g.misconception);
      }
      keepExplanation(store, concept.id, explanation, g.score, "review", now);
      await writeGoalWorkspace(store, home, goal.id);
      sendJson(res, 200, {
        result: { score: g.score, feedback: g.feedback, gaps: g.gaps, jargon: g.jargon, counted },
        // Shown only now, after they've written theirs from memory.
        previous: { text: previous.text, score: previous.score },
        explanations: keptExplanations(store, goal.id, now),
      });
      return true;
    }
  } catch (err) {
    if (err instanceof HttpError || err instanceof z.ZodError) throw err;
    if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : 409, err.code, err.message);
    if (err instanceof ModelCallError) throw new HttpError(502, "model", friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model"));
    if (err instanceof Error && /reply couldn't be used/.test(err.message)) throw new HttpError(502, "model", `${err.message} Try again.`);
    throw err;
  }
  throw new HttpError(405, "method_not_allowed", "Method not allowed.");
}
