import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { loadConfig, openmenteHome } from "../config.ts";
import { ADVISOR_CHARS, ADVISOR_SYSTEM, advisorMessages, askAdvisor, clearAdvisor, goalsForAdvisor, startAdvisedGoal } from "../goal/advisor.ts";
import { chainFor, type Streamer } from "../models/runtime.ts";
import { StateError, type Store } from "../state/store.ts";
import { estimateCalls } from "../usage/estimate.ts";
import { quickEstimate } from "../usage/features.ts";
import type { OpenRouterPrices } from "../usage/prices.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";

export interface AdvisorDeps {
  store?: Store;
  home?: string;
  streamer: Streamer;
  openrouterPrices?: OpenRouterPrices;
}

const AskSchema = z.object({ question: z.string().trim().min(2).max(ADVISOR_CHARS) });

/**
 * The advisor on the home page (AD1). `GET /api/advisor`: the conversation, and what one message
 * costs. `POST`: say something (one call). `DELETE`: clear the conversation.
 * `POST /api/advisor/:message/start/:index`: start a goal a reply proposed; no model is called.
 */
export async function handleAdvisor(deps: AdvisorDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  try {
    return await handle(deps, req, res, path);
  } catch (err) {
    if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : err.code === "conflict" ? 409 : 400, err.code, err.message);
    throw err;
  }
}

async function handle(deps: AdvisorDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const start = /^\/api\/advisor\/(\d+)\/start\/(\d+)$/.exec(path);
  if (path !== "/api/advisor" && !start) return false;
  const { store } = deps;
  if (!store) throw new HttpError(503, "state_unavailable", "The advisor isn't available.");
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";
  const learner = store.currentLearner();
  if (start && method === "POST") {
    const done = startAdvisedGoal(store, Number(start[1]), Number(start[2]));
    await writeGoalWorkspace(store, home, done.goal.id);
    sendJson(res, 200, { message: done.message, slug: done.goal.slug });
    return true;
  }
  if (start) throw new HttpError(405, "method_not_allowed", "Method not allowed.");
  if (method === "GET") {
    const config = await loadConfig(home);
    const model = chainFor(config, "tutor")[0] ?? null;
    // What goes with every message: the instructions, the learner's goals and the recent turns, at about four characters a token.
    const history = learner ? advisorMessages(store, learner.id).slice(-12).reduce((n, m) => n + m.text.length, 0) : 0;
    const extraInput = Math.ceil((ADVISOR_SYSTEM.length + (learner ? goalsForAdvisor(store, learner.id).length : 0) + history) / 4);
    const estimate = model ? await quickEstimate(() => estimateCalls({ db: store.db, config, openrouter: deps.openrouterPrices }, [{ purpose: "goals", calls: [1, 1], extraInput }])) : null;
    sendJson(res, 200, { messages: learner ? advisorMessages(store, learner.id) : [], ask: model ? { estimate, model } : null });
    return true;
  }
  if (method === "DELETE") {
    if (learner) clearAdvisor(store, learner.id);
    sendJson(res, 200, { messages: [] });
    return true;
  }
  if (method === "POST") {
    const { question } = AskSchema.parse(await readJsonBody(req));
    const config = await loadConfig(home);
    if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
    const turn = await askAdvisor({ streamer: deps.streamer, config }, store, question);
    sendJson(res, 200, { messages: [turn.asked, turn.reply] });
    return true;
  }
  throw new HttpError(405, "method_not_allowed", "Method not allowed.");
}
