import type { Config } from "../config.ts";
import type { Db } from "../state/db.ts";
import { costOf, resolvePrice, type OpenRouterPrices } from "./prices.ts";
import type { ModelCallRecord } from "./scope.ts";

export interface UsageTotals {
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** All tokens: input + output + cache. */
  tokens: number;
  /** Sum over priced calls. */
  costUsd: number;
  /** Hosted calls with no known price: their cost isn't in `costUsd`. */
  unpricedCalls: number;
}

export interface UsageGroup extends UsageTotals {
  key: string;
  label: string;
}

export interface UsageSummary {
  from: string;
  to: string;
  totals: UsageTotals;
  byDay: UsageGroup[];
  byRole: UsageGroup[];
  byPurpose: UsageGroup[];
  /** By feature (U2); the group with an empty key is core learning. */
  byFeature: UsageGroup[];
  byModel: UsageGroup[];
  byGoal: UsageGroup[];
  /** Per learner (D99): the budget is shared, the spending is each learner's. */
  byLearner: UsageGroup[];
}

export interface CallView {
  ts: string;
  purpose: string | null;
  feature: string | null;
  role: string | null;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  durationMs: number;
  status: string;
  fallback: boolean;
  background: boolean;
  goalId: string | null;
  sessionId: string | null;
  costUsd: number | null;
  priceSource: string | null;
}

const SUMS = `
  COUNT(*) AS calls,
  COALESCE(SUM(input), 0) AS input,
  COALESCE(SUM(output), 0) AS output,
  COALESCE(SUM(cache_read), 0) AS cacheRead,
  COALESCE(SUM(cache_write), 0) AS cacheWrite,
  COALESCE(SUM(cost_usd), 0) AS costUsd,
  COALESCE(SUM(cost_usd IS NULL AND (input + output + cache_read + cache_write) > 0), 0) AS unpricedCalls`;

type SumRow = Omit<UsageTotals, "tokens">;
const withTokens = <T extends SumRow>(r: T): T & { tokens: number } => ({ ...r, tokens: r.input + r.output + r.cacheRead + r.cacheWrite });

/**
 * The model call ledger (DESIGN §13.1). Every call is priced when it's recorded, with the price
 * in force then, so history stays right when prices change later.
 */
export class UsageLedger {
  readonly #db: Db;
  readonly #config: () => Promise<Config>;
  readonly #openrouter: OpenRouterPrices | undefined;
  readonly #now: () => Date;
  #pending = new Set<Promise<void>>();

  constructor(db: Db, opts: { config: () => Promise<Config>; openrouter?: OpenRouterPrices; now?: () => Date }) {
    this.#db = db;
    this.#config = opts.config;
    this.#openrouter = opts.openrouter;
    this.#now = opts.now ?? (() => new Date());
  }

