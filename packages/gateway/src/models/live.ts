import Anthropic from "@anthropic-ai/sdk";
import type { Context, Model } from "@openclaw/ai";
import type { StreamEvent } from "./runtime.ts";

/**
 * A Claude reply as it is written (D70). `@openclaw/ai` holds everything a current Claude model
 * writes until the reply is finished, because the model can still decline at the end and take back
 * what it wrote. Where the learner should read along (the document tutor's sentences), the request
 * goes to Anthropic through its own SDK instead and each piece of text is passed on as it arrives.
 * A reply the model declines ends in an error, so what was shown of it is taken back by the caller.
 * Text only: no tools, no images.
 */
export async function* streamAnthropic(
  model: Model,
  context: Context,
  options: { apiKey?: string; maxTokens?: number; signal?: AbortSignal } = {},
  fetchImpl?: typeof fetch,
): AsyncIterable<StreamEvent> {
  const client = new Anthropic({ apiKey: options.apiKey ?? "", baseURL: model.baseUrl, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  const text = (content: unknown): string =>
    typeof content === "string" ? content : (content as { type: string; text?: string }[]).flatMap((c) => (c.type === "text" && c.text ? [c.text] : [])).join("\n");
  const stream = client.messages.stream(
    {
      model: model.id,
      max_tokens: options.maxTokens ?? model.maxTokens,
      ...(context.systemPrompt ? { system: context.systemPrompt } : {}),
      messages: context.messages.flatMap((m) => (m.role === "user" || m.role === "assistant" ? [{ role: m.role, content: text(m.content) }] : [])),
    },
    options.signal ? { signal: options.signal } : {},
  );
  for await (const event of stream) {
    if (event.type === "content_block_start" && event.content_block.type === "thinking") yield { type: "thinking_start" };
    else if (event.type === "content_block_delta" && event.delta.type === "text_delta") yield { type: "text_delta", delta: event.delta.text };
  }
  const message = await stream.finalMessage();
  const usage = {
    input: message.usage.input_tokens,
    output: message.usage.output_tokens,
    cacheRead: message.usage.cache_read_input_tokens ?? 0,
    cacheWrite: message.usage.cache_creation_input_tokens ?? 0,
  };
  if (message.stop_reason === "refusal") yield { type: "error", reason: "error", error: { errorMessage: "The model declined to answer this.", usage } };
  else yield { type: "done", reason: message.stop_reason === "max_tokens" ? "length" : "stop", message: { usage } };
}
