import type { Config } from "../config.ts";
import { resolveProvider } from "../models/providers.ts";

/** USD per million tokens. */
export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export type PriceSource = "builtin" | "openrouter" | "custom" | "local";

export interface ResolvedPrice extends Price {
  source: PriceSource;
  /** When the built-in table was last checked, or when OpenRouter was read. */
  asOf: string | null;
}

/** When `BUILTIN_PRICES` was last checked against the providers' price pages. */
export const BUILTIN_PRICES_AS_OF = "2026-11-03";

/** Prices are kept to 6 decimals ($ per million tokens), so 0.1 × $3 is $0.3, not $0.30000000000000004. */
const round = (n: number) => Math.round(n * 1e6) / 1e6;
/** Cache reads default to 10% of input; 5-minute cache writes to 125% (Anthropic's multipliers). */
const p = (input: number, output: number, cacheRead = round(input * 0.1), cacheWrite = round(input * 1.25)): Price => ({ input, output, cacheRead, cacheWrite });

/**
 * First-party list prices. Keys are model ids; a dated snapshot id ("claude-haiku-4-5-20251001")
 * matches its base id. Models not listed here have no price until the learner sets one.
 * TODO(C1): OpenAI and Google, once those providers are tested live.
 */
export const BUILTIN_PRICES: Record<string, Record<string, Price>> = {
  anthropic: {
    "claude-fable-5-2": p(8, 40, 0.2),
    "claude-fable-5-1": p(10, 50),
    "claude-fable-5": p(10, 50),
    "claude-opus-5-5": p(4, 20, 0.2),
    "claude-opus-5": p(5, 25),
    "claude-opus-4-8": p(5, 25),
    "claude-opus-4-7": p(5, 25),
    "claude-opus-4-6": p(5, 25),
    "claude-sonnet-5-5": p(2, 10, 0.1),
    "claude-sonnet-5": p(2, 10),
    "claude-sonnet-4-6": p(3, 15),
    "claude-haiku-5-5": p(0.1, 0.5),
    "claude-haiku-4-5": p(1, 5),
  },
};

function builtin(provider: string, model: string): Price | null {
  const table = BUILTIN_PRICES[provider];
  if (!table) return null;
  if (table[model]) return table[model];
  // Longest matching base id wins: "claude-opus-5-5-…" must not match "claude-opus-5".
  const base = Object.keys(table)
    .filter((k) => model.startsWith(k + "-") && /^\d{8}$/.test(model.slice(k.length + 1)))
    .sort((a, b) => b.length - a.length)[0];
  return base ? table[base]! : null;
}

/** OpenRouter publishes per-token prices for every model it routes; read them once a day. */
export class OpenRouterPrices {
  #prices = new Map<string, Price>();
  #fetchedAt = 0;
  #inflight: Promise<void> | null = null;
  readonly #fetch: typeof fetch;
  readonly #ttlMs: number;

  constructor(fetchImpl: typeof fetch = fetch, ttlMs = 24 * 3600_000) {
    this.#fetch = fetchImpl;
    this.#ttlMs = ttlMs;
  }

  get fetchedAt(): string | null {
    return this.#fetchedAt ? new Date(this.#fetchedAt).toISOString() : null;
  }

  async get(model: string): Promise<Price | null> {
    if (Date.now() - this.#fetchedAt > this.#ttlMs) await this.refresh().catch(() => {});
    return this.#prices.get(model) ?? null;
  }

  refresh(): Promise<void> {
    this.#inflight ??= this.#load().finally(() => (this.#inflight = null));
    return this.#inflight;
  }

  async #load(): Promise<void> {
    const res = await this.#fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`OpenRouter models: HTTP ${res.status}`);
    const body = (await res.json()) as { data?: { id: string; pricing?: Record<string, string | undefined> }[] };
    const perM = (v: string | undefined) => (v && Number.isFinite(Number(v)) && Number(v) >= 0 ? round(Number(v) * 1e6) : 0);
    const next = new Map<string, Price>();
    for (const m of body.data ?? []) {
      if (!m.pricing) continue;
      next.set(m.id, {
        input: perM(m.pricing.prompt),
        output: perM(m.pricing.completion),
        cacheRead: perM(m.pricing.input_cache_read),
        cacheWrite: perM(m.pricing.input_cache_write),
      });
    }
    this.#prices = next;
    this.#fetchedAt = Date.now();
  }
}

/** The price to charge a call at: learner's override → local ($0) → OpenRouter live → built-in. */
export async function resolvePrice(
  provider: string,
  model: string,
  config: Config,
  openrouter?: OpenRouterPrices,
): Promise<ResolvedPrice | null> {
  const custom = config.usage.prices[`${provider}/${model}`];
  if (custom) return { ...p(custom.input, custom.output, custom.cacheRead, custom.cacheWrite), source: "custom", asOf: null };
  if (resolveProvider(provider, config.models.providers)?.kind === "local") {
    return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, source: "local", asOf: null };
  }
  if (provider === "openrouter" && openrouter) {
    const live = await openrouter.get(model);
    if (live) return { ...live, source: "openrouter", asOf: openrouter.fetchedAt };
  }
  const fixed = builtin(provider, model);
  return fixed ? { ...fixed, source: "builtin", asOf: BUILTIN_PRICES_AS_OF } : null;
}

export function costOf(price: Price, t: { input: number; output: number; cacheRead: number; cacheWrite: number }): number {
  return (t.input * price.input + t.output * price.output + t.cacheRead * price.cacheRead + t.cacheWrite * price.cacheWrite) / 1e6;
}
