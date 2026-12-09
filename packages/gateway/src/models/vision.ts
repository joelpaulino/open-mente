import type { Config } from "../config.ts";
import type { OpenRouterPrices } from "../usage/prices.ts";
import { resolveProvider } from "./providers.ts";
import { parseModelRef } from "./refs.ts";
import { chainFor } from "./runtime.ts";

/**
 * Whether a model can be given a picture (PH9): a photo of handwritten work is read or graded only by one that can.
 * Asked of what each provider says about its models, and kept for a while; a model nothing is known about can't.
 *  - Anthropic's Claude and Google's Gemini models all take pictures.
 *  - OpenRouter's, and OpenAI's by their OpenRouter names, from OpenRouter's list of models (its input modalities).
 *  - Ollama's, from the model's own details (`/api/show`: a "vision" capability).
 *  - LM Studio's, from its model list (a "vlm").
 */
export interface VisionDeps {
  openrouter?: OpenRouterPrices | undefined;
  fetch?: typeof fetch;
}

const known = new Map<string, { sees: boolean; at: number }>();
const KEEP_MS = 10 * 60_000;
/** A model that couldn't be asked about (its server wasn't running) is asked again sooner. */
const RETRY_MS = 60_000;

export async function seesImages(ref: string, config: Config, deps: VisionDeps = {}): Promise<boolean> {
  const was = known.get(ref);
  if (was && Date.now() - was.at < (was.sees ? KEEP_MS : RETRY_MS)) return was.sees;
  const sees = await ask(ref, config, deps).catch(() => false);
  known.set(ref, { sees, at: Date.now() });
  return sees;
}

async function ask(ref: string, config: Config, deps: VisionDeps): Promise<boolean> {
  const parsed = parseModelRef(ref);
  if (!parsed) return false;
  const { provider, model } = parsed;
  if (provider === "anthropic") return /claude/i.test(model);
  if (provider === "google") return /gemini/i.test(model);
  if (provider === "openrouter") return (await deps.openrouter?.seesImages(model)) ?? false;
  if (provider === "openai") return (await deps.openrouter?.seesImages(`openai/${model}`)) ?? false;
  const info = resolveProvider(provider, config.models.providers);
  if (!info || info.kind !== "local") return false;
  const doFetch = deps.fetch ?? fetch;
  // The provider's own API sits beside its OpenAI-compatible one (".../v1"), also behind a path prefix.
  const origin = info.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  if (info.listing === "ollama") {
    const res = await doFetch(`${origin}/api/show`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }), signal: AbortSignal.timeout(4000) });
    if (!res.ok) return false;
    const body = (await res.json()) as { capabilities?: string[]; projector_info?: unknown };
    return !!body.capabilities?.includes("vision") || (!body.capabilities && !!body.projector_info);
  }
  if (provider === "lmstudio") {
    const res = await doFetch(`${origin}/api/v0/models/${encodeURIComponent(model)}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return false;
    return ((await res.json()) as { type?: string }).type === "vlm";
  }
  return false;
}

/** A role's models that can be given a picture, in the order they are tried; empty when none can. */
export async function visionChain(config: Config, role: Parameters<typeof chainFor>[1], deps: VisionDeps = {}): Promise<string[]> {
  const chain = chainFor(config, role);
  const sees = await Promise.all(chain.map((ref) => seesImages(ref, config, deps)));
  return chain.filter((_, i) => sees[i]);
}

/** For tests: what was learned about models is forgotten. */
export function forgetVision(): void {
  known.clear();
}
