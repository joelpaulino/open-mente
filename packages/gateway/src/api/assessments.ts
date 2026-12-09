import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { Assessments, needsPledge, type AssessmentRow } from "../assessment/assessments.ts";
import { loadConfig, openmenteHome } from "../config.ts";
import { CancelledError, ModelCallError } from "../models/runtime.ts";
import { StateError, type Store } from "../state/store.ts";
import { bandOf } from "../learner/band.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { publicItem, type PracticeDeps } from "./practice.ts";
import { estimateAssessment, quickEstimate } from "../usage/features.ts";
import { packFor } from "../packs/registry.ts";
import { friendlyModelError } from "./setup.ts";

export interface AssessmentDeps extends PracticeDeps {
  assessments?: Assessments;
}

const CreateSchema = z.strictObject({
  kind: z.enum(["diagnostic", "checkpoint"]),
  milestoneId: z.string().min(1).max(80).optional().nullable(),
  /** "I'll answer on my own" — required in strict mode and for "no outside help" courses. */
  pledge: z.boolean().optional(),
});

function toHttp(err: unknown): never {
  if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : 409, err.code, err.message);
  throw err;
}

/** An assessment with its questions as the learner may see them now. */
export function assessmentView(store: Store, assessments: Assessments, a: AssessmentRow) {
  const milestone = a.milestoneId ? store.milestones(a.goalId).find((m) => m.id === a.milestoneId) : undefined;
  return {
    ...a,
    milestoneTitle: milestone?.title ?? null,
    checkpoint: milestone?.checkpoint ?? null,
    // The age band of the goal's grade: the youngest answer without the formula box (PW1).
    band: bandOf(store.getGoal(a.goalId).audienceGrade)?.id ?? null,
    items: assessments.itemIds(a.id).map((id) => publicItem(store.item(id))),
  };
}

/** `/api/goals/:id/assessments` and `/api/assessments/:id/{finish,abandon}` (M6). */
export async function handleAssessments(deps: AssessmentDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const goalRoute = /^\/api\/goals\/([A-Za-z0-9-]+)\/assessments$/.exec(path);
  const one = /^\/api\/assessments\/([A-Za-z0-9-]+)(?:\/(finish|abandon))?$/.exec(path);
  if (!goalRoute && !one) return false;
  const { store } = deps;
  const assessments = deps.assessments ?? (store ? new Assessments({ store, streamer: deps.streamer, verifier: deps.verifier, art: deps.art }) : undefined);
  if (!store || !assessments) throw new HttpError(503, "state_unavailable", "Assessments aren't available.");
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";

  if (goalRoute) {
    let goal;
    try {
      goal = store.getGoal(goalRoute[1]!);
    } catch (err) {
      toHttp(err);
    }
    if (method === "GET") {
      // What each check would take: the starting-point check and each milestone's checkpoint. Never blocks the page.
      // Concepts whose pack needs the checker are skipped when it's missing, as create() does.
      const concepts = (kind: "diagnostic" | "checkpoint", milestoneId: string | null) => {
        try {
          return assessments.pick(goal, kind, milestoneId).filter((c) => !(packFor(c)?.needsVerifier && !deps.verifier)).length;
        } catch {
          return 0;
        }
      };
      const milestones = store.milestones(goal.id);
      const estimates = await quickEstimate(async () => {
        const config = await loadConfig(home);
        if (!config.models.primary) return null;
        const ctx = { db: store.db, config, openrouter: deps.openrouterPrices };
        return {
          diagnostic: await estimateAssessment(ctx, concepts("diagnostic", null)),
          checkpoints: Object.fromEntries(await Promise.all(milestones.map(async (m) => [m.id, await estimateAssessment(ctx, concepts("checkpoint", m.id))] as const))),
        };
      });
      sendJson(res, 200, {
        estimates,
        assessments: assessments.list(goal.id).filter((a) => a.status !== "abandoned"),
        checkpointReady: Object.fromEntries(store.milestones(goal.id).map((m) => [m.id, assessments.checkpointReady(goal, m.id)])),
        pledgeRequired: needsPledge(goal),
      });
      return true;
    }
    if (method === "POST") {
      const body = CreateSchema.parse(await readJsonBody(req));
      const config = await loadConfig(home);
      if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
      const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      try {
        const a = await assessments.create(goal, body.kind, body.milestoneId ?? null, config, (p) => send("progress", p), abort.signal, body.pledge ?? false);
        send("done", { assessment: assessmentView(store, assessments, a) });
      } catch (err) {
        if (err instanceof CancelledError || abort.signal.aborted) {
          if (!res.writableEnded && !res.destroyed) send("cancelled", {});
        } else if (err instanceof StateError) send("error", { message: err.message });
        else if (err instanceof ModelCallError) send("error", { message: friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") });
        else {
          console.error("[gateway] assessment failed", err);
          send("error", { message: (err as Error).message || "Couldn't prepare the assessment." });
        }
      }
      res.end();
      return true;
    }
  }

  if (one) {
    try {
      const a = assessments.get(one[1]!);
      if (!one[2] && method === "GET") {
        sendJson(res, 200, { assessment: assessmentView(store, assessments, a) });
        return true;
      }
      if (one[2] === "finish" && method === "POST") {
        const done = assessments.finish(a.id);
        await writeGoalWorkspace(store, home, a.goalId);
        sendJson(res, 200, { assessment: assessmentView(store, assessments, done) });
        return true;
      }
      if (one[2] === "abandon" && method === "POST") {
        sendJson(res, 200, { assessment: assessmentView(store, assessments, assessments.abandon(a.id)) });
        return true;
      }
    } catch (err) {
      toHttp(err);
    }
  }
  return false;
}
