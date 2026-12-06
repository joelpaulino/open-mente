// Compiles the gateway into a single Bun executable that Tauri bundles as a sidecar.
// Tauri requires sidecar binaries to be suffixed with the Rust target triple.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(desktopDir, "..", "..");

const BUN_TARGETS = {
  "aarch64-apple-darwin": "bun-darwin-arm64",
  "x86_64-apple-darwin": "bun-darwin-x64",
  "x86_64-unknown-linux-gnu": "bun-linux-x64",
  "aarch64-unknown-linux-gnu": "bun-linux-arm64",
  "x86_64-pc-windows-msvc": "bun-windows-x64",
};

const triple =
  process.env.TAURI_TARGET_TRIPLE ??
  execFileSync("rustc", ["-vV"], { encoding: "utf8" }).match(/^host: (.+)$/m)?.[1];
const bunTarget = triple && BUN_TARGETS[triple];
if (!bunTarget) throw new Error(`Unsupported target triple: ${triple}`);

const ext = triple.includes("windows") ? ".exe" : "";
const outfile = join(desktopDir, "src-tauri", "binaries", `openmente-gateway-${triple}${ext}`);
mkdirSync(dirname(outfile), { recursive: true });

const bun = join(desktopDir, "node_modules", ".bin", process.platform === "win32" ? "bun.cmd" : "bun");
execFileSync(
  bun,
  [
    "build",
    "--compile",
    "--minify",
    `--target=${bunTarget}`,
    join(repoRoot, "packages", "gateway", "src", "main.ts"),
    // The math checker's worker is a second entrypoint; Bun embeds it in the same binary.
    join(repoRoot, "packages", "gateway", "src", "verify", "worker.ts"),
    // So is the worker that draws a worksheet's formulas (stopped when its time is up).
    join(repoRoot, "packages", "gateway", "src", "worksheet", "math-worker.ts"),
    "--outfile",
    outfile,
  ],
  { stdio: "inherit" },
);
console.log(`sidecar → ${outfile}`);
