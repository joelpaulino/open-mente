import { createApiRegistry, createLlmRuntime, type Context, type Model, type SimpleStreamOptions } from "@openclaw/ai";
import { registerBuiltInApiProviders } from "@openclaw/ai/providers";
import type { Config } from "../config.ts";
import { resolveApiKey } from "./credentials.ts";
import { resolveProvider, type ProviderInfo } from "./providers.ts";
import { parseModelRef } from "./refs.ts";

/** The minimal slice of the `@openclaw/ai` runtime we use; injectable for tests. */
export interface Streamer {
  streamSimple(model: Model, context: Context, options?: SimpleStreamOptions): AsyncIterable<StreamEvent>;
}

/** The subset of `AssistantMessageEvent` we read. */
export type StreamEvent =
  | { type: "text_delta"; delta: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "done"; reason: string; message?: { usage?: { input: number; output: number } } }
  | { type: "error"; reason: string; error: { errorMessage?: string } }
  | { type: string };

export function createStreamer(): Streamer {
  const registry = createApiRegistry();
  registerBuiltInApiProviders(registry);
  const runtime = createLlmRuntime(registry);
  return {
    streamSimple: (model, context, options) =>
      runtime.streamSimple(model, context, options) as unknown as AsyncIterable<StreamEvent>,
  };
}

export interface ModelTarget {
  provider: ProviderInfo;
  modelId: string;
  apiKey: string;
}

/**
 * Build the `@openclaw/ai` Model descriptor. We don't keep a model catalog (token limits,
 * pricing, reasoning flags) yet, so these are conservative defaults.
 */
export function buildModel(target: ModelTarget): Model {
  return {
    id: target.modelId,
    name: target.modelId,
    api: target.provider.api,
    provider: target.provider.id,
    baseUrl: target.provider.baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    maxTokens: 8192,
  } as Model;
}

/** The caller cancelled (e.g. the learner stopped preparing a session). Never retried or failed over. */
export class CancelledError extends Error {
  constructor(message = "Cancelled.") {
    super(message);
    this.name = "CancelledError";
  }
}

export class ModelCallError extends Error {
  readonly ref: string;
  constructor(ref: string, message: string) {
    super(message);
    this.ref = ref;
  }
}

export interface StreamResult {
  ref: string;
  text: string;
  /** "stop" | "length" | "toolUse" — "length" means max tokens ran out. */
  stopReason?: string | undefined;
  usage?: { input: number; output: number } | undefined;
}

/** Stream one model call. `onDelta` sees text as it arrives. */
export async function streamText(
  streamer: Streamer,
  target: ModelTarget,
  context: Context,
  onDelta: (text: string) => void,
  options: { maxTokens?: number; signal?: AbortSignal; onThinking?: () => void } = {},
): Promise<StreamResult> {
  const ref = `${target.provider.id}/${target.modelId}`;
  let text = "";
  let usage: StreamResult["usage"];
  let stopReason: string | undefined;
  let thinkingSeen = false;
  try {
    for await (const event of streamer.streamSimple(buildModel(target), context, {
      apiKey: target.apiKey,
      ...(options.maxTokens ? { maxTokens: options.maxTokens } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    })) {
      if (event.type.startsWith("thinking") && !thinkingSeen) {
        // Current Claude models always think before answering; let the UI say so.
        thinkingSeen = true;
        options.onThinking?.();
      }
      if (event.type === "text_delta" && "delta" in event) {
        text += event.delta;
        onDelta(event.delta);
      } else if (event.type === "error" && "error" in event) {
        throw new ModelCallError(ref, event.error.errorMessage || "The model returned an error.");
      } else if (event.type === "done" && "reason" in event) {
        stopReason = event.reason;
        if ("message" in event && event.message?.usage) {
          usage = { input: event.message.usage.input, output: event.message.usage.output };
        }
      }
    }
  } catch (err) {
    if (err instanceof ModelCallError) throw err;
    throw new ModelCallError(ref, err instanceof Error ? err.message : String(err));
  }
  return { ref, text, stopReason, usage };
}

/** Resolve `provider/model` against config + credentials. */
export async function resolveTarget(ref: string, config: Config): Promise<ModelTarget> {
  const parsed = parseModelRef(ref);
  if (!parsed) throw new ModelCallError(ref, `"${ref}" is not a provider/model reference.`);
  const provider = resolveProvider(parsed.provider, config.models.providers);
  if (!provider) throw new ModelCallError(ref, `Unknown provider "${parsed.provider}".`);
  const apiKey = await resolveApiKey(provider, config);
  if (!apiKey) throw new ModelCallError(ref, `No API key for ${provider.label}.`);
  return { provider, modelId: parsed.model, apiKey };
}

/**
 * Failover (OpenClaw semantics): try the chain in order, but only fall back when a model
 * failed before producing any text. Once text has streamed, a failure is surfaced, not
 * silently retried on another model.
 */
export async function streamWithFallback(
  streamer: Streamer,
  chain: readonly string[],
  config: Config,
  context: Context,
  onDelta: (text: string) => void,
  resolve: (ref: string, config: Config) => Promise<ModelTarget> = resolveTarget,
  options: { maxTokens?: number; signal?: AbortSignal; onThinking?: () => void } = {},
): Promise<StreamResult & { failures: ModelCallError[] }> {
  if (chain.length === 0) throw new ModelCallError("", "No model is configured yet.");
  const failures: ModelCallError[] = [];
  for (const ref of chain) {
    if (options.signal?.aborted) throw new CancelledError();
    let emitted = false;
    try {
      const target = await resolve(ref, config);
      const result = await streamText(
        streamer,
        target,
        context,
        (d) => {
          emitted = true;
          onDelta(d);
        },
        options,
      );
      return { ...result, failures };
    } catch (err) {
      // A cancelled call isn't a model failure: don't fall back to the next model.
      if (options.signal?.aborted) throw new CancelledError();
      const failure = err instanceof ModelCallError ? err : new ModelCallError(ref, String(err));
      if (emitted) throw failure;
      failures.push(failure);
    }
  }
  throw new ModelCallError(chain.at(-1) ?? "", failures.map((f) => `${f.ref}: ${f.message}`).join("\n"));
}

/** The model chain for a role: role override (if any) first, then primary, then fallbacks. */
export function chainFor(config: Config, role?: keyof Config["models"]["roles"]): string[] {
  const { primary, fallbacks, roles } = config.models;
  const chain = [role ? roles[role] : undefined, primary, ...fallbacks].filter((r): r is string => !!r);
  return [...new Set(chain)];
}
