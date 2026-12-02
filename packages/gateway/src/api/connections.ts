import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { loadConfig, openmenteHome } from "../config.ts";
import { ModelCallError, type Streamer } from "../models/runtime.ts";
import { Connections } from "../standing/connections.ts";
import { estimateConnection, featureUsage } from "../usage/features.ts";
import type { OpenRouterPrices } from "../usage/prices.ts";
import { StateError, type Store } from "../state/store.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { friendlyModelError } from "./setup.ts";

export interface ConnectionsApiDeps {
  openrouterPrices?: OpenRouterPrices;
  store?: Store;
  streamer: Streamer;
  home?: string;
  connections?: Connections;
}

const AnswerSchema = z.strictObject({ response: z.string().trim().min(1).max(6000) });

function toHttp(err: unknown): never {
  if (err instanceof HttpError) throw err;
  if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : 409, err.code, err.message);
  if (err instanceof ModelCallError) throw new HttpError(502, "model", friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model"));
  // A reply the model got wrong twice (jsonCall): say so plainly. Anything else is a bug: let it reach the server's log.
  if (err instanceof Error && /reply couldn't be used/.test(err.message)) throw new HttpError(502, "model", err.message);
  throw err;
}

/**
 * Connection questions (N2): `/api/connections` (GET: the open question, answered ones, how many
 * pairs are available; POST: write the next question), `/api/connections/:id/answer|appeal|skip`.
 */
export async function handleConnections(deps: ConnectionsApiDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const m = /^\/api\/connections(?:\/(\d+)\/(answer|appeal|skip))?$/.exec(path);
  if (!m) return false;
  const { store } = deps;
  if (!store) throw new HttpError(503, "state_unavailable", "Connections aren't available.");
  const home = deps.home ?? openmenteHome();
  const connections = deps.connections ?? new Connections({ store, streamer: deps.streamer, config: () => loadConfig(home) });
  const method = req.method ?? "GET";
  const needModel = async () => {
    if (!(await loadConfig(home)).models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
  };
  try {
    if (!m[1] && method === "GET") {
      // With what the next question would cost (U2); the estimate never blocks the list.
      const config = await loadConfig(home);
      const slow = new Promise<null>((r) => setTimeout(() => r(null), 1500).unref());
      const estimate = config.models.primary ? await Promise.race([estimateConnection({ db: store.db, config, openrouter: deps.openrouterPrices }), slow]).catch(() => null) : null;
      sendJson(res, 200, { ...connections.list(), estimate, usage: featureUsage(store.db, ["connections"]).total });
      return true;
    }
    if (!m[1] && method === "POST") {
      await needModel();
      const connection = await connections.next();
      sendJson(res, 200, { connection, ...connections.list() });
      return true;
    }
    if (m[1] && method === "POST") {
      const id = Number(m[1]);
      if (m[2] === "skip") {
        connections.skip(id);
        sendJson(res, 200, connections.list());
        return true;
      }
      await needModel();
      if (m[2] === "answer") {
        const { response } = AnswerSchema.parse(await readJsonBody(req));
        const connection = await connections.answer(id, response);
        sendJson(res, 200, { connection, ...connections.list() });
        return true;
      }
      const connection = await connections.appeal(id);
      sendJson(res, 200, { connection, ...connections.list() });
      return true;
    }
  } catch (err) {
    if (err instanceof z.ZodError) throw err;
    toHttp(err);
  }
  throw new HttpError(405, "method_not_allowed", "Method not allowed.");
}
