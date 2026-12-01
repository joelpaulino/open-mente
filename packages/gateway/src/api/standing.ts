import type { IncomingMessage, ServerResponse } from "node:http";
import { loadConfig, openmenteHome } from "../config.ts";
import type { Streamer } from "../models/runtime.ts";
import { Fields } from "../standing/fields.ts";
import { standingView } from "../standing/view.ts";
import { fieldText } from "../standing/text.ts";
import { writeStandingFile } from "../workspace/write.ts";
import type { Store } from "../state/store.ts";
import { HttpError, sendJson } from "./http.ts";

export interface StandingDeps {
  store?: Store;
  streamer: Streamer;
  home?: string;
  fields?: Fields;
}

/** `/api/standing` (fields, subfields, rung syllabi) and `/api/standing/prepare` (K1). */
export async function handleStanding(deps: StandingDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  if (path !== "/api/standing" && path !== "/api/standing/prepare") return false;
  const { store } = deps;
  if (!store || !deps.fields) throw new HttpError(503, "state_unavailable", "Standing isn't available.");
  const fields = deps.fields;
  const method = req.method ?? "GET";
  const body = () => {
    const view = standingView(store);
    return { fields: view, text: view.map(fieldText).filter(Boolean), pending: fields.pending(), prepare: fields.state };
  };

  if (path === "/api/standing" && method === "GET") {
    sendJson(res, 200, body());
    // Best effort, after answering: a read shouldn't fail because the file couldn't be written.
    writeStandingFile(store, deps.home ?? openmenteHome()).catch((err: unknown) => console.error(`standing: STANDING.md not written: ${(err as Error).message}`));
    return true;
  }
  if (path === "/api/standing/prepare" && method === "POST") {
    const config = await loadConfig(deps.home ?? openmenteHome());
    if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
    void fields.prepare();
    sendJson(res, 202, body());
    return true;
  }
  throw new HttpError(405, "method_not_allowed", "Method not allowed.");
}

/** Fields wired to the gateway's store and model settings. */
export function createFields(store: Store, streamer: Streamer, home: string): Fields {
  return new Fields({ store, streamer, config: () => loadConfig(home), log: (m) => console.error(m), onDone: () => writeStandingFile(store, home) });
}
