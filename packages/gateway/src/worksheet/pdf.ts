import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drawAll, type DrawMath, type DrawnMath, type MathRequest } from "./math.ts";
import { sheetToTypst, type Sheet } from "./typst.ts";

type Compiler = { pdf(doc: { mainFileContent: string }): Buffer; evictCache(maxAge: number): void };

/**
 * The compiler is made once (it reads the computer's fonts when it starts), and only when a PDF is
 * first asked for: if its native module can't be loaded on this computer, PDFs fail and nothing
 * else does. It is shut in an empty folder of its own: whatever a document asked to read, there
 * is nothing there (and it can't look above that folder). The documents it is given hold a
 * model's words only as string values (`typst.ts`), so this wall is a second one, not the first.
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

const keyOf = (tex: string, display: boolean): string => `${display ? "D" : "I"}${tex}`;

/**
 * A worksheet's PDF (D103): typeset by the Typst compiler from the sheet's problems, with each
 * formula drawn first (in a worker with a time limit, `math.ts`) and placed as a picture. A formula
 * that couldn't be drawn, or wasn't reached in time, is shown as it was typed. If the sheet doesn't
 * compile with its drawings, it is made again with every formula as typed, so a worksheet always
 * comes out. `plainMath` says that happened.
 */
export async function worksheetPdf(sheet: Sheet, draw: (requests: readonly MathRequest[]) => Promise<(DrawnMath | null)[]> = drawAll): Promise<{ pdf: Buffer; plainMath: boolean }> {
  // Once through to see which formulas the sheet holds, then they are drawn together, then the sheet is written with them.
  const asked: MathRequest[] = [];
  const index = new Map<string, number>();
  const collect: DrawMath = (tex, display) => {
    const key = keyOf(tex, display);
    if (!index.has(key)) index.set(key, asked.push({ tex, display }) - 1);
    return null;
  };
  sheetToTypst(sheet, { draw: collect });
  const drawn = await draw(asked);
  const lookup: DrawMath = (tex, display) => drawn[index.get(keyOf(tex, display)) ?? -1] ?? null;
  try {
    return { pdf: await compileTypst(sheetToTypst(sheet, { draw: lookup })), plainMath: false };
  } catch {
    return { pdf: await compileTypst(sheetToTypst(sheet)), plainMath: true };
  }
}
