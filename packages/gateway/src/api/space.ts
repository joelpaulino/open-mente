import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { loadConfig, openmenteHome } from "../config.ts";
import { addSource, SourceInputSchema } from "../library/library.ts";
import { resolveProvider } from "../models/providers.ts";
import { chainFor, ModelCallError, type Streamer } from "../models/runtime.ts";
import { startedFrom, startSuggestedGoal } from "../session/suggested.ts";
import { copySpaceSections, MAP_CHARS, recommendation, recommendGoals, sectionPlaces, sectionsDocument } from "../space/recommend.ts";
import { askTutor, CHECK_CHARS, checkUnderstanding, clearSpaceMessages, SELECTION_CHARS, spaceMessages, TUTOR_CHARS } from "../space/tutor.ts";
import { addFromLink, extractArticle, fetchImages, fetchPage, pastedBlocks, ReaderError, sameLink, saveSnapshot, type Fetch } from "../library/reader.ts";
import { chooseDepth, DEPTH_INFO, DEPTHS, markSpace, planningChars, spaceMaterial, spaceWithLink } from "../space/space.ts";
import { StateError, type Store } from "../state/store.ts";
import { estimateCalls, estimatePlan, estimateSession } from "../usage/estimate.ts";
import { quickEstimate } from "../usage/features.ts";
import type { OpenRouterPrices } from "../usage/prices.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { withUsage } from "../usage/scope.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { friendlyModelError } from "./setup.ts";

/** How well the learner wants to understand it (D66): chosen when the space is made, changed from its page. */
const depth = z.enum(DEPTHS).optional();
const NewSpaceSchema = z.union([
  // A link: the page is downloaded and its readable text kept (RD1a).
  z.strictObject({ url: z.string().trim().min(1).max(2000), depth }),
  // A document read on the learner's side (a PDF or text file): its text, and what to call it.
  z.strictObject({ title: z.string().trim().min(2).max(300), text: z.string().trim().min(400, "That document has too little text to study.").max(600_000), depth }),
]);

/** A turn with the tutor: a question, a selected passage to ask about, or a passage to have explained simply. */
const TutorSchema = z
  .strictObject({
    question: z.string().trim().min(2).max(500).optional(),
    selection: z.strictObject({ sourceId: z.number().int(), text: z.string().trim().min(3).max(SELECTION_CHARS) }).optional(),
    explain: z.boolean().optional(),
    /** Send the reply sentence by sentence as it is written (server-sent events), not whole at the end. */
    stream: z.boolean().optional(),
  })
  .refine((v) => !!v.question || !!v.selection, "Ask a question, or select a passage to ask about.")
  .refine((v) => !v.explain || (!!v.selection && !v.question), "To have a passage explained, select it and ask nothing else.");

export interface SpaceApiDeps {
  store?: Store;
  home?: string;
  streamer: Streamer;
  fetchPage?: Fetch;
  openrouterPrices?: OpenRouterPrices;
}

/**
 * Research spaces (RS1): `POST /api/spaces` (from a link or a document's text; no model is called),
 * `GET /api/goals/:id/space` (the material's map, the depths with their estimates, the model that
 * would do the work), `POST /api/goals/:id/space/depth`, and `/api/goals/:id/space/tutor` (RN2: the
 * conversation with the tutor beside the document — GET it, POST a question, DELETE to start over).
 * Also `/api/goals/:id/suggested-goals`, for any goal: the goals its tutor suggested that were started.
 */
