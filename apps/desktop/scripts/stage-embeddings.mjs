// Stages the search model (multilingual-e5-small, quantized) and the ONNX WebAssembly runtime as app
// resources, so search by meaning works offline from the first launch and nothing is downloaded on
// the learner's computer. Model files are pinned to a revision and verified by checksum.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MODEL_FILES, modelUrl } from "../../../packages/gateway/src/search/embedder.ts";

const desktopDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const gatewayDir = join(desktopDir, "..", "..", "packages", "gateway");
const require = createRequire(join(gatewayDir, "package.json"));
const out = join(desktopDir, "src-tauri", "embeddings");
mkdirSync(out, { recursive: true });

// The packaged gateway can't load the runtime from inside itself: it reads these from the folder.
const ortDist = dirname(require.resolve("onnxruntime-web")); // its main file is in dist/, next to the .wasm
for (const f of ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]) copyFileSync(join(ortDist, f), join(out, f));

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
for (const f of MODEL_FILES) {
  const dest = join(out, f.name);
  if (existsSync(dest) && sha256(readFileSync(dest)) === f.sha256) continue;
  const res = await fetch(modelUrl(f.path));
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${modelUrl(f.path)}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (sha256(buf) !== f.sha256) throw new Error(`Checksum mismatch for ${f.name}`);
  writeFileSync(`${dest}.part`, buf);
  renameSync(`${dest}.part`, dest);
  console.log(`fetched ${f.name} (${(buf.length / 1e6).toFixed(1)} MB)`);
}
console.log(`search model → ${out}`);
