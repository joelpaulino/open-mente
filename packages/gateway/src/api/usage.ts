import { planningChars } from "../space/space.ts";
import { lessonDocumentTokens } from "../goal/document.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { chainFor } from "../models/runtime.ts";
import { ConfigSchema, loadConfig, openmenteHome, ROLES, saveConfig, type Config } from "../config.ts";
import { parseModelRef } from "../models/refs.ts";
import type { Goal, Store } from "../state/store.ts";
import { budgetStatus } from "../usage/budget.ts";
import { estimatePlan, estimateSession, sessionsFor, type Estimate } from "../usage/estimate.ts";
import { usageTotals, type UsageLedger } from "../usage/ledger.ts";
import { BUILTIN_PRICES_AS_OF, resolvePrice, type OpenRouterPrices } from "../usage/prices.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { estimateActions, quickEstimate } from "../usage/features.ts";
import { secondOpinionConfig } from "./practice.ts";
import { RANGES, rangeBounds } from "../usage/ranges.ts";

export { rangeBounds } from "../usage/ranges.ts";

export interface UsageDeps {
  store?: Store;
  home?: string;
  ledger?: UsageLedger;
  openrouterPrices?: OpenRouterPrices;
  now?: () => Date;
}

const PriceBody = z.strictObject({
  ref: z.string().refine((r) => parseModelRef(r) !== null, 'expected "provider/model"'),
  /** null removes the override and goes back to the built-in / live price. */
  price: z
    .strictObject({
      input: z.number().min(0).max(10_000),
      output: z.number().min(0).max(10_000),
      cacheRead: z.number().min(0).max(10_000).optional(),
      cacheWrite: z.number().min(0).max(10_000).optional(),
    })
    .nullable(),
});

const SettingsBody = z.strictObject({
  /** null removes the budget. */
  monthlyBudgetUsd: z.number().min(0).max(100_000).nullable().optional(),
  prepareAhead: z.boolean().optional(),
});

const ModelRef = z.string().refine((r) => parseModelRef(r) !== null, 'expected "provider/model"');
/** Preview estimates for model choices not saved yet (Settings → Models). */
const EstimateBody = z.strictObject({
  roles: z.partialRecord(z.enum(ROLES), ModelRef.nullable()).optional(),
});

/** Average study-time length from the learner's profile; an hour when there are none. */
function sessionMinutes(store: Store): number {
  const slots = store.getProfile()?.slots ?? [];
  return slots.length ? slots.reduce((s, x) => s + x.minutes, 0) / slots.length : 60;
}

/**
 * Hours left in a goal's current roadmap (draft or approved): its total hours (study, practice and
 * reviews) scaled by the share of concept hours not yet mastered.
 */
function remainingHours(store: Store, goal: Goal): { hours: number; planStatus: "draft" | "approved" } | null {
  const plan = store.currentPlan(goal.id);
  if (!plan || plan.status === "discarded") return null;
  const total = plan.plan.timeFit.totalHours;
  if (plan.status === "draft") return { hours: total, planStatus: "draft" };
  // A topic with its own roadmap counts with that roadmap's hours and progress, at any depth (H4).
  const study = (goalId: string, depth = 0): { all: number; left: number } => {
    let all = 0;
    let left = 0;
    // (Not concepts studied in another goal, D93: their lessons, and their cost, are that goal's.)
    // (Nor topics covered by a goal of its own, D96: the same.)
    for (const c of store.concepts(goalId).filter((x) => !x.optional && !x.sameAs && !x.subgoal?.shared)) {
      if (c.subgoal?.planned && depth < 6) {
        const sub = study(store.getGoal(c.subgoal.slug).id, depth + 1);
        all += sub.all;
        left += sub.left;
        continue;
      }
      const h = c.estHours ?? 1;
      all += h;
      if (c.status !== "mastered") left += h;
    }
    return { all, left };
  };
  const { all, left } = study(goal.id);
  return { hours: all > 0 ? (total * left) / all : 0, planStatus: "approved" };
}

