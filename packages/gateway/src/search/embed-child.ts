/**
 * The search model's helper process: owns one loaded model and embeds what it's sent on stdin, one
 * job a line, answering on stdout with lines that start with "EMB ". It's a process, not a thread,
 * so that when the gateway lets it go after a while without work, all of the model's memory (most of
 * a GB while loaded) goes back to the system. It ends by itself when the gateway does (stdin closes).
 */
import { createInterface } from "node:readline";
import { ModelEmbedder } from "./embedder.ts";

export async function runEmbedChild(): Promise<void> {
  const model = new ModelEmbedder({ dir: process.env.OPENMENTE_EMBED_DIR || null, ...(process.env.OPENMENTE_EMBED_CACHE ? { cacheDir: process.env.OPENMENTE_EMBED_CACHE } : {}) });
  const answer = (m: unknown) => process.stdout.write(`EMB ${JSON.stringify(m)}\n`);
  let queue: Promise<unknown> = Promise.resolve();
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    let job: { id: number; texts: string[]; kind: "query" | "passage" };
    try {
      job = JSON.parse(line);
    } catch {
      return;
    }
    queue = queue.then(async () => {
      try {
        const vectors = await model.embed(job.texts, job.kind);
        answer({ id: job.id, vectors: vectors.map((v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64")) });
      } catch (err) {
        answer({ id: job.id, error: (err as Error).message });
      }
    });
  });
  await new Promise<void>((resolve) => lines.on("close", resolve));
  await queue;
}

// Run directly (from source): `node embed-child.ts`. In the packaged gateway, main.ts calls runEmbedChild.
if (process.env.OPENMENTE_EMBED_CHILD === "1" && /embed-child\.ts$/.test(process.argv[1] ?? "")) {
  await runEmbedChild();
  process.exit(0);
}
