import { execFile } from "node:child_process";
import { mkdir, rename, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { z } from "zod";
import { loadConfig, openmenteHome, saveConfig } from "../config.ts";
import { documentInfo, removeFigureFiles } from "../goal/document.ts";
import { judgeTopicFit, topicCandidates } from "../goal/fit.ts";
import { chainFor, type Streamer } from "../models/runtime.ts";
import { GRADES, StateError, type Store } from "../state/store.ts";
import { estimateCalls } from "../usage/estimate.ts";
import { quickEstimate } from "../usage/features.ts";
import type { OpenRouterPrices } from "../usage/prices.ts";
import { withUsage } from "../usage/scope.ts";
import { planBuildsFor } from "../planner/builds.ts";
import { goalDir, scheduleStandingWrite, writeGoalWorkspace } from "../workspace/write.ts";
import { join } from "node:path";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { packFor } from "../packs/registry.ts";
import { missedStudyTimes } from "../session/missed.ts";

export interface LearnerDeps {
  store?: Store;
  home?: string;
  /** Opens a folder in the OS file manager. Injectable for tests. */
  reveal?: (dir: string) => Promise<void>;
  /** For the one thing here that asks a model: the tutor's check of which goals fit a topic (D96). */
  openrouterPrices?: OpenRouterPrices;
}

/** Open a directory in Finder / Explorer / the Linux file manager. Arguments only, no shell. */
export function revealInFileManager(dir: string): Promise<void> {
  const [cmd, args] =
    process.platform === "darwin" ? ["open", [dir]] : process.platform === "win32" ? ["explorer", [dir]] : ["xdg-open", [dir]];
  return new Promise((resolve, reject) => {
    execFile(cmd as string, args as string[], (err) => (err && process.platform !== "win32" ? reject(err) : resolve()));
  });
}

/** "/Users/ada/.openmente/…" → "~/.openmente/…" for display. */
export function displayPath(path: string, home = homedir()): string {
  return home && (path === home || path.startsWith(home + "/")) ? "~" + path.slice(home.length) : path;
}

const isTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
const isLanguageTag = (tag: string) => {
  try {
    return Intl.getCanonicalLocales(tag).length === 1;
  } catch {
    return false;
  }
};

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

const ProfileSchema = z.strictObject({
  name: optionalText(80),
  /** A school grade (D100); null: none. Left out when saving a profile: kept as it is. */
  grade: z.enum(GRADES).nullish(),
  language: z.string().refine(isLanguageTag, "Unknown language code."),
  timezone: z.string().refine(isTimeZone, "Unknown time zone."),
  slots: z
    .array(
      z.strictObject({
        weekday: z.number().int().min(0).max(6),
        start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM."),
        minutes: z.number().int().min(5).max(720),
      }),
    )
    .max(28),
});

const GoalFields = {
    kind: z.enum(["competence", "course", "exam", "skill", "maintenance"]),
    statement: text(200),
    why: optionalText(1000),
    deadline: z.iso.date().optional().nullable(),
    weeklyHours: z.number().positive().max(80),
    selfEstimate: z.enum(["new", "some", "rusty", "comfortable"]).optional().nullable(),
    selfEstimateNote: optionalText(500),
    targetLevel: z.enum(["familiar", "working", "proficient", "expert"]),
    targetNote: optionalText(500),
    mode: z.enum(["relaxed", "strict"]),
    integrity: z.enum(["feedback", "no_outside_help"]).optional(),
    /** The grade this goal is taught at, when it isn't the learner's (D100); null: the learner's. */
    grade: z.enum(GRADES).nullish(),
    language: z.string().refine(isLanguageTag, "Unknown language code.").optional(),
    /** Course syllabus or exam spec, pasted as text. */
    sourceText: z.string().trim().max(60_000).optional().nullable(),
};

// Dates are optional for every kind, courses and exams too: the plan is paced to one when it's given.
const GoalSchema = z.strictObject(GoalFields);

/** Everything but kind, language and the syllabus (sources have their own endpoint) can change. */
const { kind: _kind, language: _language, sourceText: _sourceText, ...editable } = GoalFields;
/** `rebuild`: a change to the goal, target or starting point of an unstarted roadmap reopens it (Store.updateGoal). */
const GoalPatchSchema = z.strictObject({ ...editable, rebuild: z.boolean() }).partial();

function stateToHttp(err: unknown): never {
  if (err instanceof StateError) {
    throw new HttpError(err.code === "not_found" ? 404 : err.code === "conflict" ? 409 : 400, err.code, err.message);
  }
  throw err;
}

function requireStore(deps: LearnerDeps): Store {
  if (!deps.store) throw new HttpError(503, "state_unavailable", "Learner state isn't available.");
  return deps.store;
}

function goalSummary(store: Store, goalId: string, workspace: string) {
  const goal = store.getGoal(goalId);
  const concepts = store.concepts(goal.id);
  return {
    goal,
    // `practice`: the concept's pack has verified practice (packs/registry.ts), so the UI needn't keep a list.
    concepts: concepts.map((c) => ({ ...c, practice: !!packFor(c) })),
    dueCards: store.dueCards(goal.id).length,
    totalCards: store.allCards(goal.id).length,
    workspace,
    workspaceDisplay: displayPath(workspace),
    milestones: store.milestones(goal.id),
    plan: store.currentPlan(goal.id) ?? null,
    /** A sub-goal's place (H2): the goals above it, top first, and the concept it expands. */
    ancestors: store.ancestors(goal.id).map((g) => ({ slug: g.slug, statement: g.statement })),
    /** The course document the goal was built with (D97): its name, pages and figures. */
    document: documentInfo(store, goal.id),
    /** The topics, in other goals, that this goal covers (D96). */
    covers: store.covers(goal.id),
    /** For a topic's own goal that has no roadmap yet: goals the learner already has that could cover the topic instead (D96), those that fit first. */
    ...(goal.parentConceptId && concepts.length === 0
      ? (({ candidates, judged }) => ({ fits: candidates, fitsJudged: judged }))(topicCandidates(store, goal.parentConceptId))
      : { fits: [], fitsJudged: null }),
    /** Additions proposed for a higher target, waiting for review (G2). */
    extension: store.pendingExtension(goal.id) ?? null,
    /** The roadmap can be rebuilt: it's approved and nothing has been studied yet. */
    canRebuild: concepts.length > 0 && !store.hasProgress(goal.id),
    /** Study times missed in the last two weeks (strict goals get a nudge, DESIGN §10). */
    missed: concepts.length > 0 ? missedStudyTimes(store, goal.id, new Date()) : { missed: 0, scheduled: 0, nudge: false },
    sources: store.sources(goal.id).map(({ id, kind, title, text }) => ({ id, kind, title, chars: text.length })),
  };
}

/** Handles `/api/profile` and `/api/goals*`. Returns false if the route isn't ours. */
export async function handleLearner(deps: LearnerDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";

  // Learners (D99): everyone who learns with this app, and which one it is showing.
  if (path === "/api/learners") {
    const store = requireStore(deps);
    const list = () => store.listLearners().map((l) => ({ id: l.id, name: l.name, grade: l.grade, current: l.current }));
    if (method === "GET") {
      sendJson(res, 200, { learners: list() });
      return true;
    }
    if (method === "POST") {
      // Another learner is added once someone is set up (the first one is the profile's own form).
      if (!store.currentLearner()) throw new HttpError(409, "profile_required", "Set up your profile first.");
      const body = ProfileSchema.parse(await readJsonBody(req));
      if (!body.name) throw new HttpError(400, "invalid", "Give the learner a name.");
      const learner = store.addLearner(body);
      scheduleStandingWrite(store, home);
      sendJson(res, 201, { learner: { id: learner.id, name: learner.name, grade: learner.grade, current: true }, learners: list() });
      return true;
    }
  }
  const show = /^\/api\/learners\/([A-Za-z0-9-]+)\/show$/.exec(path);
  if (show && method === "POST") {
    const store = requireStore(deps);
    await readJsonBody(req);
    try {
      store.switchLearner(show[1]!);
    } catch (err) {
      if (err instanceof StateError) throw new HttpError(404, "not_found", err.message);
      throw err;
    }
    sendJson(res, 200, { learners: store.listLearners().map((l) => ({ id: l.id, name: l.name, grade: l.grade, current: l.current })) });
    return true;
  }

  if (path === "/api/profile") {
    const store = requireStore(deps);
    if (method === "GET") {
      sendJson(res, 200, { profile: store.getProfile() });
      return true;
    }
    if (method === "PUT") {
      const body = ProfileSchema.parse(await readJsonBody(req));
      const profile = store.saveProfile(body);
      // Profile shows up in every goal's LEARNER.md.
      for (const g of store.listGoals()) await writeGoalWorkspace(store, home, g.id);
      sendJson(res, 200, { profile });
      return true;
    }
  }

  // Desktop reminders on/off (P3).
  if (path === "/api/settings/reminders") {
    const config = await loadConfig(home);
    if (method === "PUT") {
      const body = z.strictObject({ sessions: z.boolean().optional(), reviews: z.boolean().optional() }).parse(await readJsonBody(req));
      const reminders = { ...config.reminders, ...body };
      await saveConfig({ ...config, reminders }, home);
      sendJson(res, 200, { reminders });
      return true;
    }
    if (method === "GET") {
      sendJson(res, 200, { reminders: config.reminders });
      return true;
    }
  }

  if (path === "/api/goals") {
    const store = requireStore(deps);
    if (method === "GET") {
      // Sub-goals carry their parent's slug, so lists can nest them.
      const all = store.listGoals();
      const slugOf = new Map(all.map((g) => [g.id, g.slug]));
      sendJson(res, 200, { goals: all.map((g) => ({ ...g, parentSlug: g.parentGoalId ? (slugOf.get(g.parentGoalId) ?? null) : null })) });
      return true;
    }
    if (method === "POST") {
      const body = GoalSchema.parse(await readJsonBody(req));
      const profile = store.getProfile();
      if (!profile) throw new HttpError(409, "profile_required", "Set up your profile first.");
      const { sourceText, ...goalInput } = body;
      const goal = store.createGoal({ ...goalInput, language: body.language ?? profile.language });
      if (sourceText && sourceText.length >= 20) {
        // Courses and exams: the syllabus or spec. Other goals: the learner's own document to build from.
        const kind = goal.kind === "exam" ? "exam_spec" : goal.kind === "course" ? "syllabus" : "notes";
        store.setSource(goal.id, kind, kind === "exam_spec" ? "Exam specification" : kind === "syllabus" ? "Course syllabus" : "Your document", sourceText);
      }
      const workspace = await writeGoalWorkspace(store, home, goal.id);
      sendJson(res, 201, goalSummary(store, goal.id, workspace));
      return true;
    }
  }

  const reveal = /^\/api\/goals\/([A-Za-z0-9-]+)\/reveal$/.exec(path);
  if (reveal && method === "POST") {
    const store = requireStore(deps);
    try {
      // Only ever opens the goal's own workspace folder, never a caller-supplied path.
      const dir = await writeGoalWorkspace(store, home, store.getGoal(reveal[1]!).id);
      await (deps.reveal ?? revealInFileManager)(dir);
      sendJson(res, 200, { ok: true });
    } catch (err) {
      if (err instanceof StateError) stateToHttp(err);
      throw new HttpError(500, "reveal_failed", "Couldn't open the folder.");
    }
    return true;
  }

  // /api/concepts/:id/covered-by — a topic covered by a goal the learner already has (D96). GET: the goals
  // that could cover it, those whose name fits first. POST { goal }: cover it (a sub-goal made for the topic
  // that has no roadmap yet is removed, its folder to the trash). DELETE: it is a topic of this roadmap again.
  // No model is called.
  const cover = /^\/api\/concepts\/([A-Za-z0-9-]+)\/covered-by$/.exec(path);
  if (cover && (method === "GET" || method === "POST" || method === "DELETE")) {
    const store = requireStore(deps);
    try {
      if (method === "GET") {
        // With what asking the tutor to judge them would cost: one call, reading each goal's concepts.
        const config = await loadConfig(home);
        const model = chainFor(config, "tutor")[0] ?? null;
        const found = topicCandidates(store, cover[1]!);
        const estimate = model && found.candidates.length ? await quickEstimate(() => estimateCalls({ db: store.db, config, openrouter: deps.openrouterPrices }, [
              // The names first (little to read, a short answer), then the content of those that could match: none of it, or at most all.
              { purpose: "goals", calls: [1, 1], extraInput: 300 + found.candidates.slice(0, 12).length * 40 },
              { purpose: "goals", calls: [0, 1], extraInput: 300 + found.candidates.slice(0, 12).reduce((n, g) => n + 40 + Math.min(g.total, 40) * 12, 0) },
            ])) : null;
        sendJson(res, 200, { ...found, check: model ? { estimate, model } : null });
        return true;
      }
      const body = method === "POST" ? z.strictObject({ goal: z.string().min(1).max(200) }).parse(await readJsonBody(req)) : (await readJsonBody(req), null);
      let goalId: string;
      if (body) {
        // A roadmap being built for the sub-goal that goes has nowhere to land: stop the planner first.
        const sub = store.db.get<{ id: string }>("SELECT id FROM goals WHERE parent_concept_id = ?", cover[1]!);
        const builds = planBuildsFor(store);
        if (sub && builds.cancel(sub.id)) await builds.settled(sub.id);
        const done = store.coverWith(cover[1]!, body.goal);
        goalId = done.goalId;
        if (done.removed) {
          const dir = goalDir(home, done.removed.slug);
          if (await stat(dir).catch(() => null)) {
            const trash = join(home, "trash");
            await mkdir(trash, { recursive: true, mode: 0o700 });
            await rename(dir, join(trash, `${done.removed.slug}-${new Date().toISOString().replace(/[:.]/g, "-")}`));
          }
        }
      } else goalId = store.uncover(cover[1]!).goalId;
      // A lesson prepared for this goal may rest on where the topic stood.
      store.discardUnstartedSessions(goalId);
      const workspace = await writeGoalWorkspace(store, home, goalId);
      sendJson(res, 200, goalSummary(store, goalId, workspace));
    } catch (err) {
      stateToHttp(err);
    }
    return true;
  }

  // POST /api/concepts/:id/covered-by/check — ask the tutor which of the learner's goals fit the topic (D96). One tutor call, kept.
  const fitCheck = /^\/api\/concepts\/([A-Za-z0-9-]+)\/covered-by\/check$/.exec(path);
  if (fitCheck && method === "POST") {
    const store = requireStore(deps);
    await readJsonBody(req);
    const config = await loadConfig(home);
    if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
    try {
      const { goal } = store.conceptWithGoal(fitCheck[1]!);
      // (The gateway's model runtime: every handler is given it, this one's own needs aside.)
      const streamer = (deps as LearnerDeps & { streamer?: Streamer }).streamer;
      if (!streamer) throw new HttpError(503, "no_model", "The tutor isn't available.");
      await withUsage({ goalId: goal.id }, () => judgeTopicFit({ streamer, config }, store, fitCheck[1]!));
      sendJson(res, 200, topicCandidates(store, fitCheck[1]!));
    } catch (err) {
      stateToHttp(err);
    }
    return true;
  }

  // POST /api/concepts/:id/subgoal — break a concept down into its own roadmap (H2). No model call:
  // the sub-goal's roadmap is planned on its page, like any goal's.
  const sub = /^\/api\/concepts\/([A-Za-z0-9-]+)\/subgoal$/.exec(path);
  if (sub && method === "POST") {
    const store = requireStore(deps);
    const body = z.strictObject({ context: z.string().trim().max(1000).optional().nullable() }).parse(await readJsonBody(req));
    try {
      const goal = store.createSubgoal(sub[1]!, body.context ?? null);
      // A session prepared for the parent may be about this concept: it's studied in its own roadmap now.
      if (goal.parentGoalId) store.discardUnstartedSessions(goal.parentGoalId);
      const workspace = await writeGoalWorkspace(store, home, goal.id);
      if (goal.parentGoalId) await writeGoalWorkspace(store, home, goal.parentGoalId);
      sendJson(res, 201, goalSummary(store, goal.id, workspace));
    } catch (err) {
      stateToHttp(err);
    }
    return true;
  }

  // The same concept in two goals (D93). GET …/same-as: what it could be the same as, in the learner's
  // other goals. POST { conceptId }: it is that one, and is studied there from now on. DELETE: studied here again.
  const same = /^\/api\/concepts\/([A-Za-z0-9-]+)\/same-as$/.exec(path);
  if (same && (method === "GET" || method === "POST" || method === "DELETE")) {
    const store = requireStore(deps);
    try {
      const { goal } = store.conceptWithGoal(same[1]!);
      if (method === "GET") {
        sendJson(res, 200, { candidates: store.sameAsCandidates(goal.id) });
        return true;
      }
      const body = method === "POST" ? z.strictObject({ conceptId: z.string().min(1).max(80) }).parse(await readJsonBody(req)) : (await readJsonBody(req), null);
      const otherGoalId = body ? store.linkSameAs(same[1]!, body.conceptId).otherGoalId : (store.unlinkSameAs(same[1]!), null);
      // A lesson prepared about this concept (here), or resting on where the other one stood (there), is out of date.
      store.discardUnstartedSessions(goal.id);
      if (otherGoalId) {
        store.discardUnstartedSessions(otherGoalId);
        await writeGoalWorkspace(store, home, otherGoalId);
      }
      const workspace = await writeGoalWorkspace(store, home, goal.id);
      sendJson(res, 200, goalSummary(store, goal.id, workspace));
    } catch (err) {
      stateToHttp(err);
    }
    return true;
  }

  // POST /api/concepts/:id/size — { big }: whether a concept is a big topic (H3). Turning it off lets
  // it be studied in ordinary sessions; on, it waits for its own roadmap.
  const size = /^\/api\/concepts\/([A-Za-z0-9-]+)\/size$/.exec(path);
  if (size && method === "POST") {
    const store = requireStore(deps);
    const body = z.strictObject({ big: z.boolean() }).parse(await readJsonBody(req));
    try {
      const { goal } = store.conceptWithGoal(size[1]!);
      store.setBig(size[1]!, body.big);
      store.discardUnstartedSessions(goal.id);
      const workspace = await writeGoalWorkspace(store, home, goal.id);
      sendJson(res, 200, goalSummary(store, goal.id, workspace));
    } catch (err) {
      stateToHttp(err);
    }
    return true;
  }

  const match = /^\/api\/goals\/([A-Za-z0-9-]+)$/.exec(path);

  // PATCH /api/goals/:id — edit settings. The plan's time fit is recomputed on the next read; the goal, target and
  // starting point of an approved roadmap change only with `rebuild` and before any progress (409 otherwise).
  if (match && method === "PATCH") {
    const store = requireStore(deps);
    const { rebuild, ...patch } = GoalPatchSchema.parse(await readJsonBody(req));
    try {
      const current = store.getGoal(match[1]!);
      const goal = store.updateGoal(current.id, patch, { rebuild: rebuild === true });
      const workspace = await writeGoalWorkspace(store, home, goal.id);
      sendJson(res, 200, goalSummary(store, goal.id, workspace));
    } catch (err) {
      stateToHttp(err);
    }
    return true;
  }

  // DELETE /api/goals/:id — remove the goal; its files move to ~/.openmente/trash so nothing is lost.
  if (match && method === "DELETE") {
    const store = requireStore(deps);
    try {
      // Its sub-goals go with it (the database cascades); their folders move to the trash too.
      const doomed = store.getGoal(match[1]!);
      const below = store.descendants(doomed.id);
      // A roadmap being built for it (or below it) has nowhere to go: stop the planner.
      const builds = planBuildsFor(store);
      for (const g of [doomed, ...below]) if (builds.cancel(g.id)) await builds.settled(g.id);
      // The figures of its course document (D97) are files: they go with it.
      const figureFiles = [doomed, ...below].flatMap((g) => store.db.all<{ file: string }>("SELECT file FROM figures WHERE goal_id = ?", g.id).map((r) => r.file));
      const goal = store.deleteGoal(match[1]!);
      await removeFigureFiles(home, figureFiles);
      let trashedTo: string | null = null;
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      for (const g of [goal, ...below]) {
        const dir = goalDir(home, g.slug);
        if (!(await stat(dir).catch(() => null))) continue;
        const trash = join(home, "trash");
        await mkdir(trash, { recursive: true, mode: 0o700 });
        const to = join(trash, `${g.slug}-${stamp}`);
        await rename(dir, to);
        if (g.id === goal.id) trashedTo = to;
      }
      sendJson(res, 200, { ok: true, trashedTo: trashedTo ? displayPath(trashedTo) : null });
    } catch (err) {
      stateToHttp(err);
    }
    return true;
  }

  if (match && method === "GET") {
    const store = requireStore(deps);
    try {
      const goal = store.getGoal(match[1]!);
      const workspace = await writeGoalWorkspace(store, home, goal.id);
      sendJson(res, 200, goalSummary(store, goal.id, workspace));
    } catch (err) {
      stateToHttp(err);
    }
    return true;
  }

  return false;
}
