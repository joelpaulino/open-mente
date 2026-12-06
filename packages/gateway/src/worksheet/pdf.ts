import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeMath, sheetToTypst, type Sheet } from "./typst.ts";

type Compiler = { pdf(doc: { mainFileContent: string }): Buffer; evictCache(maxAge: number): void };

/**
 * The compiler is made once (it reads the computer's fonts when it starts), and only when a PDF is
 * first asked for: if its native module can't be loaded on this computer, PDFs fail and nothing
 * else does. It is shut in an empty folder of its own: whatever a document asked to read, there
 * is nothing there (and it can't look above that folder).
 */
let compiler: Promise<Compiler> | null = null;
const theCompiler = (): Promise<Compiler> =>
  (compiler ??= import("@myriaddreamin/typst-ts-node-compiler").then(({ NodeCompiler }) => NodeCompiler.create({ workspace: mkdtempSync(join(tmpdir(), "openmente-typst-")) }) as Compiler));

/** Typeset a document of the app's own writing. (Exported for the tests of the compiler's walls.) */
export async function compileTypst(source: string): Promise<Buffer> {
  const c = await theCompiler();
  try {
    return c.pdf({ mainFileContent: source });
  } finally {
    // What one document left in the compiler's memory isn't kept for the next.
    c.evictCache(10);
  }
}

/** Whether a formula, on its own, is one the compiler takes. */
async function compiles(tex: string): Promise<boolean> {
  const converted = safeMath(tex);
  if (converted === null) return false;
  try {
    await compileTypst(`#let std = none\n$${converted}$`);
    return true;
  } catch {
    return false;
  }
}

/**
 * A worksheet's PDF (D103): typeset by the Typst compiler from the sheet's problems. A formula the
 * compiler refuses is shown as it was typed and the rest are still typeset; if the sheet still
 * doesn't compile, every formula is shown as typed, so a worksheet always comes out. `plainMath`:
 * how many formulas are shown as typed for that reason ("all" when every one is).
 */
export async function worksheetPdf(sheet: Sheet): Promise<{ pdf: Buffer; plainMath: number | "all" }> {
  const seen = new Set<string>();
  try {
    return { pdf: await compileTypst(sheetToTypst(sheet, { seenMath: seen })), plainMath: 0 };
  } catch {
    // Which formulas? Each is tried by itself; the ones refused are shown as typed.
    const bad = new Set<string>();
    for (const tex of seen) if (!(await compiles(tex))) bad.add(tex);
    if (bad.size) {
      try {
        return { pdf: await compileTypst(sheetToTypst(sheet, { badMath: bad })), plainMath: bad.size };
      } catch {
        // Below.
      }
    }
    return { pdf: await compileTypst(sheetToTypst(sheet, { mathAsText: true })), plainMath: "all" };
  }
}
