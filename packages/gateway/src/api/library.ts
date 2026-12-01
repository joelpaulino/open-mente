import type { IncomingMessage, ServerResponse } from "node:http";
import { loadConfig, openmenteHome } from "../config.ts";
import { addSource, confirmSource, deleteSource, getSource, listSources, SourceInputSchema, suggestSources, updateSource } from "../library/library.ts";
import { ModelCallError, type Streamer } from "../models/runtime.ts";
import { StateError, type Store } from "../state/store.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { friendlyModelError } from "./setup.ts";

export interface LibraryApiDeps {
  store?: Store;
  streamer: Streamer;
  home?: string;
}

function toHttp(err: unknown): never {
  if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : err.code === "invalid" ? 400 : 409, err.code, err.message);
  if (err instanceof ModelCallError) throw new HttpError(502, "model", friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model"));
  throw err;
}

/** The suggest call can also fail because the model's reply couldn't be used: say so, not "something went wrong". */
function suggestFailed(err: unknown): never {
  if (err instanceof StateError || err instanceof ModelCallError || err instanceof HttpError) toHttp(err);
  throw new HttpError(502, "model", `Your tutor model couldn't suggest sources this time. ${(err as Error).message}`);
}

/** Pasted text can be long: allow more than the default 64 KB body. */
const MAX_BODY = 400 * 1024;

/**
 * The learner's library (N1): `/api/goals/:id/library` (list, add), `/api/goals/:id/library/suggest`
 * (the tutor proposes sources), `/api/library/:id` (replace), `/api/library/:id/confirm|delete`.
 */
export async function handleLibrary(deps: LibraryApiDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const goalRoute = /^\/api\/goals\/([A-Za-z0-9-]+)\/library(\/suggest)?$/.exec(path);
  const one = /^\/api\/library\/(\d+)(?:\/(confirm|delete))?$/.exec(path);
  if (!goalRoute && !one) return false;
  const { store } = deps;
  if (!store) throw new HttpError(503, "state_unavailable", "The library isn't available.");
  const method = req.method ?? "GET";
  try {
    if (goalRoute) {
      const goal = store.getGoal(goalRoute[1]!);
      if (!goalRoute[2] && method === "GET") {
        sendJson(res, 200, { sources: listSources(store, goal.id) });
        return true;
      }
      if (!goalRoute[2] && method === "POST") {
        addSource(store, goal.id, SourceInputSchema.parse(await readJsonBody(req, MAX_BODY)));
        sendJson(res, 201, { sources: listSources(store, goal.id) });
        return true;
      }
      if (goalRoute[2] && method === "POST") {
        const home = deps.home ?? openmenteHome();
        if (!(await loadConfig(home)).models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
        const suggested = await suggestSources({ store, streamer: deps.streamer, config: () => loadConfig(home) }, goal).catch(suggestFailed);
        sendJson(res, 200, { sources: listSources(store, goal.id), suggested: suggested.length });
        return true;
      }
    }
    if (one && method === "POST") {
      const id = Number(one[1]);
      const goalId = getSource(store, id).goalId;
      if (one[2] === "confirm") confirmSource(store, id);
      else if (one[2] === "delete") deleteSource(store, id);
      else updateSource(store, id, SourceInputSchema.parse(await readJsonBody(req, MAX_BODY)));
      sendJson(res, 200, { sources: listSources(store, goalId) });
      return true;
    }
  } catch (err) {
    toHttp(err);
  }
  throw new HttpError(405, "method_not_allowed", "Method not allowed.");
}
