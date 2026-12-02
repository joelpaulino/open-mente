import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { loadConfig, openmenteHome } from "../config.ts";
import { addSource, SourceInputSchema } from "../library/library.ts";
import { resolveProvider } from "../models/providers.ts";
import { chainFor } from "../models/runtime.ts";
import { extractArticle, fetchImages, fetchPage, pastedBlocks, ReaderError, saveSnapshot, type Fetch } from "../library/reader.ts";
import { chooseDepth, DEPTH_INFO, DEPTHS, markSpace, planningChars, spaceMaterial } from "../space/space.ts";
import { StateError, type Store } from "../state/store.ts";
import { estimatePlan, estimateSession } from "../usage/estimate.ts";
import { quickEstimate } from "../usage/features.ts";
import type { OpenRouterPrices } from "../usage/prices.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";

const NewSpaceSchema = z.union([
  // A link: the page is downloaded and its readable text kept (RD1a).
  z.strictObject({ url: z.string().trim().min(1).max(2000) }),
  // A document read on the learner's side (a PDF or text file): its text, and what to call it.
  z.strictObject({ title: z.string().trim().min(2).max(300), text: z.string().trim().min(400, "That document has too little text to study.").max(600_000) }),
]);

export interface SpaceApiDeps {
  store?: Store;
  home?: string;
  fetchPage?: Fetch;
  openrouterPrices?: OpenRouterPrices;
}

/**
 * Research spaces (RS1): `POST /api/spaces` (from a link or a document's text; no model is called),
 * `GET /api/goals/:id/space` (the material's map, the depths with their estimates, the model that
 * would do the work) and `POST /api/goals/:id/space/depth`.
 */
export async function handleSpace(deps: SpaceApiDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const one = /^\/api\/goals\/([A-Za-z0-9-]+)\/space(\/depth)?$/.exec(path);
  if (path !== "/api/spaces" && !one) return false;
  const { store } = deps;
  if (!store) throw new HttpError(503, "state_unavailable", "Research spaces aren't available.");
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";
  try {
    if (path === "/api/spaces" && method === "POST") {
      const body = NewSpaceSchema.parse(await readJsonBody(req, 2_500_000));
      const profile = store.getProfile();
      // The page is read before anything is created: a link that can't be read leaves nothing behind.
      let article: ReturnType<typeof extractArticle>;
      let images: Awaited<ReturnType<typeof fetchImages>>["images"] = [];
      let url: string | null = null;
      if ("url" in body) {
        url = body.url;
        const read = extractArticle(await fetchPage(url, deps.fetchPage), url);
        const fetched = await fetchImages(read.blocks, url, deps.fetchPage);
        article = { ...read, blocks: fetched.blocks };
        images = fetched.images;
      } else {
        article = { title: body.title, byline: null, site: null, published: null, blocks: pastedBlocks(body.text) };
      }
      // Never more than the learner's study times add up to (rounded down to the half hour).
      const weekly = Math.floor(((profile?.slots ?? []).reduce((n, s) => n + s.minutes, 0) / 60) * 2) / 2;
      const slug = store.db.tx(() => {
        const goal = store.createGoal({
          kind: "competence",
          statement: `Understand "${article.title.slice(0, 180)}"`,
          weeklyHours: weekly > 0 ? weekly : 3,
          targetLevel: DEPTH_INFO.conversational.target,
          mode: "relaxed",
          language: profile?.language ?? "en",
        });
        markSpace(store, goal.id);
        const source = addSource(store, goal.id, SourceInputSchema.parse({ kind: url ? "site" : "text", title: (article.title.length >= 2 ? article.title : `Document: ${article.title}`).slice(0, 300), url: url ? new URL(url).toString() : null, concepts: [] }));
        saveSnapshot(store, source.id, article, url ? "link" : "paste", url, new Date(), images);
        return goal.slug;
      });
      await writeGoalWorkspace(store, home, store.getGoal(slug).id);
      sendJson(res, 201, { slug });
      return true;
    }
    if (one) {
      const goal = store.getGoal(one[1]!);
      if (!goal.space) throw new HttpError(404, "not_found", "This goal isn't a research space.");
      if (!one[2] && method === "GET") {
        const config = await loadConfig(home);
        // Every model the work can reach: the planner, the tutor and the grader, with what each falls back to.
        const models = [...new Set((["planner", "tutor", "grader", "drill"] as const).flatMap((role) => chainFor(config, role)))];
        const model = models[0] ?? null;
        const ctx = { db: store.db, config, openrouter: deps.openrouterPrices };
        // What the path would cost at each depth: planning it once from this material, then a session a concept.
        const estimates = model
          ? await quickEstimate(async () => {
              const plan = await estimatePlan(ctx, planningChars(store, goal));
              return Promise.all(DEPTHS.map(async (d) => ({ depth: d, plan, sessions: await estimateSession(ctx, DEPTH_INFO[d].concepts) })));
            })
          : null;
        sendJson(res, 200, {
          material: spaceMaterial(store, goal.id),
          depth: goal.depth ?? null,
          depths: DEPTHS.map((d) => {
            const { rule: _rule, ...info } = DEPTH_INFO[d];
            const e = estimates?.find((x) => x.depth === d);
            return { ...info, estimate: e ? { plan: e.plan, sessions: e.sessions } : null };
          }),
          // Which models do the work, and whether what they read leaves this computer: only when every one of them runs here.
          model: model ? { ref: model, refs: models, local: models.every((m) => resolveProvider(m.split("/")[0] ?? "")?.kind === "local") } : null,
        });
        return true;
      }
      if (one[2] && method === "POST") {
        const { depth } = z.strictObject({ depth: z.enum(DEPTHS) }).parse(await readJsonBody(req));
        const updated = chooseDepth(store, goal, depth);
        store.addJournal(goal.id, "goal", `Depth chosen: ${DEPTH_INFO[depth].label} (able to ${DEPTH_INFO[depth].can}).`);
        await writeGoalWorkspace(store, home, goal.id);
        sendJson(res, 200, { depth: updated.depth, targetLevel: updated.targetLevel });
        return true;
      }
    }
  } catch (err) {
    if (err instanceof ReaderError) throw new HttpError(422, "unreadable", err.message);
    if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : err.code === "invalid" ? 400 : 409, err.code, err.message);
    throw err;
  }
  throw new HttpError(405, "method_not_allowed", "Method not allowed.");
}
