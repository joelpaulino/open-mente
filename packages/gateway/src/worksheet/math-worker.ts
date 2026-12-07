/**
 * Draws one sheet's formulas (math.ts), then ends. The gateway stops it when its time is up, which is
 * the only sure way to stop a formula the renderer can't get through; and because it is made anew for
 * each sheet, nothing a formula defined is there for the next one.
 */
import { parentPort, workerData } from "node:worker_threads";
import { loadMath, type MathRequest } from "./math.ts";

const port = parentPort!;
const { requests } = workerData as { requests: MathRequest[] };
try {
  const draw = await loadMath();
  // The same formula is drawn once.
  const seen = new Map<string, ReturnType<typeof draw>>();
  for (const [index, r] of requests.entries()) {
    const key = `${r.display ? "D" : "I"}${r.tex}`;
    if (!seen.has(key)) seen.set(key, draw(r.tex, r.display));
    port.postMessage({ index, drawn: seen.get(key) ?? null });
  }
} finally {
  port.postMessage({ done: true });
}
