import { homedir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

export class VerifierError extends Error {
  readonly kind: "timeout" | "crashed" | "unavailable" | "python";
  constructor(kind: "timeout" | "crashed" | "unavailable" | "python", message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface VerifierOptions {
  /** Pyodide core files. The desktop app ships them; in dev the npm package finds its own. */
  indexURL?: string | null;
  /** Where wheels (sympy, mpmath) are read from / downloaded to once. */
  packageCacheDir?: string;
  /** First start downloads SymPy if it isn't cached yet. */
  startTimeoutMs?: number;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** The worker module, resolved so it works under Node (file URL) and in a Bun-compiled binary. */
function workerEntry(): string | URL {
  // `bun build --compile` embeds extra entrypoints by their path relative to the entrypoints'
  // common root (src/), so the worker is "./verify/worker.ts" inside the binary.
  return "Bun" in globalThis && import.meta.url.includes("$bunfs") ? "./verify/worker.ts" : new URL("./worker.ts", import.meta.url);
}

/**
 * Runs Python (SymPy) checks in a worker thread, one job at a time, with a hard timeout per job.
 * A timed-out or crashed worker is terminated and transparently respawned for the next job.
 */
export class Verifier {
  #worker: Worker | null = null;
  #ready: Promise<void> | null = null;
  #pending = new Map<number, Pending>();
  #queue: Promise<unknown> = Promise.resolve();
  #nextId = 1;
  readonly #opts: Required<VerifierOptions>;

  constructor(opts: VerifierOptions = {}) {
    this.#opts = {
      indexURL: opts.indexURL ?? process.env.OPENMENTE_PYODIDE_DIR ?? null,
      packageCacheDir:
        opts.packageCacheDir ?? process.env.OPENMENTE_PYODIDE_CACHE ?? join(process.env.OPENMENTE_HOME || join(homedir(), ".openmente"), "cache", "pyodide"),
      startTimeoutMs: opts.startTimeoutMs ?? 120_000,
    };
  }

  private start(): Promise<void> {
    if (this.#ready) return this.#ready;
    let worker: Worker;
    try {
      worker = new Worker(workerEntry(), {
        workerData: { indexURL: this.#opts.indexURL, packageCacheDir: this.#opts.packageCacheDir },
        env: {}, // no API keys or other secrets inside the sandbox
        resourceLimits: { maxOldGenerationSizeMb: 512 },
      });
    } catch (err) {
      return Promise.reject(new VerifierError("unavailable", `The math checker couldn't start: ${(err as Error).message}`));
    }
    this.#worker = worker;
    this.#ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.reset();
        reject(new VerifierError("unavailable", "The math checker took too long to start."));
      }, this.#opts.startTimeoutMs);
      worker.on("message", (m: { kind: string; id?: number; value?: unknown; message?: string }) => {
        if (m.kind === "ready") {
          clearTimeout(timer);
          resolve();
        } else if (m.kind === "fatal") {
          clearTimeout(timer);
          this.reset();
          reject(new VerifierError("unavailable", `The math checker couldn't start: ${m.message}`));
        } else if (m.id !== undefined) {
          const p = this.#pending.get(m.id);
          if (!p) return;
          this.#pending.delete(m.id);
          clearTimeout(p.timer);
          if (m.kind === "result") p.resolve(m.value);
          else p.reject(new VerifierError("python", m.message ?? "Python error"));
        }
      });
      worker.on("error", (err) => {
        clearTimeout(timer);
        this.failAll(new VerifierError("crashed", `The math checker crashed: ${err.message}`));
        this.reset();
        reject(err);
      });
      worker.on("exit", () => {
        if (this.#worker === worker) {
          this.failAll(new VerifierError("crashed", "The math checker stopped."));
          this.reset();
        }
      });
    });
    return this.#ready;
  }

  private failAll(err: Error) {
    for (const p of this.#pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.#pending.clear();
  }

  private reset() {
    const w = this.#worker;
    this.#worker = null;
    this.#ready = null;
    if (w) void w.terminate();
  }

  /** Call a prelude function (`om_check`, `om_grade`, `om_run_code`) with JSON arguments. */
  call<T>(
    fn: "om_check" | "om_grade" | "om_run_code" | "om_check_quantity" | "om_grade_quantity" | "om_balance" | "om_grade_balance",
    args: unknown[],
    timeoutMs = 10_000,
  ): Promise<T> {
    // Serialize: Pyodide is single-threaded, and a timeout must only kill its own job.
    const run = async (): Promise<T> => {
      await this.start();
      const worker = this.#worker!;
      const id = this.#nextId++;
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.#pending.delete(id);
          this.reset();
          reject(new VerifierError("timeout", `Took longer than ${Math.round(timeoutMs / 1000)}s.`));
        }, timeoutMs);
        this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
        worker.postMessage({ id, fn, args });
      });
    };
    const result = this.#queue.then(run, run);
    this.#queue = result.catch(() => undefined);
    return result;
  }

  async close(): Promise<void> {
    this.failAll(new VerifierError("crashed", "Verifier closed."));
    const w = this.#worker;
    this.#worker = null;
    this.#ready = null;
    if (w) await w.terminate();
  }
}
