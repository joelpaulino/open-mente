import type { IncomingMessage, ServerResponse } from "node:http";
import { planningSourcesWithDocument } from "../goal/document.ts";
import { linkSpaceSections } from "../space/recommend.ts";
import { z } from "zod";
import { loadConfig, openmenteHome } from "../config.ts";
import { CancelledError, ModelCallError } from "../models/runtime.ts";
import { generatePlan, PlannerError, type PlanProgress } from "../planner/planner.ts";
import { planBuildsFor, type BuildEvent } from "../planner/builds.ts";
import { checkPath, linkPath, planningChars, planningRules, planningSources } from "../space/space.ts";
import { generateExtension, headroom } from "../planner/extend.ts";
import type { OtherConcept } from "../planner/draft.ts";
import { requiredDependents, suggestLowering } from "../planner/lower.ts";
import { StateError, type Goal, type Store } from "../state/store.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { friendlyModelError } from "./setup.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import type { LearnerDeps } from "./learner.ts";
import type { SetupDeps } from "./setup.ts";
import type { Fields } from "../standing/fields.ts";
import { plannerKnown } from "../standing/next.ts";

/**
 * What the learner's other goals already contain, for the planner (D93): their own concepts, each
 * with a code (not this goal's own family: `sameAsCandidates` leaves it out). Not for a research
 * space, which is read, not planned. A failure here never blocks planning.
 */
/** Topics of the draft being replaced that a goal of the learner's covers (D96): the planner is asked to keep them by name. */
function coveredFor(store: Store, goal: Goal): { title: string; goal: string }[] {
  const plan = store.currentPlan(goal.id);
  if (plan?.status !== "draft") return [];
  const out = [];
  for (const c of plan.plan.draft.concepts) {
    if (!c.coveredBy) continue;
    try {
      out.push({ title: c.title, goal: store.getGoal(c.coveredBy).statement });
    } catch {
      // that goal is gone: nothing covers the topic any more
    }
  }
  return out;
}

function othersFor(store: Store, goal: Goal): OtherConcept[] {
  if (goal.space) return [];
  try {
    const out: OtherConcept[] = [];
    for (const group of store.sameAsCandidates(goal.id)) {
      for (const c of group.concepts) {
        if (out.length >= 150) return out;
        out.push({
          code: `S${out.length + 1}`,
          conceptId: c.id,
          title: c.title,
          goal: group.goal.statement,
          standing: c.status === "mastered" ? "mastered" : c.estimate === null ? "not started" : `in progress, ${Math.round(c.estimate * 100)}%`,
        });
      }
    }
    return out;
  } catch (err) {
    console.error(`planner: other goals' concepts skipped: ${(err as Error).message}`);
    return [];
  }
}