/** Handles `/api/usage*`, `/api/goals/:id/usage` and `/api/goals/:id/estimate`. */
export async function handleUsage(deps: UsageDeps, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname;
  const goalRoute = /^\/api\/goals\/([A-Za-z0-9-]+)\/(usage|estimate)$/.exec(path);
  if (!path.startsWith("/api/usage") && !goalRoute) return false;
  const { store, ledger } = deps;
  if (!store || !ledger) throw new HttpError(503, "state_unavailable", "Usage tracking isn't available.");
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";
  const route = `${method} ${goalRoute ? `/api/goals/:id/${goalRoute[2]}` : path}`;
  const goal = (): Goal => {
    try {
      return store.getGoal(goalRoute![1]!); // the UI addresses goals by slug; calls are recorded by id
    } catch {
      throw new HttpError(404, "not_found", "Goal not found.");
    }
  };
  const ctx = (config: Config) => ({ db: store.db, config, openrouter: deps.openrouterPrices });

  switch (route) {
    case "GET /api/goals/:id/usage": {
      sendJson(res, 200, { totals: usageTotals(store.db, { goalId: goal().id }) });
      return true;
    }

    // What each kind of action costs with the configured models: tutor replies, grading, second
    // opinions, teach-back, finishing a session… shown next to every button that calls a model.
    case "GET /api/usage/actions": {
      const config = await loadConfig(home);
      if (!config.models.primary) {
        sendJson(res, 200, { actions: null });
        return true;
      }
      const c = ctx(config);
      const second = secondOpinionConfig(config, chainFor(config, "grader")[0] ?? null).config;
      const actions = await quickEstimate(async () => {
        const [act, session, plan] = await Promise.all([estimateActions(c, second), estimateSession(c), estimatePlan(c)]);
        return { ...act, session, plan };
      });
      sendJson(res, 200, { actions });
      return true;
    }

    // What the next actions on a goal will likely cost, and what finishing its roadmap will (DESIGN §13.3).
    case "GET /api/goals/:id/estimate": {
      const g = goal();
      const config = await loadConfig(home);
      const left = remainingHours(store, g);
      const sessions = left ? sessionsFor(left.hours, sessionMinutes(store)) : null;
      // A goal with a course document (D97): each lesson also reads the pages about its concept, counted by their length.
      const docTokens = lessonDocumentTokens(store, g.id);
      const roadmap: (Estimate & { sessions: [number, number]; hours: number; planStatus: string }) | null =
        left && sessions ? { ...(await estimateSession(ctx(config), sessions, docTokens)), sessions, hours: left.hours, planStatus: left.planStatus } : null;
      sendJson(res, 200, {
        // Planning a research space (again, or deeper) reads its material: the estimate counts it.
        plan: await estimatePlan(ctx(config), g.space ? planningChars(store, g) : 0),
        session: await estimateSession(ctx(config), [1, 1], docTokens),
        roadmap,
        spent: usageTotals(store.db, { goalId: g.id }),
      });
      return true;
    }

    case "POST /api/usage/estimate": {
      const body = EstimateBody.parse(await readJsonBody(req));
      const saved = await loadConfig(home);
      const roles = { ...saved.models.roles };
      for (const [role, ref] of Object.entries(body.roles ?? {})) {
        if (ref) roles[role as keyof typeof roles] = ref;
        else delete roles[role as keyof typeof roles];
      }
      const config = ConfigSchema.parse({ ...saved, models: { ...saved.models, roles } });
      sendJson(res, 200, { plan: await estimatePlan(ctx(config)), session: await estimateSession(ctx(config)) });
      return true;
    }

    case "GET /api/usage/budget": {
      const config = await loadConfig(home);
      sendJson(res, 200, budgetStatus(store.db, config, store.getProfile()?.timezone ?? "UTC", deps.now?.() ?? new Date()));
      return true;
    }

    case "PUT /api/usage/settings": {
      const body = SettingsBody.parse(await readJsonBody(req));
      const config = await loadConfig(home);
      const usage = { ...config.usage };
      if (body.monthlyBudgetUsd === null) delete usage.monthlyBudgetUsd;
      else if (body.monthlyBudgetUsd !== undefined) usage.monthlyBudgetUsd = body.monthlyBudgetUsd;
      if (body.prepareAhead !== undefined) usage.prepareAhead = body.prepareAhead;
      await saveConfig({ ...config, usage }, home);
      sendJson(res, 200, budgetStatus(store.db, { ...config, usage }, store.getProfile()?.timezone ?? "UTC", deps.now?.() ?? new Date()));
      return true;
    }

    case "GET /api/usage": {
      const range = z.enum(RANGES).catch("month").parse(url.searchParams.get("range") ?? "month");
      const tz = store.getProfile()?.timezone ?? "UTC";
      const { from, to } = rangeBounds(range, deps.now?.() ?? new Date(), tz);
      sendJson(res, 200, { range, timeZone: tz, ...ledger.summary(from, to, tz), recent: ledger.calls({ from, to }, 25) });
      return true;
    }

    case "GET /api/usage/prices": {
      const config = await loadConfig(home);
      const configured = [config.models.primary, ...config.models.fallbacks, ...ROLES.map((r) => config.models.roles[r])].filter((r): r is string => !!r);
      const refs = [...new Set([...chainFor(config), ...configured, ...ledger.usedModels(), ...Object.keys(config.usage.prices)])];
      const models = await Promise.all(
        refs.map(async (ref) => {
          const parsed = parseModelRef(ref)!;
          const price = await resolvePrice(parsed.provider, parsed.model, config, deps.openrouterPrices).catch(() => null);
          return { ref, inUse: configured.includes(ref), price };
        }),
      );
      sendJson(res, 200, { builtinAsOf: BUILTIN_PRICES_AS_OF, currency: "USD", unit: "per million tokens", models });
      return true;
    }

    case "PUT /api/usage/prices": {
      const body = PriceBody.parse(await readJsonBody(req));
      const config = await loadConfig(home);
      const prices = { ...config.usage.prices };
      if (body.price) prices[body.ref] = body.price;
      else delete prices[body.ref];
      await saveConfig({ ...config, usage: { ...config.usage, prices } }, home);
      sendJson(res, 200, { ok: true });
      return true;
    }
  }
  throw new HttpError(404, "not_found", "Not found.");
}
