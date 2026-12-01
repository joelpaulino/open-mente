/**
 * Verifier worker: owns one Pyodide (Python + SymPy) instance. The parent terminates and
 * respawns it when a job times out, which is the only reliable way to stop runaway Python.
 */
import { parentPort, workerData } from "node:worker_threads";
import { loadPyodide } from "pyodide";
import { PRELUDE } from "./prelude.py.ts";

interface Job {
  id: number;
  fn: string;
  args: unknown[];
}

const data = workerData as { indexURL: string | null; packageCacheDir: string };
const port = parentPort!;

try {
  const py = await loadPyodide({
    ...(data.indexURL ? { indexURL: data.indexURL } : {}),
    packageCacheDir: data.packageCacheDir,
    stdout: () => {},
    stderr: () => {},
  });
  await py.loadPackage(["sympy"], { messageCallback: () => {}, errorCallback: () => {} });
  py.runPython(PRELUDE);
  port.postMessage({ kind: "ready" });

  port.on("message", (job: Job) => {
    try {
      py.globals.set("OM_ARGS", JSON.stringify(job.args));
      const out = py.runPython(`json.dumps(${job.fn}(*json.loads(OM_ARGS)))`) as string;
      port.postMessage({ kind: "result", id: job.id, value: JSON.parse(out) });
    } catch (err) {
      port.postMessage({ kind: "error", id: job.id, message: String((err as Error).message ?? err).split("\n").slice(-3).join(" ") });
    }
  });
} catch (err) {
  port.postMessage({ kind: "fatal", message: String((err as Error).message ?? err) });
}
