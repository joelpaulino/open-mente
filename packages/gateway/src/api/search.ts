import type { IncomingMessage, ServerResponse } from "node:http";
import { search, syncPassages, type Indexer } from "../search/index.ts";
import type { Store } from "../state/store.ts";
import { HttpError, sendJson } from "./http.ts";

/**
 * Search over saved copies and notes (RD1b): `GET /api/search?q=…&goal=<slug>` (a goal narrows it to
 * that goal's resources, its notebook and the general one) and `GET /api/search/status`. Everything
 * is computed on this computer; no model provider is called.
 */
export async function handleSearch(deps: { store?: Store; indexer?: Indexer }, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (url.pathname !== "/api/search" && url.pathname !== "/api/search/status") return false;
  const { store, indexer } = deps;
  if (!store) throw new HttpError(503, "state_unavailable", "Search isn't available.");
  if ((req.method ?? "GET") !== "GET") throw new HttpError(405, "method_not_allowed", "Method not allowed.");
  const status = indexer?.status() ?? { passages: 0, pending: 0, problem: "Search by meaning isn't set up." };
  if (url.pathname === "/api/search/status") {
    sendJson(res, 200, { status });
    return true;
  }
  const slug = url.searchParams.get("goal");
  let goalId: string | null = null;
  if (slug) {
    try {
      goalId = store.getGoal(slug).id;
    } catch {
      throw new HttpError(404, "not_found", "That goal doesn't exist.");
    }
  }
  // Anything saved since the last catch-up joins the index now (found by its words until its vector is ready).
  if (indexer && indexer.status().pending === 0) syncPassages(store);
  indexer?.kick();
  const found = await search(store, indexer?.embedder ?? null, url.searchParams.get("q") ?? "", { goalId });
  sendJson(res, 200, { ...found, status: indexer?.status() ?? status });
  return true;
}
