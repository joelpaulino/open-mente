import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { loadConfig, openmenteHome } from "../config.ts";
import { askGoalTutor, clearGoalMessages, GOAL_TUTOR_CHARS, goalMessages, otherGoalsForTutor, roadmapForTutor, settleProposal } from "../goal/tutor.ts";
import { chainFor, type Streamer } from "../models/runtime.ts";
import type { SessionPreparer } from "../session/prepare.ts";
import type { Fields } from "../standing/fields.ts";
import { StateError, type Store } from "../state/store.ts";
import { estimateCalls } from "../usage/estimate.ts";
import { quickEstimate } from "../usage/features.ts";
import type { OpenRouterPrices } from "../usage/prices.ts";
import { withUsage } from "../usage/scope.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";

export interface GoalTutorDeps {
  store?: Store;
  home?: string;
  streamer: Streamer;
  openrouterPrices?: OpenRouterPrices;
  fields?: Fields;
  preparer?: SessionPreparer;
}

const AskSchema = z.object({ question: z.string().trim().min(2).max(GOAL_TUTOR_CHARS) });

/**
 * The tutor on a goal's page (D94). `GET /api/goals/:id/tutor`: the conversation, and what one
 * question costs. `POST`: ask (one tutor call; a second when a proposed change has to be put right).
 * `DELETE`: clear the conversation. `POST /api/goals/:id/tutor/:message/apply|discard`: settle the
 * roadmap changes a reply proposed; no model is called.
 */
export async function handleGoalTutor(deps: GoalTutorDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  try {
    return await handle(deps, req, res, path);
  } catch (err) {
    if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : err.code === "conflict" ? 409 : 400, err.code, err.message);
    throw err;
  }
}

async function handle(deps: GoalTutorDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const one = /^\/api\/goals\/([A-Za-z0-9-]+)\/tutor$/.exec(path);
  const settle = /^\/api\/goals\/([A-Za-z0-9-]+)\/tutor\/(\d+)\/(apply|discard)$/.exec(path);
  if (!one && !settle) return false;
  const { store } = deps;
  if (!store) throw new HttpError(503, "state_unavailable", "The tutor isn't available.");
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";
  const goal = store.getGoal((one ?? settle)![1]!);
  if (goal.space) throw new HttpError(404, "not_found", "A research space has its own tutor, beside its document.");
  if (settle && method === "POST") {
    // A lesson being written for the roadmap as it is stops first: it would otherwise finish and be served.
    if (settle[3] === "apply" && deps.preparer?.cancel(goal.id)) await deps.preparer.settled(goal.id);
    const message = settleProposal(store, goal, Number(settle[2]), settle[3] as "apply" | "discard");
    if (message.proposal?.status === "applied") {
      await writeGoalWorkspace(store, home, goal.id);
      // The goals a concept is now studied in say so in their files too.
      const others = new Set<string>();
      for (const c of message.proposal.changes) {
        const g = c.op === "sameAs" ? store.db.get<{ goal_id: string }>("SELECT goal_id FROM concepts WHERE id = ?", c.other)?.goal_id : undefined;
        if (g) others.add(g);
      }
      for (const g of others) await writeGoalWorkspace(store, home, g);
      // Sort any new concepts into fields (K1), in the background.
      void deps.fields?.prepare();
    }
    sendJson(res, 200, { message });
    return true;
  }
  if (one && method === "GET") {
    const config = await loadConfig(home);
    const model = chainFor(config, "tutor")[0] ?? null;
    // What goes with every question: the roadmap and the other goals' concepts, at about four characters a token, and the instructions.
    const ids = new Map<string, string>();
    const promptTokens = 1200 + Math.ceil((roadmapForTutor(store, goal).text.length + otherGoalsForTutor(store, goal, ids).length) / 4);
    // One question: the roadmap and the recent turns go with it; a proposed change the roadmap refuses is asked for once more.
    const estimate = model ? await quickEstimate(() => estimateCalls({ db: store.db, config, openrouter: deps.openrouterPrices }, [{ purpose: "tutor", calls: [1, 2], extraInput: promptTokens }])) : null;
    sendJson(res, 200, { messages: goalMessages(store, goal.id), ask: model ? { estimate, model } : null });
    return true;
  }
  if (one && method === "DELETE") {
    clearGoalMessages(store, goal.id);
    sendJson(res, 200, { messages: [] });
    return true;
  }
  if (one && method === "POST") {
    const { question } = AskSchema.parse(await readJsonBody(req));
    const config = await loadConfig(home);
    if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
    const turn = await withUsage({ goalId: goal.id }, () => askGoalTutor({ streamer: deps.streamer, config }, store, goal, question));
    sendJson(res, 200, { messages: [turn.asked, turn.reply] });
    return true;
  }
  throw new HttpError(405, "method_not_allowed", "Method not allowed.");
}
