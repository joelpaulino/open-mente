import { describe, expect, it } from "vitest";
import { heldBack, streamAnthropic } from "./live.ts";
import { buildModel, type StreamEvent } from "./runtime.ts";
import { resolveProvider } from "./providers.ts";

const model = buildModel({ provider: resolveProvider("anthropic")!, modelId: "claude-test", apiKey: "k" });
const sse = (events: [string, unknown][]) => events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify({ type: name, ...(data as object) })}\n\n`).join("");

/** Anthropic's streaming reply for two pieces of text, ending as `stop` says. */
function reply(stop: string) {
  const events: [string, unknown][] = [
    ["message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "claude-test", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 40, output_tokens: 1, cache_read_input_tokens: 5 } } }],
    ["content_block_start", { index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }],
    ["content_block_stop", { index: 0 }],
    ["content_block_start", { index: 1, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { index: 1, delta: { type: "text_delta", text: "Sleep " } }],
    ["content_block_delta", { index: 1, delta: { type: "text_delta", text: "helps memory." } }],
    ["content_block_stop", { index: 1 }],
    ["message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 12 } }],
    ["message_stop", {}],
  ];
  // The provider failing midway: the text so far, then an error and nothing more.
  return sse(stop === "overloaded" ? [...events.slice(0, 5), ["error", { error: { type: "overloaded_error", message: "Overloaded" } }]] : events);
}

async function run(stop: string) {
  let sent: { url: string; body: Record<string, unknown> } | null = null;
  const fake = (async (url: unknown, init?: { body?: unknown }) => {
    sent = { url: String(url instanceof Request ? url.url : url), body: JSON.parse(String(init?.body)) };
    return new Response(reply(stop), { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  const events: StreamEvent[] = [];
  for await (const e of streamAnthropic(model, { systemPrompt: "Be brief.", messages: [{ role: "user", content: "Why sleep?", timestamp: 0 }] }, { apiKey: "k", maxTokens: 300 }, fake)) events.push(e);
  return { events, sent: sent! as { url: string; body: Record<string, unknown> } };
}

describe("a Claude reply as it is written", () => {
  it("passes each piece of text on as it arrives, then the usage", async () => {
    const { events, sent } = await run("end_turn");
    expect(sent.url).toBe("https://api.anthropic.com/v1/messages");
    expect(sent.body).toMatchObject({ model: "claude-test", max_tokens: 300, stream: true, system: [{ type: "text", text: "Be brief." }], thinking: { type: "adaptive" }, output_config: { effort: "low" }, messages: [{ role: "user", content: "Why sleep?" }] });
    expect(events).toEqual([
      { type: "thinking_start" },
      { type: "text_delta", delta: "Sleep " },
      { type: "text_delta", delta: "helps memory." },
      { type: "done", reason: "stop", message: { usage: { input: 40, output: 12, cacheRead: 5, cacheWrite: 0 } } },
    ]);
  });

  it("says when the reply ran out of room, and ends in an error when the model declines", async () => {
    expect((await run("max_tokens")).events.at(-1)).toMatchObject({ type: "done", reason: "length" });
    expect((await run("refusal")).events.at(-1)).toMatchObject({ type: "error", error: { errorMessage: "The model declined to answer this.", usage: { input: 40, output: 12 } } });
  });

  it("a reply that fails midway keeps what it had used, for the ledger", async () => {
    const { events } = await run("overloaded");
    expect(events.slice(0, 2)).toEqual([{ type: "thinking_start" }, { type: "text_delta", delta: "Sleep " }]);
    expect(events.at(-1)).toMatchObject({ type: "error", error: { errorMessage: expect.stringMatching(/overloaded/i), usage: { input: 40, cacheRead: 5 } } });
    expect(events).toHaveLength(3);
  });

  it("only the models whose text is held back are asked directly", () => {
    const of = (provider: string, modelId: string) => buildModel({ provider: resolveProvider(provider)!, modelId, apiKey: "k" });
    expect(heldBack(of("anthropic", "claude-haiku-5-5"))).toBe(true);
    expect(heldBack(of("anthropic", "claude-opus-5"))).toBe(true);
    expect(heldBack(of("anthropic", "claude-opus-4-8"))).toBe(false);
    expect(heldBack(of("openai", "claude-haiku-5-5"))).toBe(false);
  });
});
