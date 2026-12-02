import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { loadConfig, openmenteHome } from "../config.ts";
import { appealAssessment, assessSource, VETTING_RUBRIC, vettingQuestion } from "../library/vetting.ts";
import { addSource, confirmSource, deleteSource, getSource, listSources, SourceInputSchema, suggestSources, updateSource } from "../library/library.ts";
import { ModelCallError, type Streamer } from "../models/runtime.ts";
import { StateError, type Store } from "../state/store.ts";
import { estimateSuggestSources, estimateVetting, featureUsage, LIBRARY_FEATURES } from "../usage/features.ts";
import type { OpenRouterPrices } from "../usage/prices.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { friendlyModelError } from "./setup.ts";

const AssessSchema = z.strictObject({ response: z.string().trim().min(1).max(6000) });

export interface LibraryApiDeps {
  openrouterPrices?: OpenRouterPrices;
  store?: Store;
  streamer: Streamer;
  home?: string;
}

/** A goal's library as the page needs it: each source with the question that vets it, and the rubric (N4). */
function body(store: Store, goalId: string) {
  return { sources: listSources(store, goalId).map((x) => ({ ...x, vettingQuestion: vettingQuestion(x) })), vettingRubric: VETTING_RUBRIC };
}

function toHttp(err: unknown): never {
  if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : err.code === "invalid" ? 400 : 409, err.code, err.message);
  if (err instanceof ModelCallError) throw new HttpError(502, "model", friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model"));
  throw err;
}

/** A model call here can also fail because its reply couldn't be used: say so; anything else is a bug and reaches the log. */
function suggestFailed(err: unknown): never {
  if (err instanceof StateError || err instanceof ModelCallError || err instanceof HttpError) toHttp(err);
  if (err instanceof Error && /reply couldn't be used/.test(err.message)) throw new HttpError(502, "model", `${err.message} Try again.`);
  throw err;
}

/** Pasted text can be long: allow more than the default 64 KB body. */
const MAX_BODY = 400 * 1024;

/**
 * The learner's library (N1): `/api/goals/:id/library` (list, add), `/api/goals/:id/library/suggest`
 * (the tutor proposes sources), `/api/library/:id` (replace), `/api/library/:id/confirm|delete`.
 */
export async function handleLibrary(deps: LibraryApiDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const goalRoute = /^\/api\/goals\/([A-Za-z0-9-]+)\/library(\/suggest)?$/.exec(path);
  const one = /^\/api\/library\/(\d+)(?:\/(confirm|delete|assess|assess\/appeal))?$/.exec(path);
  if (!goalRoute && !one) return false;
  const { store } = deps;
  if (!store) throw new HttpError(503, "state_unavailable", "The library isn't available.");
  const method = req.method ?? "GET";
  try {
    if (goalRoute) {
      const goal = store.getGoal(goalRoute[1]!);
      if (!goalRoute[2] && method === "GET") {
        // With what the library has cost for this goal, and what its two model actions would (U2).
        const config = await loadConfig(deps.home ?? openmenteHome());
        const ctx = { db: store.db, config, openrouter: deps.openrouterPrices };
        const estimates = config.models.primary
          ? await Promise.race([
              Promise.all([estimateSuggestSources(ctx), estimateVetting(ctx)]).then(([suggest, vet]) => ({ suggest, vet })),
              new Promise<null>((r) => setTimeout(() => r(null), 1500).unref()),
            ]).catch(() => null)
          : null;
        sendJson(res, 200, { ...body(store, goal.id), usage: featureUsage(store.db, LIBRARY_FEATURES, goal.id), estimates });
        return true;
      }
      if (!goalRoute[2] && method === "POST") {
        addSource(store, goal.id, SourceInputSchema.parse(await readJsonBody(req, MAX_BODY)));
        sendJson(res, 201, body(store, goal.id));
        return true;
      }
      if (goalRoute[2] && method === "POST") {
        const home = deps.home ?? openmenteHome();
        if (!(await loadConfig(home)).models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
        const suggested = await suggestSources({ store, streamer: deps.streamer, config: () => loadConfig(home) }, goal).catch(suggestFailed);
        sendJson(res, 200, { ...body(store, goal.id), suggested: suggested.length });
        return true;
      }
    }
    if (one && method === "POST") {
      const id = Number(one[1]);
      const goalId = getSource(store, id).goalId;
      if (one[2] === "assess" || one[2] === "assess/appeal") {
        // Vetting (N4): the learner's assessment of the source, graded by rubric; one second opinion.
        const home = deps.home ?? openmenteHome();
        if (!(await loadConfig(home)).models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
        const vd = { store, streamer: deps.streamer, config: () => loadConfig(home) };
        if (one[2] === "assess") {
          const { response } = AssessSchema.parse(await readJsonBody(req));
          await assessSource(vd, id, response).catch(suggestFailed);
        } else await appealAssessment(vd, id).catch(suggestFailed);
        sendJson(res, 200, body(store, goalId));
        return true;
      }
      if (one[2] === "confirm") confirmSource(store, id);
      else if (one[2] === "delete") deleteSource(store, id);
      else updateSource(store, id, SourceInputSchema.parse(await readJsonBody(req, MAX_BODY)));
      sendJson(res, 200, body(store, goalId));
      return true;
    }
  } catch (err) {
    toHttp(err);
  }
  throw new HttpError(405, "method_not_allowed", "Method not allowed.");
}
