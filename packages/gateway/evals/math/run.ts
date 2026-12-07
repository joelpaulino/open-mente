/**
 * Math pack evals: generate practice for sample concepts with a real model and report how many
 * problems survive SymPy verification, and why the rest were rejected.
 *
 *   pnpm eval:math --model ollama/qwen3-vl:30b [--count 5] [--only "chain rule"]
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigSchema, loadConfig } from "../../src/config.ts";
import { createStreamer } from "../../src/models/runtime.ts";
import { generateMathItems } from "../../src/packs/math/pack.ts";
import type { ConceptView, Goal } from "../../src/state/store.ts";
import { Verifier } from "../../src/verify/verifier.ts";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);

const base = await loadConfig();
const model = flag("--model");
// The math pack uses the "drill" role; --model overrides everything for this run.
const config = model ? ConfigSchema.parse({ ...base, models: { ...base.models, primary: model, fallbacks: [], roles: {} } }) : base;
if (!config.models.primary) {
  console.error("No model configured. Pass --model provider/model.");
  process.exit(2);
}
const count = Number(flag("--count") ?? 5);
const only = flag("--only")?.toLowerCase();
const concepts = JSON.parse(await readFile(join(here, "concepts.json"), "utf8")) as { title: string; masteryCriteria: string }[];

const goal: Goal = {
  id: "eval", learnerId: "eval", slug: "eval", kind: "competence", statement: "Build quantitative foundations", why: null, deadline: null, weeklyHours: 6,
  selfEstimate: null, selfEstimateNote: null, targetLevel: "proficient", targetNote: null, mode: "relaxed", integrity: "feedback",
  language: "en", status: "active", createdAt: "", updatedAt: "",
};
const verifier = new Verifier();
const streamer = createStreamer();
const report: unknown[] = [];
let totalVerified = 0;
let totalRejected = 0;

for (const c of concepts) {
  if (only && !c.title.toLowerCase().includes(only)) continue;
  const concept: ConceptView = {
    id: c.title, title: c.title, kind: "knowledge", pack: "math", masteryCriteria: c.masteryCriteria, estHours: null,
    prereqs: [], mastery: { estimate: null, confidence: 0, evidenceCount: 0 }, lessons: 0, status: "ready", openMisconceptions: [],
    placed: false, gatedBy: null, optional: false, big: false,
  };
  const t0 = Date.now();
  process.stdout.write(`\n▶ ${c.title} … `);
  try {
    const r = await generateMathItems({ streamer, verifier, config, goal, concept, count, difficulty: 2 });
    totalVerified += r.items.length;
    totalRejected += r.rejected.length;
    console.log(`${r.items.length}/${count} verified, ${r.rejected.length} rejected — ${r.model}, ${Math.round((Date.now() - t0) / 1000)}s`);
    console.log(`   types: ${r.items.map((i) => i.type).join(", ") || "—"}`);
    for (const rej of r.rejected) console.log(`   ✗ ${rej.reason.slice(0, 140)}`);
    report.push({ concept: c.title, model: r.model, verified: r.items, rejected: r.rejected });
  } catch (err) {
    console.log(`ERROR — ${(err as Error).message}`);
    report.push({ concept: c.title, error: (err as Error).message });
  }
}
await verifier.close();
const outDir = join(here, "results");
await mkdir(outDir, { recursive: true });
const out = join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${(model ?? config.models.primary).replace(/[/:]/g, "_")}.json`);
await writeFile(out, JSON.stringify(report, null, 2));
const rate = totalVerified + totalRejected ? Math.round((totalVerified / (totalVerified + totalRejected)) * 100) : 0;
console.log(`\n${totalVerified} verified, ${totalRejected} rejected (${rate}% pass). Rejected problems never reach a learner. Full results: ${out}`);
