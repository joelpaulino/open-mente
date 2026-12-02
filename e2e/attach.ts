/**
 * Attach an e2e run's screenshots to a pull request.
 *
 *   pnpm pr:screenshots --pr 12                 # latest run in e2e/results/
 *   pnpm pr:screenshots --pr 12 --run e2e/results/<run>
 *   pnpm pr:screenshots --pr 12 --only 03b,08a      # only shots whose names contain one of these
 *
 * Attach only the screenshots that show the PR's change (--only), not the whole run.
 *
 * Images are committed to the `pr-assets` branch (images only; never merged) under
 * pr-<n>/<run>/, and the PR description gets a "Screenshots" section between markers, so
 * re-running replaces it. Screenshots come from the e2e's throwaway home: test data only.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const pr = Number(flag("--pr"));
if (!Number.isInteger(pr) || pr <= 0) {
  console.error("Usage: pnpm pr:screenshots --pr <number> [--only <name part>[,<name part>…]] [--run <results dir>]");
  process.exit(2);
}
const results = join(root, "e2e", "results");
const run =
  flag("--run") ??
  join(
    results,
    readdirSync(results)
      .filter((d) => statSync(join(results, d)).isDirectory())
      .sort()
      .at(-1)!,
  );
if (args.includes("--only") && !flag("--only")) {
  console.error("--only needs a value, e.g. --only 12-start-over,08a3");
  process.exit(2);
}
const only = (flag("--only") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const pngs = readdirSync(run)
  .filter((f) => f.endsWith(".png") && !f.startsWith("zz-"))
  .filter((f) => only.length === 0 || only.some((part) => f.includes(part)))
  .sort();
if (!pngs.length) throw new Error(`No screenshots in ${run}${only.length ? ` matching ${only.join(", ")}` : ""}`);

const git = (...a: string[]) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
const repo = execFileSync("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], { cwd: root, encoding: "utf8" }).trim();
const runId = basename(run);
const wt = mkdtempSync(join(tmpdir(), "om-pr-assets-"));
rmSync(wt, { recursive: true, force: true });

try {
  const exists = git("ls-remote", "--heads", "origin", "pr-assets") !== "";
  if (exists) {
    git("fetch", "-q", "origin", "pr-assets");
    git("worktree", "add", "-q", "-B", "pr-assets", wt, "origin/pr-assets");
  } else {
    git("worktree", "add", "-q", "--orphan", "-b", "pr-assets", wt);
  }
  const dest = join(wt, `pr-${pr}`, runId);
  for (const f of pngs) cpSync(join(run, f), join(dest, f));
  const g = (...a: string[]) => execFileSync("git", a, { cwd: wt, encoding: "utf8" }).trim();
  g("add", ".");
  // The same shots may already be there (a re-run after editing the PR text): then there's nothing to commit.
  if (g("status", "--porcelain")) {
    g("commit", "-q", "-m", `Screenshots for #${pr} (${runId})`);
    g("push", "-q", "origin", "pr-assets");
  }
} finally {
  try {
    git("worktree", "remove", "--force", wt);
  } catch {
    /* already gone */
  }
}

const caption = (f: string) =>
  f
    .replace(/\.png$/, "")
    .replace(/^\d+-/, "")
    .replace(/-/g, " ")
    .replace(/^./, (c) => c.toUpperCase());
const base = `https://raw.githubusercontent.com/${repo}/pr-assets/pr-${pr}/${runId}`;
const section = [
  "<!-- screenshots:start -->",
  "## Screenshots",
  `_From \`pnpm e2e\` run \`${runId}\` (headless Chrome, test data only)._`,
  "",
  ...pngs.map((f) => `**${caption(f)}**\n\n<img src="${base}/${f}" width="720" alt="${caption(f)}">\n`),
  "<!-- screenshots:end -->",
].join("\n");

const body = execFileSync("gh", ["pr", "view", String(pr), "--json", "body", "-q", ".body"], { cwd: root, encoding: "utf8" });
const marked = /<!-- screenshots:start -->[\s\S]*<!-- screenshots:end -->/;
const next = marked.test(body) ? body.replace(marked, section) : `${body.trimEnd()}\n\n${section}\n`;
// REST, not `gh pr edit` (which hits a Projects-classic GraphQL error on this repo).
execFileSync("gh", ["api", "-X", "PATCH", `repos/${repo}/pulls/${pr}`, "-f", `body=${next}`, "--silent"], { cwd: root });
console.log(`Attached ${pngs.length} screenshots to #${pr}: https://github.com/${repo}/pull/${pr}`);
