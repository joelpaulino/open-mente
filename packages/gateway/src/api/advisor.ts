import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { loadConfig, openmenteHome } from "../config.ts";
import { ADVISOR_CHARS, ADVISOR_HISTORY, advisorMessages, advisorSystemPrompt, clearAdvisor, keepAdvisorTurn, startAdvisedGoal } from "../goal/advisor.ts";
import { chainFor, ModelCallError, resolveTarget, streamWithFallback, type Streamer } from "../models/runtime.ts";
import { StateError, type Store } from "../state/store.ts";
import { estimateCalls } from "../usage/estimate.ts";
import { quickEstimate } from "../usage/features.ts";
import type { OpenRouterPrices } from "../usage/prices.ts";
import { withUsage } from "../usage/scope.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { friendlyModelError } from "./setup.ts";

export interface AdvisorDeps {
  store?: Store;
  home?: string;
  streamer: Streamer;
  openrouterPrices?: OpenRouterPrices;
}

const AskSchema = z.object({ question: z.string().trim().min(1).max(ADVISOR_CHARS) });
const StartSchema = z.object({ title: z.string().trim().min(3).max(200), why: z.string().trim().max(1000).default("") });

/**
 * The advisor (AD1, AD2). `GET /api/advisor`: the conversation, and what a reply costs. `POST`: ask;
 * the reply is streamed as a tutor's is (`delta`, then `done` or `error`), and the turn is kept once it
 * has finished. `DELETE`: clear the conversation. `POST /api/advisor/goals`: start a course a reply
 * proposed (a GOAL line); no model is called.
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
  if (path !== "/api/advisor" && path !== "/api/advisor/goals") return false;
  const { store } = deps;
  if (!store) throw new HttpError(503, "state_unavailable", "The advisor isn't available.");
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";
  const learner = store.currentLearner();
  if (path === "/api/advisor/goals") {
    if (method !== "POST") throw new HttpError(405, "method_not_allowed", "Method not allowed.");
    const goal = startAdvisedGoal(store, StartSchema.parse(await readJsonBody(req)));
    await writeGoalWorkspace(store, home, goal.id);
    sendJson(res, 200, { slug: goal.slug });
    return true;
  }
  if (method === "GET") {
    const config = await loadConfig(home);
    const model = chainFor(config, "tutor")[0] ?? null;
    // What goes with every question: the instructions with the learner's goals, and the recent turns, at about four characters a token.
    const history = learner ? advisorMessages(store, learner.id).slice(-ADVISOR_HISTORY).reduce((n, m) => n + m.text.length, 0) : 0;
    const extraInput = learner ? Math.ceil((advisorSystemPrompt(store, learner).length + history) / 4) : 0;
    const estimate = model ? await quickEstimate(() => estimateCalls({ db: store.db, config, openrouter: deps.openrouterPrices }, [{ purpose: "tutor", calls: [1, 1], extraInput }])) : null;
    sendJson(res, 200, { messages: learner ? advisorMessages(store, learner.id) : [], ask: model ? { estimate, model } : null });
    return true;
  }
  if (method === "DELETE") {
    if (learner) clearAdvisor(store, learner.id);
    sendJson(res, 200, { messages: [] });
    return true;
  }
  if (method !== "POST") throw new HttpError(405, "method_not_allowed", "Method not allowed.");
  const { question } = AskSchema.parse(await readJsonBody(req));
  if (!learner) throw new HttpError(409, "profile_required", "Set up your profile first.");
  const config = await loadConfig(home);
  if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  try {
    const transcript = advisorMessages(store, learner.id)
      .slice(-ADVISOR_HISTORY)
      .map((m) => `${m.role === "user" ? "Learner" : "Advisor"}: ${m.text.slice(0, 4000)}`)
      .join("\n\n");
    const { text } = await withUsage({ purpose: "tutor", role: "tutor" }, () =>
      streamWithFallback(
        deps.streamer,
        chainFor(config, "tutor"),
        config,
        { systemPrompt: advisorSystemPrompt(store, learner), messages: [{ role: "user", content: `${transcript ? `Conversation so far:\n${transcript}\n\nLearner: ` : ""}${question}`, timestamp: Date.now() }] },
        (d) => send("delta", { text: d }),
        resolveTarget,
        { maxTokens: 3000, signal: abort.signal, live: true },
      ),
    );
    // A reply stopped half way (the learner left the page) isn't kept.
    if (!abort.signal.aborted && text.trim()) keepAdvisorTurn(store, learner.id, question, text.trim());
    send("done", {});
  } catch (err) {
    const msg = err instanceof ModelCallError ? friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") : "The advisor couldn't answer.";
    if (!abort.signal.aborted) send("error", { message: msg });
  }
  res.end();
  return true;
}
