// Stages Pyodide (Python in WebAssembly) and the SymPy wheels as app resources, so the math
// checker works offline from the first launch. Wheels are verified against pyodide-lock.json.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const gatewayDir = join(desktopDir, "..", "..", "packages", "gateway");
const require = createRequire(join(gatewayDir, "package.json"));
const pyodideDir = dirname(require.resolve("pyodide/package.json"));
const out = join(desktopDir, "src-tauri", "pyodide");
mkdirSync(out, { recursive: true });

const CORE = ["pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json", "pyodide.mjs"];
for (const f of CORE) copyFileSync(join(pyodideDir, f), join(out, f));

const lock = JSON.parse(readFileSync(join(pyodideDir, "pyodide-lock.json"), "utf8"));
const version = JSON.parse(readFileSync(join(pyodideDir, "package.json"), "utf8")).version;
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

for (const name of ["sympy", "mpmath"]) {
  const pkg = lock.packages[name];
  const dest = join(out, pkg.file_name);
  if (existsSync(dest) && sha256(readFileSync(dest)) === pkg.sha256) continue;
  const url = `https://cdn.jsdelivr.net/pyodide/v${version}/full/${pkg.file_name}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (sha256(buf) !== pkg.sha256) throw new Error(`Checksum mismatch for ${pkg.file_name}`);
  writeFileSync(dest, buf);
  console.log(`fetched ${pkg.file_name}`);
}
console.log(`pyodide ${version} → ${out}`);
