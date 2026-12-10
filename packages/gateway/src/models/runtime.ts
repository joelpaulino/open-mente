import { createApiRegistry, createLlmRuntime, type Context, type Model, type SimpleStreamOptions } from "@openclaw/ai";
import { registerBuiltInApiProviders } from "@openclaw/ai/providers";
import type { Config } from "../config.ts";
import { resolveApiKey } from "./credentials.ts";
import { keepAliveValue, resolveProvider, type ProviderInfo } from "./providers.ts";
import { parseModelRef } from "./refs.ts";
import { heldBack, streamAnthropic } from "./live.ts";
import { currentUsageScope, recordModelCall } from "../usage/scope.ts";

/** The minimal slice of the `@openclaw/ai` runtime we use; injectable for tests. */
export interface Streamer {
  streamSimple(model: Model, context: Context, options?: SimpleStreamOptions & { live?: boolean }): AsyncIterable<StreamEvent>;
}

/** Token usage as `@openclaw/ai` reports it (hosted APIs and Ollama both report it). */
export interface EventUsage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** The subset of `AssistantMessageEvent` we read. */
export type StreamEvent =
  | { type: "text_delta"; delta: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "done"; reason: string; message?: { usage?: EventUsage } }
  | { type: "error"; reason: string; error: { errorMessage?: string; usage?: EventUsage } }
  | { type: string };

export function createStreamer(): Streamer {
  const registry = createApiRegistry();
  registerBuiltInApiProviders(registry);
  const runtime = createLlmRuntime(registry);
  return {
    streamSimple: (model, context, { live, ...options } = {}) =>
      // Text to be read as it is written: Claude's is held back by the library, so it is asked for directly.
      live && heldBack(model)
        ? streamAnthropic(model, context, options)
        : (runtime.streamSimple(model, context, options) as unknown as AsyncIterable<StreamEvent>),
  };
}

export interface ModelTarget {
  provider: ProviderInfo;
  modelId: string;
  apiKey: string;
}

/**
 * Build the `@openclaw/ai` Model descriptor. We don't keep a model catalog (token limits,
 * pricing, reasoning flags) yet, so these are conservative defaults. The library caps a call's
 * output at the descriptor's `maxTokens`, so a call that asks for more says so here: otherwise a
 * long reply (a lesson asks for 24,000) is cut off at 8,192 and its JSON never ends.
 */
export function buildModel(target: ModelTarget, images = false, maxTokens = 8192): Model {
  return {
    id: target.modelId,
    name: target.modelId,
    api: target.provider.api,
    provider: target.provider.id,
    baseUrl: target.provider.baseUrl,
    reasoning: false,
    // Pictures are sent only where a call says it has one (a photo of handwritten work, PH2).
    input: images ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    maxTokens,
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

export interface StreamOptions {
  maxTokens?: number;
  signal?: AbortSignal;
  onThinking?: () => void;
  /** The learner reads the text as it arrives: it must not be held until the reply is finished. */
  live?: boolean;
  /** The request holds a picture: the model is asked as one that reads images. */
  images?: boolean;
  /** An earlier model in the chain failed (recorded in the usage ledger). */
  fallback?: boolean;
  /**
   * Think briefly: Claude 5 models always think, and thinking spends the output limit. Sent to
   * those only: on any other model asking for an effort can turn thinking on.
   */
  effort?: "low";
}

const finite = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);

/**
 * Stream one model call. `onDelta` sees text as it arrives. Every call — finished, failed or
 * cancelled — is recorded in the usage ledger with the attribution from `withUsage`.
 */
export async function streamText(
  streamer: Streamer,
  target: ModelTarget,
  context: Context,
  onDelta: (text: string) => void,
  options: StreamOptions = {},
): Promise<StreamResult> {
  const ref = `${target.provider.id}/${target.modelId}`;
  let text = "";
  let usage: StreamResult["usage"];
  let stopReason: string | undefined;
  let thinkingSeen = false;
  let reported: EventUsage | undefined;
  let status: "ok" | "error" | "cancelled" = "error";
  const started = performance.now();
  try {
    const model = buildModel(target, options.images ?? false, options.maxTokens);
    for await (const event of streamer.streamSimple(model, context, {
      apiKey: target.apiKey,
      ...(options.maxTokens ? { maxTokens: options.maxTokens } : {}),
      ...(options.effort && heldBack(model) ? { reasoning: options.effort } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.live ? { live: true } : {}),
      // Ollama's own field, beside the OpenAI ones its /v1 endpoint reads.
      ...(target.provider.keepAlive ? { onPayload: (payload: unknown) => ({ ...(payload as object), keep_alive: keepAliveValue(target.provider.keepAlive!) }) } : {}),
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
        reported = event.error.usage;
        throw new ModelCallError(ref, event.error.errorMessage || "The model returned an error.");
      } else if (event.type === "done" && "reason" in event) {
        stopReason = event.reason;
        if ("message" in event && event.message?.usage) {
          reported = event.message.usage;
          usage = { input: event.message.usage.input, output: event.message.usage.output };
        }
      }
    }
    status = "ok";
  } catch (err) {
    if (options.signal?.aborted) status = "cancelled";
    if (err instanceof ModelCallError) throw err;
    throw new ModelCallError(ref, err instanceof Error ? err.message : String(err));
  } finally {
    recordModelCall({
      ...currentUsageScope(),
      provider: target.provider.id,
      model: target.modelId,
      input: finite(reported?.input),
      output: finite(reported?.output),
      cacheRead: finite(reported?.cacheRead),
      cacheWrite: finite(reported?.cacheWrite),
      durationMs: performance.now() - started,
      status,
      fallback: options.fallback ?? false,
    });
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
  options: Omit<StreamOptions, "fallback"> = {},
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
        { ...options, fallback: failures.length > 0 },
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
