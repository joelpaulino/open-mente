import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { loadConfig, openmenteHome } from "../config.ts";
import { bandOf } from "../learner/band.ts";
import { sourceTextsFor } from "../library/library.ts";
import { ModelCallError } from "../models/runtime.ts";
import { generateItems } from "../packs/generate.ts";
import { packFor } from "../packs/registry.ts";
import type { BaseItem, PackContext } from "../packs/types.ts";
import { StateError, type Store, type WorksheetRow } from "../state/store.ts";
import { estimateWorksheet, quickEstimate } from "../usage/features.ts";
import { withUsage } from "../usage/scope.ts";
import { VerifierError } from "../verify/verifier.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { publicItem, type PracticeDeps } from "./practice.ts";
import { friendlyModelError } from "./setup.ts";

/** How many problems a worksheet may have, and over how many concepts. */
export const WORKSHEET_MAX = 20;
export const WORKSHEET_CONCEPTS_MAX = 6;

const MakeSchema = z.strictObject({
  conceptIds: z.array(z.string().min(1).max(64)).min(1).max(WORKSHEET_CONCEPTS_MAX),
  count: z.number().int().min(3).max(WORKSHEET_MAX).default(10),
  title: z.string().trim().max(120).optional().nullable(),
});

function toHttp(err: unknown): never {
  if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : 409, err.code, err.message);
  throw err;
}

/** What the page shows of a worksheet: its problems as the practice page shows them (answers only once attempted), and how far it is done. */
function view(store: Store, w: WorksheetRow) {
  const goal = store.getGoal(w.goalId);
  const rows = w.itemIds.map((id) => store.item(id));
  const titles = new Map(store.concepts(goal.id).map((c) => [c.id, c.title]));
  const first = rows.map((r) => r.attempts[0]);
  return {
    id: w.id,
    code: w.code,
    title: w.title,
    createdAt: w.createdAt,
    goal: { slug: goal.slug, statement: goal.statement },
    // The age band the page is laid out for (D101): the goal's grade as it is now.
    band: bandOf(goal.audienceGrade)?.id ?? null,
    concepts: [...new Set(rows.map((r) => r.conceptId))].map((id) => ({ id, title: titles.get(id) ?? "" })),
    items: rows.map((r) => ({ ...publicItem(r), concept: titles.get(r.conceptId) ?? "" })),
    // By first answers: the ones that count. A solution looked at before answering counts as not right.
    result: { problems: rows.length, answered: first.filter(Boolean).length, right: first.filter((a) => a?.kind === "answer" && a.correct).length },
  };
}

/** `count` problems over the concepts, as evenly as they go: the first concepts get the extra ones. */
export function shareOut(count: number, concepts: number): number[] {
  return Array.from({ length: concepts }, (_, i) => Math.floor(count / concepts) + (i < count % concepts ? 1 : 0));
}

