import Anthropic from "@anthropic-ai/sdk";
import type { Context, Model } from "@openclaw/ai";
import type { StreamEvent } from "./runtime.ts";

/**
 * A Claude reply as it is written (D70). `@openclaw/ai` holds everything a current Claude model
 * writes until the reply is finished, because the model can still decline at the end and take back
 * what it wrote. Where the learner should read along (the document tutor's sentences), the request
 * goes to Anthropic through its own SDK instead and each piece of text is passed on as it arrives.
 * A reply the model declines ends in an error, so what was shown of it is taken back by the caller.
 * Text only: no tools, no images. Thinking and effort are what the library sends for these models.
 */
/** The models whose text the library holds back: only these are asked directly. */
export const heldBack = (model: Model): boolean => model.provider === "anthropic" && model.api === "anthropic-messages" && /^claude-[a-z]+-5(-|$)/.test(model.id);

export async function* streamAnthropic(
  model: Model,
  context: Context,
  options: { apiKey?: string; maxTokens?: number; signal?: AbortSignal } = {},
  fetchImpl?: typeof fetch,
): AsyncIterable<StreamEvent> {
  // As the library does it: the key given and no other credential, and no retries of its own (the chain of models decides what happens next).
  const client = new Anthropic({ apiKey: options.apiKey ?? "", authToken: null, baseURL: model.baseUrl, maxRetries: 0, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  const text = (content: unknown): string =>
    typeof content === "string" ? content : (content as { type: string; text?: string }[]).flatMap((c) => (c.type === "text" && c.text ? [c.text] : [])).join("\n");
  const stream = client.messages.stream(
    {
      model: model.id,
      max_tokens: options.maxTokens ?? model.maxTokens,
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
      ...(context.systemPrompt ? { system: [{ type: "text" as const, text: context.systemPrompt, cache_control: { type: "ephemeral" as const } }] } : {}),
      messages: context.messages.flatMap((m) => (m.role === "user" || m.role === "assistant" ? [{ role: m.role, content: text(m.content) }] : [])),
    },
    options.signal ? { signal: options.signal } : {},
  );
  // What the call has used so far: a reply that fails or is stopped midway is still paid for, and recorded.
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const count = (u: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) => {
    usage.input = u.input_tokens ?? usage.input;
    usage.output = u.output_tokens ?? usage.output;
    usage.cacheRead = u.cache_read_input_tokens ?? usage.cacheRead;
    usage.cacheWrite = u.cache_creation_input_tokens ?? usage.cacheWrite;
  };
  let stop: string | null = null;
  try {
    for await (const event of stream) {
      if (event.type === "message_start") count(event.message.usage);
      else if (event.type === "message_delta") {
        count(event.usage);
        stop = event.delta.stop_reason;
      } else if (event.type === "content_block_start" && event.content_block.type === "thinking") yield { type: "thinking_start" };
      else if (event.type === "content_block_delta" && event.delta.type === "text_delta") yield { type: "text_delta", delta: event.delta.text };
    }
  } catch (err) {
    yield { type: "error", reason: "error", error: { errorMessage: err instanceof Error ? err.message : String(err), usage } };
    return;
  }
  if (stop === "refusal") yield { type: "error", reason: "error", error: { errorMessage: "The model declined to answer this.", usage } };
  else yield { type: "done", reason: stop === "max_tokens" || stop === "model_context_window_exceeded" ? "length" : "stop", message: { usage } };
}