export async function handleSpace(deps: SpaceApiDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const one = /^\/api\/goals\/([A-Za-z0-9-]+)\/space(\/depth|\/material|\/tutor|\/goals)?$/.exec(path);
  const check = /^\/api\/goals\/([A-Za-z0-9-]+)\/space\/tutor\/(\d+)\/check$/.exec(path);
  const suggested = /^\/api\/goals\/([A-Za-z0-9-]+)\/suggested-goals$/.exec(path);
  if (path !== "/api/spaces" && !one && !suggested && !check) return false;
  const { store } = deps;
  if (!store) throw new HttpError(503, "state_unavailable", "Research spaces aren't available.");
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";
  try {
    if (path === "/api/spaces" && method === "POST") {
      const body = NewSpaceSchema.parse(await readJsonBody(req, 2_500_000));
      // The same link again is the space you already have, not a second one.
      const already = "url" in body ? spaceWithLink(store, sameLink, body.url) : null;
      if (already) {
        sendJson(res, 200, { slug: already.slug, existing: true });
        return true;
      }
      // For the learner being shown when it was asked for (the page takes a while to read: they may have switched meanwhile).
      const profile = store.currentLearner();
      if (!profile) throw new HttpError(409, "profile_required", "Set up your profile first.");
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
      const weekly = Math.floor((profile.slots.reduce((n, s) => n + s.minutes, 0) / 60) * 2) / 2;
      const slug = store.db.tx(() => {
        const goal = store.createGoal({
          learnerId: profile.id,
          kind: "competence",
          statement: `Understand "${article.title.slice(0, 180)}"`,
          weeklyHours: weekly > 0 ? weekly : 3,
          targetLevel: DEPTH_INFO.conversational.target,
          mode: "relaxed",
          language: profile.language,
        });
        const space = markSpace(store, goal.id);
        if (body.depth) chooseDepth(store, space, body.depth);
        const source = addSource(store, goal.id, SourceInputSchema.parse({ kind: url ? "site" : "text", title: (article.title.length >= 2 ? article.title : `Document: ${article.title}`).slice(0, 300), url: url ? new URL(url).toString() : null, concepts: [] }));
        saveSnapshot(store, source.id, article, url ? "link" : "paste", url, new Date(), images);
        return goal.slug;
      });
      await writeGoalWorkspace(store, home, store.getGoal(slug).id);
      sendJson(res, 201, { slug });
      return true;
    }
    // /api/goals/:id/suggested-goals — goals this goal's (or space's) tutor suggested and the learner
    // started (D67): list them, or start one. An ordinary goal is made; no model is called.
    if (suggested) {
      const from = store.getGoal(suggested[1]!);
      if (method === "GET") {
        sendJson(res, 200, { started: startedFrom(store, from.id) });
        return true;
      }
      if (method === "POST") {
        const { sections, ...suggestion } = z
          .strictObject({ title: z.string().trim().min(3).max(120), why: z.string().trim().max(300).default(""), /** From a space's recommended goals: the sections it names become the goal's document. */ sections: z.array(z.string().trim().max(300)).max(8).optional() })
          .parse(await readJsonBody(req));
        const fromSections = !!from.space && !!sections?.length;
        // The sections are the goal's document (what its roadmap is planned from), and the space's copy of them one of its resources (what its lessons cite, RN3c).
        const goal = startSuggestedGoal(store, from, suggestion, fromSections ? sectionsDocument(store, from.id, sections!) : null, fromSections ? (g) => void copySpaceSections(store, from.id, g.id, sections!) : undefined);
        await writeGoalWorkspace(store, home, goal.id);
        sendJson(res, 201, { slug: goal.slug, started: startedFrom(store, from.id) });
        return true;
      }
    }
    // POST /space/tutor/:message/check — explain a tutor reply back and have that checked (RN2b). The grader is the only thing called.
    if (check && method === "POST") {
      const goal = store.getGoal(check[1]!);
      if (!goal.space) throw new HttpError(404, "not_found", "This goal isn't a research space.");
      const { explanation } = z.strictObject({ explanation: z.string().trim().min(20, "Explain it in a sentence or two at least.").max(CHECK_CHARS) }).parse(await readJsonBody(req));
      const config = await loadConfig(home);
      if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
      const message = await withUsage({ goalId: goal.id }, () => checkUnderstanding({ streamer: deps.streamer, config }, store, goal, Number(check[2]), explanation));
      await writeGoalWorkspace(store, home, goal.id);
      sendJson(res, 200, { message });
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
        // One question to the tutor: it reads the passages picked for it, the recent turns and the notebook's open questions; a reply that can't be used is asked for once more.
        const [estimates, askEstimate, checkEstimate] = model
          ? await Promise.all([
              quickEstimate(async () => {
                const plan = await estimatePlan(ctx, planningChars(store, goal));
                return Promise.all(DEPTHS.map(async (d) => ({ depth: d, plan, sessions: await estimateSession(ctx, DEPTH_INFO[d].concepts) })));
              }),
              quickEstimate(() => estimateCalls(ctx, [{ purpose: "tutor", calls: [1, 2], extraInput: Math.ceil(TUTOR_CHARS / 4) }])),
              // Explaining a reply back: one grading call, once more if its reply can't be used.
              quickEstimate(() => estimateCalls(ctx, [{ purpose: "grade", calls: [1, 2] }])),
            ])
          : [null, null, null];
        const tutors = chainFor(config, "tutor");
        sendJson(res, 200, {
          // The tutor answers questions about the material: it, not the planner, is who the passages go to.
          ask: tutors[0] ? { estimate: askEstimate, model: tutors[0], local: tutors.every((m) => resolveProvider(m.split("/")[0] ?? "")?.kind === "local") } : null,
          // What "Check my understanding" on a reply costs.
          check: model ? { estimate: checkEstimate } : null,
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
      // POST /space/material — add another link, file or pasted text to the space. No model is called.
      if (one[2] === "/material" && method === "POST") {
        const body = NewSpaceSchema.parse(await readJsonBody(req, 2_500_000));
        if ("url" in body) await addFromLink(store, goal.id, body.url, deps.fetchPage);
        else {
          const title = body.title;
          store.db.tx(() => {
            const source = addSource(store, goal.id, SourceInputSchema.parse({ kind: "text", title, concepts: [] }));
            saveSnapshot(store, source.id, { title, byline: null, site: null, published: null, blocks: pastedBlocks(body.text) }, "paste", null);
          });
        }
        sendJson(res, 201, { material: spaceMaterial(store, goal.id) });
        return true;
      }
      // /space/tutor — the conversation beside the document. A question's passages are found on this
      // computer; the tutor model is the only thing called.
      if (one[2] === "/tutor" && method === "GET") {
        sendJson(res, 200, { messages: spaceMessages(store, goal.id) });
        return true;
      }
      if (one[2] === "/tutor" && method === "DELETE") {
        clearSpaceMessages(store, goal.id);
        sendJson(res, 200, { messages: [] });
        return true;
      }
      if (one[2] === "/tutor" && method === "POST") {
        const input = TutorSchema.parse(await readJsonBody(req));
        const config = await loadConfig(home);
        if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
        const turnInput = { question: input.question ?? null, selection: input.selection ?? null, explain: input.explain ?? false };
        if (input.stream) {
          // Each sentence goes out as soon as it is written and its quote has been checked. Leaving
          // the page stops the model; nothing is saved unless the reply finishes.
          res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
          const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
          const abort = new AbortController();
          res.on("close", () => abort.abort());
          try {
            const turn = await withUsage({ goalId: goal.id }, () =>
              askTutor({ streamer: deps.streamer, config, signal: abort.signal }, store, goal, turnInput, (sentence) => send("sentence", { sentence })),
            );
            send("done", { messages: [turn.asked, turn.reply] });
          } catch (err) {
            if (!abort.signal.aborted) {
              const message = err instanceof ModelCallError ? friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") : (err as Error).message || "The tutor couldn't answer.";
              send("error", { message });
            }
          }
          res.end();
          return true;
        }
        const turn = await withUsage({ goalId: goal.id }, () => askTutor({ streamer: deps.streamer, config }, store, goal, turnInput));
        sendJson(res, 200, { messages: [turn.asked, turn.reply] });
        return true;
      }
      // /space/goals — the Goals tab (RN3b): the goals last recommended for this document, what "Recommend goals"
      // would cost, and the goals started from the space with their progress. POST asks for recommendations (one model call).
      if (one[2] === "/goals" && (method === "GET" || method === "POST")) {
        const config = await loadConfig(home);
        const tutors = chainFor(config, "tutor");
        if (method === "POST") {
          await readJsonBody(req);
          if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
          if (sectionPlaces(store, goal.id).length === 0) throw new HttpError(409, "conflict", "This space has no document to recommend goals from.");
          await withUsage({ goalId: goal.id }, () => recommendGoals({ streamer: deps.streamer, config }, store, goal));
        }
        const ctx = { db: store.db, config, openrouter: deps.openrouterPrices };
        // The document's map goes with the request: its size is what the call mostly costs.
        const mapChars = Math.min(MAP_CHARS, spaceMaterial(store, goal.id).reduce((n, m) => n + m.sections.length * 450, 0));
        const estimate = tutors[0] ? await quickEstimate(() => estimateCalls(ctx, [{ purpose: "goals", calls: [1, 2], extraInput: Math.ceil(mapChars / 4) }])) : null;
        // What the space's tutor suggested in conversation, newest first, without repeats.
        const suggested: { title: string; why: string }[] = [];
        for (const m of spaceMessages(store, goal.id).reverse()) for (const g of m.goals) if (!suggested.some((x) => x.title.toLowerCase() === g.title.toLowerCase())) suggested.push(g);
        sendJson(res, method === "POST" ? 201 : 200, {
          recommended: recommendation(store, goal.id),
          suggested: suggested.slice(0, 12),
          started: startedFrom(store, goal.id),
          // Where each section is in the document, for a goal's sections to be shown.
          sections: sectionPlaces(store, goal.id),
          depth: goal.depth ?? null,
          ask: tutors[0] ? { estimate, model: tutors[0], local: tutors.every((m) => resolveProvider(m.split("/")[0] ?? "")?.kind === "local") } : null,
        });
        return true;
      }
      if (one[2] === "/depth" && method === "POST") {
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
    if (err instanceof ModelCallError) throw new HttpError(502, "model", friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model"));
    if (err instanceof Error && /reply couldn't be used/.test(err.message)) throw new HttpError(502, "model", `${err.message} Try again.`);
    throw err;
  }
  throw new HttpError(405, "method_not_allowed", "Method not allowed.");
}