  /** Synchronous entry point for `setUsageRecorder`: pricing may need a network read. */
  recorder = (r: ModelCallRecord): void => {
    const ts = this.#now().toISOString();
    const p = this.record(r, ts)
      .catch((err: Error) => console.error(`[usage] couldn't record a model call: ${err.message}`))
      .finally(() => this.#pending.delete(p));
    this.#pending.add(p);
  };

  /** Wait for records still being priced (tests, shutdown). */
  async flush(): Promise<void> {
    await Promise.all([...this.#pending]);
  }

  async record(r: ModelCallRecord, ts = this.#now().toISOString()): Promise<void> {
    const price = await resolvePrice(r.provider, r.model, await this.#config(), this.#openrouter).catch(() => null);
    this.#db.run(
      `INSERT INTO model_calls (ts, purpose, feature, role, provider, model, input, output, cache_read, cache_write, duration_ms,
         status, fallback, background, goal_id, session_id, cost_usd, price_source, learner_id)
       -- Whose call it was (D99): the goal's learner, or with no goal the learner being shown. Kept on the row: goals get deleted.
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT learner_id FROM goals WHERE id = ?), (SELECT id FROM learners WHERE current = 1)))`,
      ts,
      r.purpose ?? null,
      r.feature ?? null,
      r.role ?? null,
      r.provider,
      r.model,
      r.input,
      r.output,
      r.cacheRead,
      r.cacheWrite,
      Math.round(r.durationMs),
      r.status,
      r.fallback ? 1 : 0,
      r.background ? 1 : 0,
      r.goalId ?? null,
      r.sessionId ?? null,
      price ? costOf(price, r) : null,
      price?.source ?? null,
      r.goalId ?? null,
    );
  }

  totals(where: UsageFilter = {}): UsageTotals {
    return usageTotals(this.#db, where);
  }

  summary(from: string, to: string, timeZone = "UTC"): UsageSummary {
    const { sql, params } = filter({ from, to });
    const group = (expr: string, label = expr) =>
      this.#db
        .all<SumRow & { key: string | null; label: string | null }>(
          `SELECT ${expr} AS key, ${label} AS label, ${SUMS} FROM model_calls ${sql} GROUP BY ${expr} ORDER BY costUsd DESC, (input + output) DESC`,
          ...params,
        )
        .map((r) => withTokens({ ...r, key: r.key ?? "", label: r.label ?? "" }));

    // Days are bucketed in the learner's time zone, in code: SQLite doesn't know time zones.
    const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    const byDay = new Map<string, UsageGroup>();
    for (const c of this.calls({ from, to }, 100_000)) {
      const key = day.format(new Date(c.ts));
      const g = byDay.get(key) ?? { key, label: key, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, costUsd: 0, unpricedCalls: 0 };
      g.calls++;
      g.input += c.input;
      g.output += c.output;
      g.cacheRead += c.cacheRead;
      g.cacheWrite += c.cacheWrite;
      g.tokens += c.input + c.output + c.cacheRead + c.cacheWrite;
      g.costUsd += c.costUsd ?? 0;
      if (c.costUsd === null && c.input + c.output > 0) g.unpricedCalls++;
      byDay.set(key, g);
    }

    return {
      from,
      to,
      totals: this.totals({ from, to }),
      byDay: [...byDay.values()].sort((a, b) => a.key.localeCompare(b.key)),
      byRole: group("role"),
      byPurpose: group("purpose"),
      byFeature: group("feature"),
      byModel: group("provider || '/' || model"),
      byGoal: group("goal_id", "(SELECT statement FROM goals WHERE goals.id = model_calls.goal_id)"),
      byLearner: group("learner_id", "(SELECT COALESCE(NULLIF(TRIM(name), ''), 'You') FROM learners WHERE learners.id = model_calls.learner_id)"),
    };
  }

  calls(where: UsageFilter = {}, limit = 50): CallView[] {
    const { sql, params } = filter(where);
    return this.#db
      .all<Record<string, unknown>>(`SELECT * FROM model_calls ${sql} ORDER BY ts DESC, id DESC LIMIT ?`, ...params, limit)
      .map((r) => ({
        ts: r.ts as string,
        purpose: (r.purpose as string | null) ?? null,
        feature: (r.feature as string | null) ?? null,
        role: (r.role as string | null) ?? null,
        model: `${r.provider as string}/${r.model as string}`,
        input: r.input as number,
        output: r.output as number,
        cacheRead: r.cache_read as number,
        cacheWrite: r.cache_write as number,
        durationMs: r.duration_ms as number,
        status: r.status as string,
        fallback: r.fallback === 1,
        background: r.background === 1,
        goalId: (r.goal_id as string | null) ?? null,
        sessionId: (r.session_id as string | null) ?? null,
        costUsd: (r.cost_usd as number | null) ?? null,
        priceSource: (r.price_source as string | null) ?? null,
      }));
  }

  /** Models that have been called, for the price list in Settings → Usage. */
  usedModels(): string[] {
    return this.#db.all<{ ref: string }>(`SELECT DISTINCT provider || '/' || model AS ref FROM model_calls ORDER BY ref`).map((r) => r.ref);
  }
}

export interface UsageFilter {
  goalId?: string;
  sessionId?: string;
  /** Only calls made for these features (U2). */
  features?: readonly string[];
  from?: string;
  to?: string;
}

/** Totals for a goal, a session or a time range. Read-only, so callers don't need the ledger. */
export function usageTotals(db: Db, where: UsageFilter = {}): UsageTotals {
  const { sql, params } = filter(where);
  return withTokens(db.get<SumRow>(`SELECT ${SUMS} FROM model_calls ${sql}`, ...params)!);
}

function filter(where: UsageFilter): { sql: string; params: string[] } {
  const clauses: string[] = [];
  const params: string[] = [];
  if (where.goalId) (clauses.push("goal_id = ?"), params.push(where.goalId));
  if (where.sessionId) (clauses.push("session_id = ?"), params.push(where.sessionId));
  if (where.features?.length) (clauses.push(`feature IN (${where.features.map(() => "?").join(", ")})`), params.push(...where.features));
  if (where.from) (clauses.push("ts >= ?"), params.push(where.from));
  if (where.to) (clauses.push("ts < ?"), params.push(where.to));
  return { sql: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
}
