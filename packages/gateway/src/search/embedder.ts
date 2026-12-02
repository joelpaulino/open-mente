import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Local embeddings (RD1b, question 18: local): text is turned into vectors on this computer, so
 * search by meaning works offline and nothing that was read or written leaves it. The model is
 * multilingual-e5-small (384 numbers per passage, ~100 languages), run with ONNX Runtime's
 * WebAssembly build, which also works inside the packaged gateway.
 */

export interface Embedder {
  /** Names the model: vectors from different models aren't comparable. */
  readonly model: string;
  /** One unit-length vector per text. Passages and queries are embedded differently (e5). */
  embed(texts: string[], kind: "query" | "passage"): Promise<Float32Array[]>;
}

export const EMBED_MODEL = "multilingual-e5-small-q8";
export const EMBED_DIM = 384;
/** The model's files, pinned: where they come from and what they must be. */
export const MODEL_REVISION = "761b726dd34fb83930e26aab4e9ac3899aa1fa78";
export const MODEL_FILES = [
  { name: "tokenizer.json", path: "tokenizer.json", sha256: "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39" },
  { name: "tokenizer_config.json", path: "tokenizer_config.json", sha256: "a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b" },
  { name: "model_quantized.onnx", path: "onnx/model_quantized.onnx", sha256: "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193" },
] as const;
export const modelUrl = (path: string) => `https://huggingface.co/Xenova/multilingual-e5-small/resolve/${MODEL_REVISION}/${path}`;

const MAX_TOKENS = 512;

export interface LocalEmbedderOptions {
  /** A folder that already holds the model's files and the runtime's (the packaged app ships one). */
  dir?: string | null;
  /** Where the model is downloaded to, once, when no folder is given (running from source). */
  cacheDir?: string;
}

type Ort = typeof import("onnxruntime-web");
type Session = Awaited<ReturnType<Ort["InferenceSession"]["create"]>>;

export class LocalEmbedder implements Embedder {
  readonly model = EMBED_MODEL;
  readonly #opts: LocalEmbedderOptions;
  #ready: Promise<{ ort: Ort; session: Session; encode: (text: string) => number[] }> | null = null;
  /** Why it can't be used, once that's known (no model and no way to get it). */
  problem: string | null = null;

  constructor(opts: LocalEmbedderOptions = {}) {
    this.#opts = opts;
  }

  /** The folder with the model: the shipped one, else the download cache (filled on first use). */
  async #modelDir(): Promise<string> {
    const shipped = this.#opts.dir ?? process.env.OPENMENTE_EMBED_DIR ?? null;
    if (shipped) return shipped;
    const dir = this.#opts.cacheDir ?? process.env.OPENMENTE_EMBED_CACHE ?? join(homedir(), ".openmente", "cache", "embeddings", EMBED_MODEL);
    await mkdir(dir, { recursive: true });
    for (const f of MODEL_FILES) {
      const dest = join(dir, f.name);
      if (existsSync(dest)) continue;
      // Only the model's public files are fetched; nothing about the learner is sent.
      const res = await fetch(modelUrl(f.path));
      if (!res.ok) throw new Error(`The search model couldn't be downloaded (${res.status}).`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (createHash("sha256").update(buf).digest("hex") !== f.sha256) throw new Error(`The search model's file ${f.name} isn't the expected one.`);
      await writeFile(`${dest}.part`, buf);
      await rename(`${dest}.part`, dest);
    }
    return dir;
  }

  #load() {
    this.#ready ??= (async () => {
      const dir = await this.#modelDir();
      const ort = (await import("onnxruntime-web/wasm")) as unknown as Ort;
      ort.env.wasm.numThreads = 1;
      ort.env.logLevel = "error";
      // The packaged gateway can't load the runtime from inside itself: it ships next to the model.
      if (existsSync(join(dir, "ort-wasm-simd-threaded.wasm"))) ort.env.wasm.wasmPaths = pathToFileURL(`${dir}/`).href;
      const { Tokenizer } = await import("@huggingface/tokenizers");
      const tokenizer = new Tokenizer(JSON.parse(await readFile(join(dir, "tokenizer.json"), "utf8")), JSON.parse(await readFile(join(dir, "tokenizer_config.json"), "utf8")));
      const session = await ort.InferenceSession.create(new Uint8Array(await readFile(join(dir, "model_quantized.onnx"))), { executionProviders: ["wasm"] });
      return { ort, session, encode: (text: string) => tokenizer.encode(text).ids as number[] };
    })().catch((err) => {
      this.problem = (err as Error).message;
      this.#ready = null;
      throw err;
    });
    return this.#ready;
  }

  async embed(texts: string[], kind: "query" | "passage"): Promise<Float32Array[]> {
    const { ort, session, encode } = await this.#load();
    this.problem = null;
    const out: Float32Array[] = [];
    for (const text of texts) {
      let ids = encode(`${kind}: ${text}`);
      // Too long for the model: keep the start and the closing token.
      if (ids.length > MAX_TOKENS) ids = [...ids.slice(0, MAX_TOKENS - 1), ids[ids.length - 1]!];
      const n = ids.length;
      const feeds: Record<string, InstanceType<Ort["Tensor"]>> = {
        input_ids: new ort.Tensor("int64", BigInt64Array.from(ids.map(BigInt)), [1, n]),
        attention_mask: new ort.Tensor("int64", new BigInt64Array(n).fill(1n), [1, n]),
      };
      if (session.inputNames.includes("token_type_ids")) feeds.token_type_ids = new ort.Tensor("int64", new BigInt64Array(n), [1, n]);
      const result = await session.run(feeds);
      const hidden = result[session.outputNames[0]!]!;
      const data = hidden.data as Float32Array;
      const dim = hidden.dims[2]!;
      // The passage's vector is the average of its tokens', scaled to length 1.
      const v = new Float32Array(dim);
      for (let i = 0; i < n; i++) for (let d = 0; d < dim; d++) v[d]! += data[i * dim + d]!;
      let norm = 0;
      for (let d = 0; d < dim; d++) norm += v[d]! * v[d]!;
      norm = Math.sqrt(norm) || 1;
      for (let d = 0; d < dim; d++) v[d]! /= norm;
      out.push(v);
      // Each one takes tens of milliseconds: let the gateway answer other requests in between.
      await new Promise((r) => setImmediate(r));
    }
    return out;
  }
}