/** `/api/goals/:slug/worksheets[...]` and `/api/worksheets/:id`. Returns false if the route isn't ours. */
export async function handleWorksheets(deps: PracticeDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const ofGoal = /^\/api\/goals\/([A-Za-z0-9-]+)\/worksheets(\/estimate)?$/.exec(path);
  const one = /^\/api\/worksheets\/([A-Za-z0-9-]+)$/.exec(path);
  if (!ofGoal && !one) return false;
  const store: Store | undefined = deps.store;
  if (!store) throw new HttpError(503, "state_unavailable", "Learner state isn't available.");
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";

  if (one) {
    try {
      const w = store.worksheet(one[1]!);
      if (method === "GET") {
        sendJson(res, 200, { worksheet: view(store, w) });
        return true;
      }
      if (method === "DELETE") {
        store.deleteWorksheet(w.id);
        await writeGoalWorkspace(store, home, w.goalId);
        sendJson(res, 200, { ok: true });
        return true;
      }
    } catch (err) {
      toHttp(err);
    }
    return false;
  }

  let goal;
  try {
    goal = store.getGoal(ofGoal![1]!);
  } catch (err) {
    toHttp(err);
  }

  // GET …/worksheets/estimate?concepts=N — what making one would take (shown on its button, D56).
  if (ofGoal![2]) {
    if (method !== "GET") return false;
    const concepts = Math.min(WORKSHEET_CONCEPTS_MAX, Math.max(1, Number(new URL(req.url ?? "", "http://x").searchParams.get("concepts")) || 1));
    const estimate = await quickEstimate(async () => {
      const config = await loadConfig(home);
      return config.models.primary ? estimateWorksheet({ db: store.db, config, openrouter: deps.openrouterPrices }, concepts) : null;
    });
    sendJson(res, 200, { estimate });
    return true;
  }

  if (method === "GET") {
    sendJson(res, 200, { worksheets: store.worksheets(goal.id) });
    return true;
  }
  if (method !== "POST") return false;

  const body = MakeSchema.parse(await readJsonBody(req));
  // Concepts of this goal that have practice of their own (not studied elsewhere, not a topic with its own roadmap).
  const all = new Map(store.concepts(goal.id).map((c) => [c.id, c]));
  const picked = [...new Set(body.conceptIds)].map((id) => all.get(id));
  if (picked.some((c) => !c)) throw new HttpError(404, "not_found", "A concept of this worksheet isn't in this goal.");
  const concepts = picked.map((c) => c!);
  for (const c of concepts) {
    if (c.subgoal || c.sameAs || c.big) throw new HttpError(409, "elsewhere", `"${c.title}" is studied on its own roadmap or in another goal: make its worksheet there.`);
    const pack = packFor(c);
    if (!pack) throw new HttpError(409, "pack_unsupported", `Practice for "${c.title}" isn't available yet, so it can't be on a worksheet.`);
    if (pack.needsVerifier && !deps.verifier) throw new HttpError(503, "verifier", "The checker isn't available.");
  }
  const config = await loadConfig(home);
  if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");

  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  try {
    const shares = shareOut(body.count, concepts.length);
    const made: { id: string; conceptId: string }[] = [];
    let rejected = 0;
    for (const [i, concept] of concepts.entries()) {
      if (abort.signal.aborted) break;
      const want = shares[i]!;
      if (!want) continue;
      send("progress", { stage: "concept", concept: concept.title, done: i, total: concepts.length });
      const pack = packFor(concept)!;
      const ctx: PackContext = { streamer: deps.streamer, config, verifier: deps.verifier, art: deps.art, goal, signal: abort.signal, sourceTexts: sourceTextsFor(store, concept.id) };
      // New problems, not ones already made for this concept (in practice, a lesson or another worksheet).
      const existing = store.items(concept.id).map((r) => String((r.body as BaseItem).prompt ?? ""));
      const result = await withUsage({ goalId: goal.id }, () =>
        generateItems(pack, ctx, { concept, count: want, difficulty: 2, avoid: existing, onProgress: (p) => send("progress", { ...p, concept: concept.title }) }),
      );
      rejected += result.rejected.length;
      for (const item of result.items) made.push({ id: store.addItem(concept.id, pack.id, item.type, item, item.difficulty, result.model), conceptId: concept.id });
    }
    if (abort.signal.aborted) {
      // Asked for and then left: nothing is kept half-made.
      for (const m of made) store.db.run("DELETE FROM items WHERE id = ?", m.id);
    } else if (made.length === 0) {
      send("error", { message: "No problems could be made for this worksheet just now. Try again." });
    } else {
      const title = body.title?.trim() || (concepts.length === 1 ? concepts[0]!.title : `${concepts[0]!.title} and ${concepts.length - 1} more`);
      const w = store.createWorksheet(goal.id, title, made.map((m) => m.id));
      await writeGoalWorkspace(store, home, goal.id);
      // Fewer than asked for is said, not hidden: the checker rejected the rest.
      send("done", { worksheet: view(store, w), asked: body.count, rejected });
    }
  } catch (err) {
    if (err instanceof ModelCallError) send("error", { message: friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") });
    else if (err instanceof VerifierError) send("error", { message: `The checker had a problem: ${err.message}` });
    else if (!abort.signal.aborted) {
      console.error("[gateway] worksheet generation failed", err);
      send("error", { message: "Couldn't make the worksheet." });
    }
  }
  res.end();
  return true;
}
