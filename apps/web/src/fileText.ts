/**
 * Reading a document the learner picks (a syllabus, notes, a chapter) into text, in the browser:
 * the gateway and the planner keep receiving text exactly as when it's pasted. PDFs are read with
 * pdf.js (loaded on demand, worker bundled, so it works offline); text files as they are.
 */

const MAX_BYTES = 30 * 1024 * 1024;

export const ACCEPT = ".pdf,.txt,.md,.markdown,.csv,.tex,application/pdf,text/plain,text/markdown";

export class FileTextError extends Error {}

export interface FileText {
  text: string;
  /** Characters dropped to fit the field. */
  truncated: number;
  pages?: number;
}

/** Text in reading order: words on a line joined by spaces, lines by newlines, pages by a blank line. */
async function pdfText(data: ArrayBuffer): Promise<{ text: string; pages: number }> {
  const [pdfjs, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data });
  const doc = await task.promise;
  const pages: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    let line = "";
    const lines: string[] = [];
    for (const item of content.items) {
      if (!("str" in item)) continue;
      line += item.str;
      if (item.hasEOL) {
        lines.push(line.trimEnd());
        line = "";
      } else if (item.str && !line.endsWith(" ")) line += " ";
    }
    if (line.trim()) lines.push(line.trimEnd());
    pages.push(lines.join("\n").replace(/[ \t]+\n/g, "\n").trim());
  }
  await task.destroy();
  return { text: pages.filter(Boolean).join("\n\n"), pages: doc.numPages };
}

export async function readFileText(file: File, maxChars: number): Promise<FileText> {
  if (file.size > MAX_BYTES) throw new FileTextError("That file is over 30 MB. Try a shorter one, or paste the part you need.");
  const pdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  let text: string;
  let pages: number | undefined;
  if (pdf) {
    try {
      ({ text, pages } = await pdfText(await file.arrayBuffer()));
    } catch (err) {
      if ((err as Error).name === "PasswordException") throw new FileTextError("That PDF is password-protected.");
      throw new FileTextError("That PDF couldn't be read.");
    }
    if (!text.trim()) throw new FileTextError("That PDF has no text in it: it's probably a scan. Paste the text instead.");
  } else {
    text = await file.text();
    if (/\u0000/.test(text.slice(0, 2000))) throw new FileTextError("That doesn't look like a text file. Use a PDF or a .txt file.");
  }
  text = text.replace(/\r\n?/g, "\n").trim();
  const truncated = Math.max(0, text.length - maxChars);
  return { text: truncated ? text.slice(0, maxChars) : text, truncated, ...(pages ? { pages } : {}) };
}