/** What the learner has proven, for the planner; a failure here never blocks planning. */
function knownFor(store: Store, goal: Goal): string | null {
  try {
    return plannerKnown(store, goal);
  } catch (err) {
    console.error(`standing: planner context skipped: ${(err as Error).message}`);
    return null;
  }
}
import type { SessionPreparer } from "../session/prepare.ts";
import { mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { estimatePlan } from "../usage/estimate.ts";
import { quickEstimate } from "../usage/features.ts";
import type { OpenRouterPrices } from "../usage/prices.ts";
import { goalDir } from "../workspace/write.ts";
import type { ParentTopic } from "../planner/prompt.ts";

/** For a sub-goal's planner: where it sits in the roadmap above it (H2). */
function parentTopic(store: Store, goal: Goal): ParentTopic | null {
  if (!goal.parentGoalId || !goal.parentConceptId) return null;
  const siblings = store.concepts(goal.parentGoalId);
  const self = siblings.find((c) => c.id === goal.parentConceptId);
  if (!self) return null;
  return {
    path: [...store.ancestors(goal.id).map((g) => g.statement)],
    title: self.title,
    criteria: self.masteryCriteria,
    earlier: siblings.slice(0, siblings.indexOf(self)).map((c) => c.title).slice(-25),
    later: siblings.slice(siblings.indexOf(self) + 1).map((c) => c.title).slice(0, 25),
  };
}

const SourceSchema = z.strictObject({
  kind: z.enum(["syllabus", "exam_spec", "notes"]),
  title: z.string().trim().min(1).max(120).optional(),
  text: z.string().trim().min(20, "Paste at least a few lines.").max(60_000),
});

const GenerateSchema = z.strictObject({
  feedback: z.string().trim().max(2000).optional().nullable(),
  /** Only listen to a build that's running (a page back from a reload): never start one. */
  join: z.boolean().optional(),
});

const LEVELS = ["familiar", "working", "proficient", "expert"] as const;
const ExtendSchema = z.strictObject({
  targetLevel: z.enum(LEVELS),
  targetNote: z.string().trim().max(500).optional().nullable(),
  feedback: z.string().trim().max(2000).optional().nullable(),
});

const LowerSchema = z.strictObject({
  targetLevel: z.enum(LEVELS),
  targetNote: z.string().trim().max(500).optional().nullable(),
});
const LowerApplySchema = LowerSchema.extend({ conceptIds: z.array(z.string().max(64)).max(200) });

const SOURCE_TITLE = { syllabus: "Course syllabus", exam_spec: "Exam specification", notes: "Notes" } as const;

/** Handles `/api/goals/:id/plan*` and `/api/goals/:id/sources`. */
export async function handlePlan(
  deps: SetupDeps & LearnerDeps & { preparer?: SessionPreparer; fields?: Fields },
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
): Promise<boolean> {
  const m = /^\/api\/goals\/([A-Za-z0-9-]+)\/(plan|sources|plan\/cancel|plan\/reopen|plan\/(\d+)\/(?:approve|reject)|plan\/extend|plan\/extend\/(\d+)(?:\/(approve))?|plan\/lower|plan\/lower\/apply|plan\/redo)$/.exec(path);
  if (!m) return false;
  const store = deps.store;
  if (!store) throw new HttpError(503, "state_unavailable", "Learner state isn't available.");
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";
  const builds = planBuildsFor(store);

  let goal;
  try {
    goal = store.getGoal(m[1]!);
  } catch (err) {
    if (err instanceof StateError) throw new HttpError(404, "not_found", err.message);
    throw err;
  }

  // GET /plan — current plan (approved, else newest draft) and the goal's sources.
  if (m[2] === "plan" && method === "GET") {
    sendJson(res, 200, { plan: store.currentPlan(goal.id) ?? null, sources: store.sources(goal.id), milestones: store.milestones(goal.id), build: builds.status(goal.id) });
    return true;
  }

  // PUT /sources — attach or replace the syllabus / exam spec.
  if (m[2] === "sources" && method === "PUT") {
    const body = SourceSchema.parse(await readJsonBody(req));
    const source = store.setSource(goal.id, body.kind, body.title ?? SOURCE_TITLE[body.kind], body.text);
    store.addJournal(goal.id, "source", `${source.title} added (${source.text.length.toLocaleString("en")} characters).`);
    await writeGoalWorkspace(store, home, goal.id);
    sendJson(res, 200, { source });
    return true;
  }

  // POST /plan — build a draft, or listen to the build that's already running. Progress arrives as
  // server-sent events. The build belongs to the gateway (D59): closing the request doesn't stop it,
  // so a reload loses nothing; POST /plan/cancel stops it.
  if (m[2] === "plan" && method === "POST") {
    const body = GenerateSchema.parse(await readJsonBody(req));
    const config = await loadConfig(home);
    // A build that was just cancelled is let finish first, so this request never joins a dying one.
    if (builds.isStopping(goal.id)) await builds.settled(goal.id);
    // Read after the last await: whether to join, answer or start is decided on what is true now.
    const joining = builds.isBuilding(goal.id);
    if (!joining && !body.join && store.concepts(goal.id).length > 0) throw new HttpError(409, "has_plan", "This goal already has a roadmap.");
    if (!joining && !body.join && !config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");

    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
    res.flushHeaders(); // a page joining a quiet build learns at once that it's connected
    const listener = (e: BuildEvent) => {
      if (res.writableEnded || res.destroyed) return;
      const { type, ...data } = e;
      res.write(`event: ${type}\ndata: ${JSON.stringify(type === "progress" ? (e as { progress: PlanProgress }).progress : data)}\n\n`);
    };
    res.on("close", () => builds.leave(goal.id, listener));
    if (body.join && !joining) {
      // It ended while the page was away: say how, without building again.
      const last = builds.status(goal.id).last;
      const draft = store.currentPlan(goal.id);
      if (last?.state === "done" && draft?.status === "draft") listener({ type: "done", plan: draft });
      else if (last?.state === "failed") listener({ type: "error", message: last.message, ...(last.problems ? { problems: last.problems } : {}) });
      else if (last?.state === "cancelled") listener({ type: "cancelled" });
      // Nothing is known of it (the app was restarted while it was building): say so, don't just go quiet.
      else listener({ type: "error", message: "The build was interrupted before it finished, so nothing was saved." });
      res.end();
      return true;
    }
    await builds.build(goal.id, listener, async (signal, onProgress) => {
      let lastWriting = 0;
      try {
        const result = await generatePlan({
          streamer: deps.streamer,
          config,
          goal,
          profile: store.learnerOf(goal.id),
          // A research space is planned from its material, at the depth chosen (RS1).
          // A goal with a course document (D97) is planned from the whole of it, not from the first part typed into the goal's form.
          sources: goal.space ? planningSources(store, goal) : planningSourcesWithDocument(store, goal.id),
          material: planningRules(store, goal),
          ...(checkPath(store, goal) ? { check: checkPath(store, goal)! } : {}),
          feedback: body.feedback ?? null,
          known: knownFor(store, goal),
          others: othersFor(store, goal),
          covered: coveredFor(store, goal),
          parent: parentTopic(store, goal),
          signal,
          onProgress: (p: PlanProgress) => {
            // Throttle "writing" updates to roughly every 400 characters.
            if (p.stage === "writing") {
              if (p.chars - lastWriting < 400) return;
              lastWriting = p.chars;
            }
            onProgress(p);
          },
        });
        if (signal.aborted) return { type: "cancelled" };
        // Nobody may have been watching while it was built: the goal can have been deleted, or an
        // earlier draft approved, meanwhile. Then there's nothing to save this draft to.
        try {
          const now = store.getGoal(goal.slug);
          if (now.id !== goal.id || store.concepts(goal.id).length > 0) return { type: "cancelled" };
        } catch {
          return { type: "cancelled" };
        }
        const plan = store.saveDraftPlan(goal.id, { ...result, feedback: body.feedback ?? null });
        store.addJournal(goal.id, "plan", `Draft roadmap generated by ${result.model}.`);
        return { type: "done", plan };
      } catch (err) {
        // Cancelled: nothing is saved and nothing is logged as a failure.
        if (err instanceof CancelledError || signal.aborted) return { type: "cancelled" };
        if (err instanceof PlannerError) return { type: "error", message: err.message, problems: err.problems };
        if (err instanceof ModelCallError) return { type: "error", message: friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") };
        console.error("[gateway] planning failed", err);
        return { type: "error", message: "Planning failed unexpectedly." };
      }
    });
    if (!res.writableEnded && !res.destroyed) res.end();
    return true;
  }

  // POST /plan/cancel — stop the build (its model call is aborted; nothing is saved).
  if (m[2] === "plan/cancel" && method === "POST") {
    const cancelled = builds.cancel(goal.id);
    await builds.settled(goal.id);
    sendJson(res, 200, { cancelled });
    return true;
  }

  // GET /plan/redo — what starting the roadmap over would remove, and what a new one costs.
  // POST /plan/redo { confirm: true } — do it (destructive, any time; D58).
  if (m[2] === "plan/redo" && method === "GET") {
    const config = await loadConfig(home);
    const estimate = config.models.primary ? await quickEstimate(() => estimatePlan({ db: store.db, config, openrouter: (deps as { openrouterPrices?: OpenRouterPrices }).openrouterPrices }, goal.space ? planningChars(store, goal) : 0)) : null;
    sendJson(res, 200, { impact: store.redoImpact(goal.id), estimate });
    return true;
  }
  if (m[2] === "plan/redo" && method === "POST") {
    z.strictObject({ confirm: z.literal(true) }).parse(await readJsonBody(req));
    // Nothing should be preparing or building for a roadmap that's about to go.
    for (const g of [goal, ...store.descendants(goal.id)]) if (builds.cancel(g.id)) await builds.settled(g.id);
    if (deps.preparer?.cancel(goal.id)) await deps.preparer.settled(goal.id);
    for (const g of store.descendants(goal.id)) if (deps.preparer?.cancel(g.id)) await deps.preparer.settled(g.id);
    try {
      const below = store.redoRoadmap(goal.id);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      for (const g of below) {
        // The roadmap is already gone: a folder that can't be moved is logged, not a failed request.
        try {
          const dir = goalDir(home, g.slug);
          if (!(await stat(dir).catch(() => null))) continue;
          await mkdir(join(home, "trash"), { recursive: true, mode: 0o700 });
          await rename(dir, join(home, "trash", `${g.slug}-${stamp}`));
        } catch (err) {
          console.error(`[gateway] couldn't move ${g.slug} to the trash: ${(err as Error).message}`);
        }
      }
      await writeGoalWorkspace(store, home, goal.id);
      // A sub-goal started over: its parent's PLAN.md says so.
      if (goal.parentGoalId) await writeGoalWorkspace(store, home, goal.parentGoalId);
      sendJson(res, 200, { ok: true, removedSubgoals: below.length });
    } catch (err) {
      if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : 409, err.code, err.message);
      throw err;
    }
    return true;
  }

  // POST /plan/reopen — "Rebuild roadmap": back to the draft review while nothing has been studied.
  if (m[2] === "plan/reopen" && method === "POST") {
    // A session being prepared for the old roadmap is now pointless.
    if (deps.preparer?.cancel(goal.id)) await deps.preparer.settled(goal.id);
    try {
      const plan = store.reopenPlan(goal.id);
      await writeGoalWorkspace(store, home, goal.id);
      // Sort the new concepts into fields and write any new subfield's syllabus (K1), in the background.
      void deps.fields?.prepare();
      sendJson(res, 200, { plan });
    } catch (err) {
      if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : 409, err.code, err.message);
      throw err;
    }
    return true;
  }

  // POST /plan/extend — raise the target (G2): the planner proposes additions, streamed like a draft;
  // they're saved for review, and nothing changes until they're approved.
  if (m[2] === "plan/extend" && method === "POST") {
    const body = ExtendSchema.parse(await readJsonBody(req));
    const base = store.currentPlan(goal.id);
    if (!base || base.status !== "approved") throw new HttpError(409, "no_plan", "Approve a roadmap first.");
    if (LEVELS.indexOf(body.targetLevel) <= LEVELS.indexOf(goal.targetLevel)) {
      throw new HttpError(400, "invalid_request", "Choose a level above the current target.");
    }
    // Checked before any model call: a full roadmap would fail every attempt and cost each one.
    if (!headroom(base.plan.draft)) {
      throw new HttpError(409, "plan_full", "This roadmap is at its size limit (60 concepts, 16 milestones), so it can't take more. Start a new goal for the next level.");
    }
    // A space goes deeper into its material: with none left there is nothing to plan from, and the
    // additions would be taught from the model's own knowledge without saying so.
    if (goal.space && planningChars(store, goal) === 0) {
      throw new HttpError(409, "no_material", "This space has no material left to go deeper into. Save an article in Resources first.");
    }
    const config = await loadConfig(home);
    if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    let lastWriting = 0;
    try {
      const mastered = new Set(store.concepts(goal.id).filter((c) => c.status === "mastered").map((c) => c.title));
      const result = await generateExtension({
        streamer: deps.streamer,
        config,
        goal,
        base: base.plan.draft,
        target: body.targetLevel,
        targetNote: body.targetNote ?? null,
        mastered,
        optional: store.optionalTitles(goal.id),
        feedback: body.feedback ?? null,
        previous: body.feedback ? (store.pendingExtension(goal.id)?.extension ?? null) : null,
        // A research space goes deeper into its material: the additions name the sections that teach them (RS3).
        ...(goal.space ? { material: { rules: planningRules(store, goal, body.targetLevel)!, sources: planningSources(store, goal) }, ...(checkPath(store, goal) ? { check: checkPath(store, goal)! } : {}) } : {}),
        signal: abort.signal,
        onProgress: (p: PlanProgress) => {
          if (p.stage === "writing") {
            if (p.chars - lastWriting < 400) return;
            lastWriting = p.chars;
          }
          send("progress", p);
        },
      });
      const extension = store.saveExtension(goal.id, {
        targetLevel: body.targetLevel,
        targetNote: body.targetNote ?? null,
        extension: result.extension,
        model: result.model,
        attempts: result.attempts,
        feedback: body.feedback ?? null,
      });
      store.addJournal(goal.id, "plan", `Additions for a ${body.targetLevel} target proposed by ${result.model}.`);
      send("done", { extension });
    } catch (err) {
      if (err instanceof CancelledError || abort.signal.aborted) {
        if (!res.writableEnded && !res.destroyed) send("cancelled", {});
      } else if (err instanceof PlannerError) send("error", { message: err.message, problems: err.problems });
      else if (err instanceof ModelCallError) send("error", { message: friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") });
      else {
        console.error("[gateway] extending the roadmap failed", err);
        send("error", { message: "Proposing additions failed unexpectedly." });
      }
    }
    res.end();
    return true;
  }

  // POST /plan/lower — lower the target (G2b): the planner suggests which required concepts the lower
  // level doesn't need. Nothing changes; the learner confirms with /plan/lower/apply.
  if ((m[2] === "plan/lower" || m[2] === "plan/lower/apply") && method === "POST") {
    const apply = m[2] === "plan/lower/apply";
    const body = apply ? LowerApplySchema.parse(await readJsonBody(req)) : LowerSchema.parse(await readJsonBody(req));
    const base = store.currentPlan(goal.id);
    if (!base || base.status !== "approved") throw new HttpError(409, "no_plan", "Approve a roadmap first.");
    if (LEVELS.indexOf(body.targetLevel) >= LEVELS.indexOf(goal.targetLevel)) {
      throw new HttpError(400, "invalid_request", "Choose a level below the current target.");
    }
    const concepts = store.concepts(goal.id);
    if (apply) {
      const ids = new Set((body as z.infer<typeof LowerApplySchema>).conceptIds);
      // Anything already optional stays so; something still required can't build on an optional concept.
      const optional = new Set([...ids, ...concepts.filter((c) => c.optional).map((c) => c.id)]);
      if (concepts.every((c) => optional.has(c.id))) throw new HttpError(400, "invalid_request", "Keep at least one concept required: there would be nothing left to study.");
      const problems = requiredDependents(concepts, optional);
      if (problems.length) throw new HttpError(400, "invalid_request", problems[0]!);
      try {
        store.lowerTarget(goal.id, body.targetLevel, body.targetNote ?? null, [...ids]);
      } catch (err) {
        if (err instanceof StateError) throw new HttpError(400, err.code, err.message);
        throw err;
      }
      await writeGoalWorkspace(store, home, goal.id);
      sendJson(res, 200, { ok: true });
      return true;
    }
    const config = await loadConfig(home);
    if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    try {
      const suggestion = await suggestLowering({
        streamer: deps.streamer,
        config,
        goal,
        // Topics with their own roadmap aren't offered: setting one aside would leave that roadmap running.
        concepts: concepts.filter((c) => !c.optional && !c.subgoal),
        // They stay required, so nothing they build on can be set aside either.
        kept: concepts.filter((c) => !c.optional && c.subgoal),
        target: body.targetLevel,
        targetNote: body.targetNote ?? null,
        signal: abort.signal,
      });
      sendJson(res, 200, suggestion);
    } catch (err) {
      if (err instanceof CancelledError || abort.signal.aborted) return true;
      if (err instanceof PlannerError) throw new HttpError(502, "planner", err.message);
      if (err instanceof ModelCallError) throw new HttpError(502, "model", friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model"));
      throw err;
    }
    return true;
  }

  // POST /plan/extend/:id/approve — append the additions and raise the target. DELETE — discard them.
  if (m[4]) {
    const id = Number(m[4]);
    try {
      if (m[5] === "approve" && method === "POST") {
        // In a research space the new concepts' readings are the sections that teach them, as for the first
        // path. Approved and linked together: steps are never added without their readings.
        const extension = store.db.tx(() => {
          const approved = store.approveExtension(goal.id, id);
          linkPath(store, goal, approved.extension);
          linkSpaceSections(store, goal.id, approved.extension.concepts.map((c) => c.title));
          return approved;
        });
        await writeGoalWorkspace(store, home, goal.id);
        // Sort the new concepts into fields (K1), in the background.
        void deps.fields?.prepare();
        sendJson(res, 200, { extension });
        return true;
      }
      if (!m[5] && method === "DELETE") {
        store.discardExtension(goal.id, id);
        sendJson(res, 200, { ok: true });
        return true;
      }
    } catch (err) {
      if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : 409, err.code, err.message);
      throw err;
    }
    return false;
  }

  // POST /plan/:id/approve — turn the draft into the goal's concept graph.
  // POST /plan/:id/reject — put a draft aside. No model is called; the goal is back to "Build my roadmap".
  if (m[3] && method === "POST" && path.endsWith("/reject")) {
    try {
      store.rejectDraft(goal.id, Number(m[3]));
      // The plan file said a draft was waiting for review.
      await writeGoalWorkspace(store, home, goal.id);
      sendJson(res, 200, { ok: true });
    } catch (err) {
      if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : 409, err.code, err.message);
      throw err;
    }
    return true;
  }

  if (m[3] && method === "POST") {
    try {
      const plan = store.approvePlan(goal.id, Number(m[3]));
      // In a research space each concept's reading is the material's sections that teach it.
      linkPath(store, goal, plan.plan.draft);
      // A goal started from a space: each concept cites the sections the goal is about (RN3c).
      linkSpaceSections(store, goal.id);
      await writeGoalWorkspace(store, home, goal.id);
      // A sub-goal's roadmap changes what its parent's PLAN.md says about the topic.
      if (goal.parentGoalId) await writeGoalWorkspace(store, home, goal.parentGoalId);
      // Sort the new concepts into fields and write any new subfield's syllabus (K1), in the background.
      void deps.fields?.prepare();
      sendJson(res, 200, { plan });
    } catch (err) {
      if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : 409, err.code, err.message);
      throw err;
    }
    return true;
  }

  return false;
}
