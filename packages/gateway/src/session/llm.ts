import type { z } from "zod";
import type { Config, Role } from "../config.ts";
import { chainFor, resolveTarget, streamWithFallback, type ModelTarget, type Streamer } from "../models/runtime.ts";
import { extractJson } from "../planner/draft.ts";
import { withUsage, type Purpose } from "../usage/scope.ts";

export interface LlmDeps {
  streamer: Streamer;
  config: Config;
  resolve?: (ref: string, config: Config) => Promise<ModelTarget>;
  signal?: AbortSignal;
}

/**
 * One structured call through a role's model chain: JSON out, validated by `schema`, with one
 * repair attempt that shows the model what was wrong.
 */
export interface JsonCallOpts {
  maxTokens?: number;
  onThinking?: () => void;
  /** JPEG photos shown with the prompt (PH9); then `chain` must hold only models that can see them. */
  images?: Buffer[];
  /** The models to try, in order, instead of the role's own. */
  chain?: string[];
}

export async function jsonCall<S extends z.ZodType>(
  deps: LlmDeps,
  role: Role,
  purpose: Purpose,
  system: string,
  user: string,
  schema: S,
  opts: JsonCallOpts = {},
): Promise<{ value: z.infer<S>; model: string }> {
  return withUsage({ role, purpose }, () => jsonCallInner(deps, role, system, user, schema, opts));
}

async function jsonCallInner<S extends z.ZodType>(
  deps: LlmDeps,
  role: Role,
  system: string,
  user: string,
  schema: S,
  opts: JsonCallOpts,
): Promise<{ value: z.infer<S>; model: string }> {
  let prompt = user;
  const images = opts.images ?? [];
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await streamWithFallback(
      deps.streamer,
      opts.chain ?? chainFor(deps.config, role),
      deps.config,
      {
        systemPrompt: system,
        messages: [
          {
            role: "user",
            content: images.length ? [...images.map((d) => ({ type: "image" as const, data: d.toString("base64"), mimeType: "image/jpeg" })), { type: "text" as const, text: prompt }] : prompt,
            timestamp: Date.now(),
          },
        ],
      },
      () => {},
      deps.resolve ?? resolveTarget,
      { maxTokens: opts.maxTokens ?? 16_000, ...(images.length ? { images: true } : {}), ...(deps.signal ? { signal: deps.signal } : {}), ...(opts.onThinking ? { onThinking: opts.onThinking } : {}) },
    );
    // Cut off at the output limit: say so, rather than what that does to the JSON ("Unterminated string").
    if (r.stopReason === "length") {
      lastError = `it was cut off at the ${(opts.maxTokens ?? 16_000).toLocaleString("en-US")}-token limit before it ended`;
      prompt = `${user}\n\nYour previous reply couldn't be used: ${lastError}. Write it more briefly.\nReturn the complete JSON object only, in a \`\`\`json code block.`;
      continue;
    }
    try {
      const parsed = schema.safeParse(extractJson(r.text));
      if (parsed.success) return { value: parsed.data, model: r.ref };
      lastError = parsed.error.issues.slice(0, 8).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    } catch (err) {
      lastError = (err as Error).message;
    }
    prompt = `${user}\n\nYour previous reply couldn't be used: ${lastError}\nReturn the complete JSON object only, in a \`\`\`json code block.`;
  }
  throw new Error(`The model's reply couldn't be used: ${lastError}`);
}
