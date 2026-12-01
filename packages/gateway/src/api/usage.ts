import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { chainFor } from "../models/runtime.ts";
import { loadConfig, openmenteHome, ROLES, saveConfig } from "../config.ts";
import { parseModelRef } from "../models/refs.ts";
import type { Store } from "../state/store.ts";
import { usageTotals, type UsageLedger } from "../usage/ledger.ts";
import { BUILTIN_PRICES_AS_OF, resolvePrice, type OpenRouterPrices } from "../usage/prices.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";

export interface UsageDeps {
  store?: Store;
  home?: string;
  ledger?: UsageLedger;
  openrouterPrices?: OpenRouterPrices;
  now?: () => Date;
}

const RANGES = ["week", "month", "30d", "all"] as const;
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

/** UTC instant of local midnight on `y-m-d` in `timeZone`. */
export function zonedMidnight(y: number, m: number, d: number, timeZone: string): Date {
  const guess = Date.UTC(y, m - 1, d);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(new Date(guess))
    .reduce<Record<string, number>>((acc, p) => (p.type === "literal" ? acc : { ...acc, [p.type]: Number(p.value) }), {});
  const asLocal = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!);
  return new Date(guess - (asLocal - guess));
}

/** [from, to) for a named range in the learner's time zone. Weeks start on Monday. */
export function rangeBounds(range: (typeof RANGES)[number], now: Date, timeZone: string): { from: string; to: string } {
  const to = new Date(now.getTime() + 1).toISOString();
  const local = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(now);
  const get = (t: string) => local.find((p) => p.type === t)!.value;
  const [y, m, d] = [Number(get("year")), Number(get("month")), Number(get("day"))];
  if (range === "all") return { from: "0000", to };
  if (range === "month") return { from: zonedMidnight(y, m, 1, timeZone).toISOString(), to };
  const back = range === "30d" ? 29 : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday"));
  const start = new Date(Date.UTC(y, m - 1, d - back));
  return { from: zonedMidnight(start.getUTCFullYear(), start.getUTCMonth() + 1, start.getUTCDate(), timeZone).toISOString(), to };
}

/** Handles `/api/usage*` and `/api/goals/:id/usage`. */
export async function handleUsage(deps: UsageDeps, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname;
  const goalRoute = /^\/api\/goals\/([A-Za-z0-9-]+)\/usage$/.exec(path);
  if (!path.startsWith("/api/usage") && !goalRoute) return false;
  const { store, ledger } = deps;
  if (!store || !ledger) throw new HttpError(503, "state_unavailable", "Usage tracking isn't available.");
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";
  const route = `${method} ${goalRoute ? "/api/goals/:id/usage" : path}`;

  switch (route) {
    case "GET /api/goals/:id/usage": {
      let goalId: string;
      try {
        goalId = store.getGoal(goalRoute![1]!).id; // the UI addresses goals by slug; calls are recorded by id
      } catch {
        throw new HttpError(404, "not_found", "Goal not found.");
      }
      sendJson(res, 200, { totals: usageTotals(store.db, { goalId }) });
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
