import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { StateError } from "../state/store.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { checkStudyable, type SessionDeps } from "./session.ts";

const AddSchema = z.strictObject({
  goal: z.string().min(1).max(100),
  conceptId: z.string().min(1).max(64),
  /** What the learner wants the lesson to focus on (H1). */
  context: z.string().trim().max(1000).optional().nullable(),
});
const MoveSchema = z.strictObject({ by: z.union([z.literal(-1), z.literal(1)]) });
const HoldSchema = z.strictObject({ held: z.boolean() });

/**
 * The lesson queue (QU1):
 * GET    /api/lesson-queue              — every learner's queued lessons, and whether the queue is held
 * POST   /api/lesson-queue              — { goal, conceptId, context? } add a lesson to the end
 * DELETE /api/lesson-queue/:id          — take it out (a lesson it built and nobody started goes with it)
 * POST   /api/lesson-queue/:id/retry    — build a lesson that failed again
 * POST   /api/lesson-queue/:id/move     — { by: -1 | 1 } earlier or later
 * POST   /api/lesson-queue/hold         — { held } while models are being changed
 */
export async function handleQueue(deps: SessionDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  if (path !== "/api/lesson-queue" && !path.startsWith("/api/lesson-queue/")) return false;
  const queue = deps.lessonQueue;
  const store = deps.store;
  if (!queue || !store) throw new HttpError(503, "state_unavailable", "The lesson queue isn't available.");
  const method = req.method ?? "GET";
  try {
    if (path === "/api/lesson-queue" && method === "GET") return void sendJson(res, 200, queue.view()), true;
    if (path === "/api/lesson-queue" && method === "POST") {
      const { goal: ref, conceptId, context } = AddSchema.parse(await readJsonBody(req));
      const goal = store.getGoal(ref);
      checkStudyable(store, goal, conceptId);
      const item = queue.add(goal.id, conceptId, context?.trim() || null);
      return void sendJson(res, 200, { item, ...queue.view() }), true;
    }
    if (path === "/api/lesson-queue/hold" && method === "POST") {
      const { held } = HoldSchema.parse(await readJsonBody(req));
      await queue.hold(held);
      return void sendJson(res, 200, queue.view()), true;
    }
    const m = /^\/api\/lesson-queue\/([A-Za-z0-9-]+)(?:\/(retry|move))?$/.exec(path);
    if (!m) return false;
    const id = m[1]!;
    if (!m[2] && method === "DELETE") queue.remove(id);
    else if (m[2] === "retry" && method === "POST") {
      await readJsonBody(req);
      queue.retry(id);
    } else if (m[2] === "move" && method === "POST") queue.move(id, MoveSchema.parse(await readJsonBody(req)).by);
    else return false;
    sendJson(res, 200, queue.view());
    return true;
  } catch (err) {
    if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : 409, err.code, err.message);
    throw err;
  }
}
