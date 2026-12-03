import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { readHandwriting } from "./read.ts";

const config = ConfigSchema.parse({ models: { primary: "ollama/test" } });
const resolve = async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" });
const photo = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);

/** A model that says `reply` (ending as `reason` says), and keeps what it was shown. */
function model(reply: string, reason = "stop") {
  const seen: { system: string; content: unknown; input: unknown }[] = [];
  const streamer: Streamer = {
    streamSimple: (m, c) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        seen.push({ system: c.systemPrompt ?? "", content: c.messages[0]!.content, input: (m as { input?: unknown }).input });
        yield { type: "text_delta", delta: reply };
        yield { type: "done", reason, message: { usage: { input: 2000, output: 100, cacheRead: 0, cacheWrite: 0 } } };
      })(),
  };
  return { deps: { streamer, config, resolve }, seen };
}

describe("reading a photo of handwritten work (PH2)", () => {
  it("shows the model the picture and nothing else, and asks for a copy, not a correction", async () => {
    const m = model("$x^2 - 4 = (x - 2)(x + 2)$\nso the limit is $2 + 2 = 5$");
    const read = await readHandwriting(m.deps, photo);
    // The slip in the work is kept: it is the learner's, and it is graded afterwards.
    expect(read).toEqual({ text: "$x^2 - 4 = (x - 2)(x + 2)$\nso the limit is $2 + 2 = 5$", model: "ollama/test" });
    const [call] = m.seen;
    expect(call!.input).toEqual(["text", "image"]);
    expect(call!.system).toContain("Do not correct anything");
    // Not the question: a model that can't see the picture has nothing to answer in its place.
    expect(call!.content).toEqual([
      { type: "image", data: photo.toString("base64"), mimeType: "image/jpeg" },
      { type: "text", text: "Transcribe the handwritten work in this photo." },
    ]);
  });

  it("takes a transcription out of a code fence that wraps all of it, and leaves other backticks alone", async () => {
    expect((await readHandwriting(model("```latex\n$a + b$\n```").deps, photo)).text).toBe("$a + b$");
    expect((await readHandwriting(model("```x = 2```").deps, photo)).text).toBe("```x = 2```");
    expect((await readHandwriting(model("so `x` is 2\n```").deps, photo)).text).toBe("so `x` is 2\n```");
  });

  it("says so when no writing was read (or the model can't see pictures), and when the reading was cut off", async () => {
    await expect(readHandwriting(model("   ").deps, photo)).rejects.toThrow(/No handwritten work could be read/);
    await expect(readHandwriting(model("[no handwritten work found]").deps, photo)).rejects.toThrow(/a model that can read images/);
    expect((await readHandwriting(model("line one\nline tw", "length").deps, photo)).text).toBe("line one\nline tw\n[… cut off here]");
    const long = await readHandwriting(model("y".repeat(7000)).deps, photo);
    expect(long.text.length).toBeLessThanOrEqual(6000);
    expect(long.text.endsWith("[… cut off here]")).toBe(true);
  });
});
