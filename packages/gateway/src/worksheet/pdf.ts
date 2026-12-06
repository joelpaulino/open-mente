import { NodeCompiler } from "@myriaddreamin/typst-ts-node-compiler";
import { sheetToTypst, type Sheet } from "./typst.ts";

/** The compiler is made once: it reads the computer's fonts when it starts. */
let compiler: NodeCompiler | null = null;

function compile(source: string): Buffer {
  compiler ??= NodeCompiler.create();
  try {
    return compiler.pdf({ mainFileContent: source });
  } finally {
    // What one document left in the compiler's memory isn't kept for the next.
    compiler.evictCache(10);
  }
}

/**
 * A worksheet's PDF (D103): typeset by the Typst compiler from the sheet's problems. If a formula
 * converts to something the compiler refuses, the sheet is made again with formulas shown as they
 * were typed, so a worksheet always comes out. `plainMath` says that happened.
 */
export function worksheetPdf(sheet: Sheet): { pdf: Buffer; plainMath: boolean } {
  try {
    return { pdf: compile(sheetToTypst(sheet)), plainMath: false };
  } catch {
    return { pdf: compile(sheetToTypst(sheet, { mathAsText: true })), plainMath: true };
  }
}
