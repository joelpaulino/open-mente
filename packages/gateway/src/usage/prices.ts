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

/** When each provider's built-in prices were last checked against its price page. */
export const BUILTIN_PRICES_CHECKED: Record<string, string> = { anthropic: "2026-11-03", openai: "2026-12-01", google: "2026-12-01" };
/** The oldest of those dates (what Settings → Usage shows). */
export const BUILTIN_PRICES_AS_OF = Object.values(BUILTIN_PRICES_CHECKED).sort()[0]!;

/** Prices are kept to 6 decimals ($ per million tokens), so 0.1 × $3 is $0.3, not $0.30000000000000004. */
const round = (n: number) => Math.round(n * 1e6) / 1e6;
/** Cache reads default to 10% of input; 5-minute cache writes to 125% (Anthropic's multipliers). */
const p = (input: number, output: number, cacheRead = round(input * 0.1), cacheWrite = round(input * 1.25)): Price => ({ input, output, cacheRead, cacheWrite });

/**
 * First-party list prices. Keys are model ids; a dated snapshot id ("claude-haiku-4-5-20251001")
 * matches its base id. Models not listed here have no price until the learner sets one.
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
  // developers.openai.com/api/docs/pricing, Standard tier, prompts ≤ 272K tokens. Cached input has its
  // own rate. GPT-6.x and GPT-5.6 charge for cache writes (1.25× input for the 30-minute write, the
  // default here; 12-hour writes cost 2×); older models have no write charge (writes billed as input).
  openai: {
    "gpt-6.2-astra": p(8, 40, 0.4),
    "gpt-6.2-sol": p(2, 10, 0.1),
    "gpt-6.1-sol": p(2, 10, 0.1),
    "gpt-6.1-terra": p(1, 5, 0.05),
    "gpt-6-astra": p(10, 50, 1),
    "gpt-6-sol": p(2, 10, 0.2),
    "gpt-6-luna": p(0.1, 0.5, 0.01),
    "gpt-5.6-sol": p(5, 30, 0.5),
    "gpt-5.6-terra": p(2, 12, 0.2),
    "gpt-5.6-luna": p(0.2, 1.2, 0.02),
    "gpt-5.5": p(5, 30, 0.5, 5),
    "gpt-5.5-pro": p(30, 180, 30, 30),
    "gpt-5.4": p(2.5, 15, 0.25, 2.5),
    "gpt-5.4-pro": p(30, 180, 30, 30),
    "gpt-5.4-mini": p(0.75, 4.5, 0.075, 0.75),
    "gpt-5.4-nano": p(0.2, 1.25, 0.02, 0.2),
    "gpt-5.2": p(1.75, 14, 0.175, 1.75),
    "gpt-5.2-pro": p(21, 168, 21, 21),
    "gpt-5.1": p(1.25, 10, 0.125, 1.25),
    "gpt-5": p(1.25, 10, 0.125, 1.25),
    "gpt-5-mini": p(0.25, 2, 0.025, 0.25),
    "gpt-5-nano": p(0.05, 0.4, 0.005, 0.05),
    "gpt-5-pro": p(15, 120, 15, 15),
    "gpt-4.1": p(2, 8, 0.5, 2),
    "gpt-4.1-mini": p(0.4, 1.6, 0.1, 0.4),
    "gpt-4o": p(2.5, 10, 1.25, 2.5),
    "gpt-4o-mini": p(0.15, 0.6, 0.075, 0.15),
    "o3-pro": p(20, 80, 20, 20),
    "o3": p(2, 8, 0.5, 2),
  },
  // aistudio.google.com/docs/pricing, paid tier, Standard, prompts ≤ 200K tokens. Not modelled: cache
  // storage (per token-hour) and the long-context tier, so those costs read low. Note: the 3.6 and
  // 3.8 Flash prices double on 2027-01-01 (to $1.50 / $0.15 / $7.50) — update this table then.
  google: {
    "gemini-4-carbon": p(4, 20, 0.2, 4),
    "gemini-4-argon": p(4, 20, 0.2, 4),
    "gemini-4-neon": p(3, 15, 0.15, 3),
    "gemini-4-hydrogen": p(1.5, 7.5, 0.075, 1.5),
    "gemini-3.8-flash": p(0.75, 3.75, 0.075, 0.75),
    "gemini-3.6-flash": p(0.75, 3.75, 0.075, 0.75),
    "gemini-3.5-flash-lite": p(0.3, 2.5, 0.03, 0.3),
    "gemini-3.1-pro-preview": p(2, 12, 0.2, 2),
    "gemini-3.1-flash-lite": p(0.25, 1.5, 0.025, 0.25),
    "gemini-3-flash-preview": p(0.5, 3, 0.05, 0.5),
  },
};

function builtin(provider: string, model: string): Price | null {
  const table = BUILTIN_PRICES[provider];
  if (!table) return null;
  if (table[model]) return table[model];
  // Longest matching base id wins: "claude-opus-5-5-…" must not match "claude-opus-5".
  const base = Object.keys(table)
    // Dated snapshots: Anthropic "-20251001", OpenAI "-2024-08-06".
    .filter((k) => model.startsWith(k + "-") && /^(\d{8}|\d{4}-\d{2}-\d{2})$/.test(model.slice(k.length + 1)))
    .sort((a, b) => b.length - a.length)[0];
  return base ? table[base]! : null;
}

/** OpenRouter publishes per-token prices for every model it routes; read them once a day. */
export class OpenRouterPrices {
  #prices = new Map<string, Price>();
  /** The models that take a picture as input (PH9), from the same list. */
  #images = new Set<string>();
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

  /** Whether a model (OpenRouter's id, e.g. "openai/gpt-5") takes pictures; null when the list can't be had. */
  async seesImages(model: string): Promise<boolean | null> {
    if (Date.now() - this.#fetchedAt > this.#ttlMs) await this.refresh().catch(() => {});
    return this.#fetchedAt ? this.#images.has(model) : null;
  }

  refresh(): Promise<void> {
    this.#inflight ??= this.#load().finally(() => (this.#inflight = null));
    return this.#inflight;
  }

  async #load(): Promise<void> {
    const res = await this.#fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`OpenRouter models: HTTP ${res.status}`);
    const body = (await res.json()) as { data?: { id: string; pricing?: Record<string, string | undefined>; architecture?: { input_modalities?: string[] } }[] };
    const perM = (v: string | undefined) => (v && Number.isFinite(Number(v)) && Number(v) >= 0 ? round(Number(v) * 1e6) : 0);
    const next = new Map<string, Price>();
    const images = new Set<string>();
    for (const m of body.data ?? []) {
      if (m.architecture?.input_modalities?.includes("image")) images.add(m.id);
      if (!m.pricing) continue;
      next.set(m.id, {
        input: perM(m.pricing.prompt),
        output: perM(m.pricing.completion),
        cacheRead: perM(m.pricing.input_cache_read),
        cacheWrite: perM(m.pricing.input_cache_write),
      });
    }
    this.#prices = next;
    this.#images = images;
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
  return fixed ? { ...fixed, source: "builtin", asOf: BUILTIN_PRICES_CHECKED[provider] ?? BUILTIN_PRICES_AS_OF } : null;
}

export function costOf(price: Price, t: { input: number; output: number; cacheRead: number; cacheWrite: number }): number {
  return (t.input * price.input + t.output * price.output + t.cacheRead * price.cacheRead + t.cacheWrite * price.cacheWrite) / 1e6;
}
