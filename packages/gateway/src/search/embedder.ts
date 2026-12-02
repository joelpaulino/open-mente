import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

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

/**
 * The model itself, in whatever thread creates it. It holds several hundred MB once loaded and each
 * passage takes a few hundred milliseconds of solid computing, so the gateway never uses this
 * directly: `LocalEmbedder` runs it in a helper process.
 */
export class ModelEmbedder implements Embedder {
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
      // A file that's there was checked when it was written (it's renamed into place only after its checksum matched).
      if (existsSync(dest)) continue;
      // Only the model's public files are fetched; nothing about the learner is sent.
      const res = await fetch(modelUrl(f.path), { signal: AbortSignal.timeout(10 * 60_000) });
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
    }
    return out;
  }
}

/** How long the model stays loaded after its last use. Loading it again takes about a second. */
const IDLE_MS = 90_000;

/**
 * The embedder the gateway uses: the model runs in a helper process (see embed-child.ts), so reading
 * passages never holds up a lesson or a reply, and the helper is let go after a while without work,
 * which gives all of its memory back.
 */
export class LocalEmbedder implements Embedder {
  readonly model = EMBED_MODEL;
  readonly #opts: LocalEmbedderOptions;
  readonly #idleMs: number;
  #child: ChildProcess | null = null;
  #jobs = new Map<number, { resolve: (v: Float32Array[]) => void; reject: (e: Error) => void }>();
  #nextId = 1;
  #idle: ReturnType<typeof setTimeout> | null = null;
  /** Why it can't be used, once that's known (no model and no way to get it, or the model failed). */
  problem: string | null = null;

  constructor(opts: LocalEmbedderOptions & { idleMs?: number } = {}) {
    this.#opts = opts;
    this.#idleMs = opts.idleMs ?? IDLE_MS;
  }

  #start(): ChildProcess {
    if (this.#child) return this.#child;
    // The packaged gateway starts itself again as the helper (main.ts sees OPENMENTE_EMBED_CHILD);
    // from source, the helper's own file is run. It gets where the model is, and nothing else: no keys.
    const packaged = "Bun" in globalThis && import.meta.url.includes("$bunfs");
    const dir = this.#opts.dir ?? process.env.OPENMENTE_EMBED_DIR;
    const cache = this.#opts.cacheDir ?? process.env.OPENMENTE_EMBED_CACHE;
    const child = spawn(process.execPath, packaged ? [] : [fileURLToPath(new URL("./embed-child.ts", import.meta.url))], {
      env: {
        OPENMENTE_EMBED_CHILD: "1",
        ...(dir ? { OPENMENTE_EMBED_DIR: dir } : {}),
        ...(cache ? { OPENMENTE_EMBED_CACHE: cache } : {}),
        ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
        ...(process.env.USERPROFILE ? { USERPROFILE: process.env.USERPROFILE } : {}),
        ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const failAll = (err: Error) => {
      for (const j of this.#jobs.values()) j.reject(err);
      this.#jobs.clear();
      if (this.#child === child) this.#child = null;
    };
    createInterface({ input: child.stdout! }).on("line", (line) => {
      if (!line.startsWith("EMB ")) return;
      let m: { id: number; vectors?: string[]; error?: string };
      try {
        m = JSON.parse(line.slice(4));
      } catch {
        return;
      }
      const job = this.#jobs.get(m.id);
      if (!job) return;
      this.#jobs.delete(m.id);
      if (m.error !== undefined || !m.vectors) {
        this.problem = m.error ?? "The search model gave no answer.";
        job.reject(new Error(this.problem));
      } else {
        this.problem = null;
        job.resolve(
          m.vectors.map((b64) => {
            const buf = Buffer.from(b64, "base64");
            return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
          }),
        );
      }
      this.#rest();
    });
    child.on("error", (err) => {
      this.problem = `The search model couldn't start: ${err.message}`;
      failAll(new Error(this.problem));
    });
    child.on("exit", () => {
      // Let go on purpose (idle) leaves no jobs; anything still waiting was cut short.
      if (this.#jobs.size > 0) this.problem = "The search model stopped unexpectedly.";
      failAll(new Error("The search model stopped."));
    });
    child.stdin!.on("error", () => {}); // a helper that died is reported by its exit
    this.#child = child;
    return child;
  }

  /** Nothing waiting: let the helper (and its memory) go after a while. */
  #rest(): void {
    if (this.#idle) clearTimeout(this.#idle);
    this.#idle = null;
    if (this.#jobs.size > 0) return;
    this.#idle = setTimeout(() => this.close(), this.#idleMs);
    this.#idle.unref();
  }

  embed(texts: string[], kind: "query" | "passage"): Promise<Float32Array[]> {
    if (this.#idle) clearTimeout(this.#idle);
    this.#idle = null;
    let child: ChildProcess;
    try {
      child = this.#start();
    } catch (err) {
      this.problem = (err as Error).message;
      return Promise.reject(err as Error);
    }
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#jobs.set(id, { resolve, reject });
      child.stdin!.write(`${JSON.stringify({ id, texts, kind })}\n`);
    });
  }

  /** Let the model go now (it loads again on the next use). */
  close(): void {
    if (this.#idle) clearTimeout(this.#idle);
    this.#idle = null;
    const child = this.#child;
    this.#child = null;
    child?.kill();
  }
}
