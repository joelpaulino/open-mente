import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { openmenteHome } from "../config.ts";
import { StateError, type Store } from "../state/store.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";

export interface LearnerDeps {
  store?: Store;
  home?: string;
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

const GoalSchema = z
  .strictObject({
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
    language: z.string().refine(isLanguageTag, "Unknown language code.").optional(),
  })
  .refine((g) => !(g.kind === "course" || g.kind === "exam") || !!g.deadline, {
    message: "Courses and exams need a date.",
    path: ["deadline"],
  });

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
    concepts,
    dueCards: store.dueCards(goal.id).length,
    totalCards: store.allCards(goal.id).length,
    workspace,
  };
}

/** Handles `/api/profile` and `/api/goals*`. Returns false if the route isn't ours. */
export async function handleLearner(deps: LearnerDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";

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

  if (path === "/api/goals") {
    const store = requireStore(deps);
    if (method === "GET") {
      sendJson(res, 200, { goals: store.listGoals() });
      return true;
    }
    if (method === "POST") {
      const body = GoalSchema.parse(await readJsonBody(req));
      const profile = store.getProfile();
      if (!profile) throw new HttpError(409, "profile_required", "Set up your profile first.");
      const goal = store.createGoal({ ...body, language: body.language ?? profile.language });
      const workspace = await writeGoalWorkspace(store, home, goal.id);
      sendJson(res, 201, goalSummary(store, goal.id, workspace));
      return true;
    }
  }

  const match = /^\/api\/goals\/([A-Za-z0-9-]+)$/.exec(path);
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
