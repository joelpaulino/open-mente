/**
 * Planner evals (DESIGN §8.5): run the real planner on each reference goal and check
 * deterministic properties of the roadmap it returns.
 *
 *   pnpm eval:planner                          # planner chain from ~/.openmente config
 *   pnpm eval:planner --model ollama/qwen3:8b  # one specific model
 *   pnpm eval:planner --only art-history-course
 *
 * Calls the configured model for real: hosted models cost money (roughly one long
 * completion per fixture, more if repairs are needed).
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigSchema, loadConfig } from "../../src/config.ts";
import { createStreamer } from "../../src/models/runtime.ts";
import { generatePlan } from "../../src/planner/planner.ts";
import type { Goal } from "../../src/state/store.ts";
import { checkPlan, type Expectations } from "./checks.ts";

interface Fixture {
  name: string;
  doc: string;
  goal: Omit<Goal, "id" | "slug" | "status" | "createdAt" | "updatedAt" | "language" | "integrity"> & { integrity?: Goal["integrity"] };
  profileWeeklyHours: number;
  today: string;
  source?: { kind: string; title: string; text: string };
  expect: Expectations;
}

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const base = await loadConfig();
const model = flag("--model");
const config = model ? ConfigSchema.parse({ ...base, models: { ...base.models, primary: model, fallbacks: [], roles: {} } }) : base;
if (!config.models.primary) {
  console.error("No model configured. Run onboarding in the app, or pass --model provider/model.");
  process.exit(2);
}

const only = flag("--only");
const files = (await readdir(join(here, "fixtures"))).filter((f) => f.endsWith(".json")).sort();
const streamer = createStreamer();
const report: unknown[] = [];
let hardFailures = 0;

for (const file of files) {
  const fx = JSON.parse(await readFile(join(here, "fixtures", file), "utf8")) as Fixture;
  if (only && fx.name !== only) continue;
  const goal: Goal = {
    id: fx.name,
    slug: fx.name,
    status: "active",
    createdAt: fx.today,
    updatedAt: fx.today,
    language: "en",
    integrity: fx.goal.integrity ?? "feedback",
    ...fx.goal,
    why: fx.goal.why ?? null,
    deadline: fx.goal.deadline ?? null,
    selfEstimate: fx.goal.selfEstimate ?? null,
    selfEstimateNote: fx.goal.selfEstimateNote ?? null,
    targetNote: fx.goal.targetNote ?? null,
  };
  const profile = { name: null, language: "en", timezone: "UTC", slots: [{ weekday: 1, start: "18:00", minutes: Math.round(fx.profileWeeklyHours * 60) }] };
  const started = Date.now();
  process.stdout.write(`\n▶ ${fx.name} … `);
  try {
    const result = await generatePlan({
      streamer,
      config,
      goal,
      profile,
      sources: fx.source ? [fx.source] : [],
      today: new Date(`${fx.today}T12:00:00Z`),
      onProgress: (p) => p.stage === "repairing" && process.stdout.write(`repair ${p.attempt} … `),
    });
    const secs = ((Date.now() - started) / 1000).toFixed(0);
    const checks = checkPlan(result, fx.expect);
    const failedHard = checks.filter((c) => c.hard && !c.pass);
    hardFailures += failedHard.length;
    console.log(
      `${failedHard.length ? "FAIL" : "PASS"} — ${result.model}, ${secs}s, ${result.attempts} attempt(s), ` +
        `${result.draft.concepts.length} concepts / ${result.draft.milestones.length} milestones, ` +
        `${result.timeFit.totalHours} h (${result.timeFit.fit})`,
    );
    for (const c of checks) console.log(`   ${c.pass ? "✓" : c.hard ? "✗" : "△"} ${c.name}${c.detail ? `  (${c.detail})` : ""}`);
    report.push({ fixture: fx.name, model: result.model, seconds: Number(secs), attempts: result.attempts, checks, timeFit: result.timeFit, draft: result.draft });
  } catch (err) {
    hardFailures++;
    console.log(`ERROR — ${(err as Error).message}`);
    report.push({ fixture: fx.name, error: (err as Error).message, problems: (err as { problems?: string[] }).problems ?? [] });
  }
}

const outDir = join(here, "results");
await mkdir(outDir, { recursive: true });
const out = join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${(model ?? config.models.primary).replace(/[/:]/g, "_")}.json`);
await writeFile(out, JSON.stringify(report, null, 2));
console.log(`\n${hardFailures === 0 ? "All hard checks passed." : `${hardFailures} hard check(s) failed.`} Full results: ${out}`);
process.exit(hardFailures === 0 ? 0 : 1);
