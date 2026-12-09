import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { loadConfig, openmenteHome } from "../config.ts";
import { mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bandOf, gradeLabel } from "../learner/band.ts";
import { worksheetPdf } from "../worksheet/pdf.ts";
import type { Sheet } from "../worksheet/typst.ts";
import { goalDir } from "../workspace/write.ts";
import { displayPath, revealInFileManager } from "./learner.ts";
import { sourceTextsFor } from "../library/library.ts";
import { ModelCallError } from "../models/runtime.ts";
import { generateItems } from "../packs/generate.ts";
import { packFor, practicePack } from "../packs/registry.ts";
import type { BaseItem, PackContext } from "../packs/types.ts";
import { StateError, type Store, type WorksheetRow } from "../state/store.ts";
import { estimateWorksheet, quickEstimate } from "../usage/features.ts";
import { VerifierError } from "../verify/verifier.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { publicItem, type PracticeDeps } from "./practice.ts";
import { friendlyModelError } from "./setup.ts";

/** How many problems a worksheet may have, and over how many concepts. */
export const WORKSHEET_MAX = 20;
export const WORKSHEET_CONCEPTS_MAX = 6;
/** How many problems a writer is asked for in one go. */
const WRITE_AT_ONCE = 8;

const MakeSchema = z.strictObject({
  conceptIds: z.array(z.string().min(1).max(64)).min(1).max(WORKSHEET_CONCEPTS_MAX),
  count: z.number().int().min(3).max(WORKSHEET_MAX).default(10),
  title: z.string().trim().max(120).optional().nullable(),
  /** How the problems should be worded (WS8): names, places, what the learners know. */
  wording: z.string().trim().max(500).optional().nullable(),
});

const MarksSchema = z.strictObject({
  marks: z.array(z.strictObject({ itemId: z.string().min(1).max(64), mark: z.enum(["right", "partly", "wrong"]) })).min(1).max(WORKSHEET_MAX),
});

function toHttp(err: unknown): never {
  if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : 409, err.code, err.message);
  throw err;
}

/** What the page shows of a worksheet: its problems as the practice page shows them (answers only once attempted), and how far it is done. */
function view(store: Store, w: WorksheetRow) {
  const goal = store.getGoal(w.goalId);
  const rows = w.itemIds.map((id) => store.item(id));
  const titles = new Map(store.concepts(goal.id).map((c) => [c.id, c.title]));
  const first = rows.map((r) => r.attempts[0]);
  return {
    id: w.id,
    code: w.code,
    title: w.title,
    /** How many problems were asked for, when the checker let fewer through. */
    ...(w.asked && w.asked > w.itemIds.length ? { asked: w.asked } : {}),
    createdAt: w.createdAt,
    goal: { slug: goal.slug, statement: goal.statement },
    // The age band the page is laid out for (D101): the goal's grade as it is now.
    band: bandOf(goal.audienceGrade)?.id ?? null,
    concepts: [...new Set(rows.map((r) => r.conceptId))].map((id) => ({ id, title: titles.get(id) ?? "" })),
    items: rows.map((r) => ({ ...publicItem(r), concept: titles.get(r.conceptId) ?? "" })),
    // By first answers: the ones that count. A solution looked at before answering counts as not right.
    result: { problems: rows.length, answered: first.filter(Boolean).length, right: first.filter((a) => a?.kind === "answer" && a.correct).length },
  };
}

/** Kinds of problem answered in writing and graded against a rubric: their key is the model answer. */
const WRITTEN = new Set(["short", "essay", "revise", "analysis", "task"]);

/** The worksheet as it goes on paper: each problem as the learner is shown it (never its answer), and the answers for the key. */
function sheetOf(store: Store, w: WorksheetRow): Sheet {
  const goal = store.getGoal(w.goalId);
  const items = w.itemIds.map((id) => {
    const row = store.item(id);
    const pack = practicePack(row.pack);
    if (!pack) return { type: row.type, prompt: String((row.body as BaseItem).prompt ?? ""), key: "" };
    const item = pack.schema.parse(row.body);
    const shown = pack.publicView(item) as { type: string; prompt: string; options?: string[]; events?: string[]; starter?: string; passage?: string; reactants?: string[]; products?: string[]; minWords?: number; maxWords?: number };
    const reveal = pack.revealView(item) as { correctIndex?: number };
    // A question about a picture: the picture is in the app (the PDF has text and math only).
    const about = row.type === "identify" || row.type === "analysis" ? "\n\n*The picture for this question is on the worksheet's page in the app.*" : "";
    return {
      type: shown.type,
      prompt: `${shown.prompt}${about}`,
      options: shown.options,
      events: shown.events,
      starter: shown.starter,
      passage: shown.passage,
      reactants: shown.reactants,
      products: shown.products,
      minWords: shown.minWords,
      maxWords: shown.maxWords,
      // Multiple choice: which option. Written work: the model answer alone (what a grader is given also repeats the passage). Else what is checked against.
      key: shown.type === "choice" && typeof reveal.correctIndex === "number" ? String(reveal.correctIndex) : WRITTEN.has(shown.type) ? item.solution : pack.expectedText(item),
    };
  });
  return { title: w.title, code: w.code, gradeLabel: goal.audienceGrade ? gradeLabel(goal.audienceGrade) : null, band: bandOf(goal.audienceGrade)?.id ?? null, language: goal.language, items };
}

/** `count` problems over the concepts, as evenly as they go: the first concepts get the extra ones. */
export function shareOut(count: number, concepts: number): number[] {
  return Array.from({ length: concepts }, (_, i) => Math.floor(count / concepts) + (i < count % concepts ? 1 : 0));
}

/** `/api/goals/:slug/worksheets[...]` and `/api/worksheets/:id`. Returns false if the route isn't ours. */
export async function handleWorksheets(deps: PracticeDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const ofGoal = /^\/api\/goals\/([A-Za-z0-9-]+)\/worksheets(\/estimate)?$/.exec(path);
  const one = /^\/api\/worksheets\/([A-Za-z0-9-]+)$/.exec(path);
  const pdf = /^\/api\/worksheets\/([A-Za-z0-9-]+)\/pdf$/.exec(path);
  const marks = /^\/api\/worksheets\/([A-Za-z0-9-]+)\/marks$/.exec(path);
  if (!ofGoal && !one && !pdf && !marks) return false;
  const store: Store | undefined = deps.store;
  if (!store) throw new HttpError(503, "state_unavailable", "Learner state isn't available.");
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";

  // Results from paper (WS3): the worksheet was done on paper and marked by hand; each mark is recorded as that
  // problem's answer (right 100%, partly 50%, wrong 0%) and counts as an answer checked by code does, labelled
  // "marked by hand". Only a problem not answered yet takes a mark: the first answer is the one that counts.
  // No model is called.
  if (marks) {
    if (method !== "POST") return false;
    const body = MarksSchema.parse(await readJsonBody(req));
    try {
      const w = store.worksheet(marks[1]!);
      const onSheet = new Set(w.itemIds);
      const stray = body.marks.find((m) => !onSheet.has(m.itemId));
      if (stray) throw new HttpError(404, "not_found", "A problem of these results isn't on this worksheet.");
      let recorded = 0;
      let skipped = 0;
      store.db.tx(() => {
        for (const m of new Map(body.marks.map((x) => [x.itemId, x])).values()) {
          const item = store.item(m.itemId);
          if (item.examOpen) throw new HttpError(409, "conflict", "A problem of an exam that is open can't be marked by hand.");
          if (item.attempts.length > 0) {
            skipped++;
            continue;
          }
          const score = m.mark === "right" ? 1 : m.mark === "partly" ? 0.5 : 0;
          store.recordAttempt(m.itemId, { kind: "answer", response: null, score, correct: m.mark === "right", feedback: `Marked by hand from paper: ${m.mark === "right" ? "right" : m.mark === "partly" ? "partly right" : "not right"}.`, grader: "deterministic", byHand: true });
          recorded++;
        }
        if (recorded) store.addJournal(w.goalId, "practice", `Worksheet "${w.title}": ${recorded} result${recorded === 1 ? "" : "s"} entered from paper (marked by hand).`);
      });
      await writeGoalWorkspace(store, home, w.goalId);
      sendJson(res, 200, { worksheet: view(store, store.worksheet(w.id)), recorded, skipped });
    } catch (err) {
      toHttp(err);
    }
    return true;
  }

  // The worksheet as a PDF (WS2): typeset by the gateway, never printed from the window. GET: the file itself.
  // POST: saved in the goal's folder, under worksheets/, and that folder shown in the file manager (a download
  // from the app's own window has nowhere to go). No model is called.
  if (pdf) {
    if (method !== "GET" && method !== "POST") return false;
    let w: WorksheetRow;
    try {
      w = store.worksheet(pdf[1]!);
    } catch (err) {
      toHttp(err);
    }
    let goal;
    let sheet: Sheet;
    try {
      goal = store.getGoal(w.goalId);
      sheet = sheetOf(store, w);
    } catch (err) {
      toHttp(err);
    }
    let made: Awaited<ReturnType<typeof worksheetPdf>>;
    try {
      made = await worksheetPdf(sheet);
    } catch (err) {
      console.error("[gateway] worksheet PDF failed", err);
      throw new HttpError(500, "pdf_failed", "The PDF couldn't be made.");
    }
    // Letters and digits of the title (a title in another script has none: then it is just "worksheet"), and the sheet's code.
    const stem = w.title.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase().slice(0, 60);
    const name = `${stem || "worksheet"}-${w.code}.pdf`;
    if (method === "GET") {
      res.writeHead(200, { "content-type": "application/pdf", "content-length": made.pdf.length, "content-disposition": `inline; filename="${name}"`, "cache-control": "no-store" });
      res.end(made.pdf);
      return true;
    }
    await readJsonBody(req);
    const dir = join(goalDir(home, goal.slug), "worksheets");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(join(dir, name), made.pdf, { mode: 0o600 });
    // Best effort: the file is saved whether or not the folder could be shown.
    const shown = await (deps.reveal ?? revealInFileManager)(dir).then(() => true, () => false);
    sendJson(res, 200, { file: name, folder: displayPath(dir), shown, plainMath: made.plainMath });
    return true;
  }

  if (one) {
    try {
      const w = store.worksheet(one[1]!);
      if (method === "GET") {
        sendJson(res, 200, { worksheet: view(store, w) });
        return true;
      }
      if (method === "DELETE") {
        store.deleteWorksheet(w.id);
        // Its PDFs go too (WS7): each saved one is named "<title>-<code>.pdf" in the goal's worksheets folder.
        const dir = join(goalDir(home, store.getGoal(w.goalId).slug), "worksheets");
        const saved = await readdir(dir).catch(() => [] as string[]);
        await Promise.all(saved.filter((f) => f.endsWith(`-${w.code}.pdf`)).map((f) => unlink(join(dir, f)).catch(() => {})));
        await writeGoalWorkspace(store, home, w.goalId);
        sendJson(res, 200, { ok: true });
        return true;
      }
    } catch (err) {
      toHttp(err);
    }
    return false;
  }

  let goal;
  try {
    goal = store.getGoal(ofGoal![1]!);
  } catch (err) {
    toHttp(err);
  }

  // GET …/worksheets/estimate?concepts=N&count=M — what making one would take (shown on its button, D56).
  if (ofGoal![2]) {
    if (method !== "GET") return false;
    const query = new URL(req.url ?? "", "http://x").searchParams;
    const concepts = Math.min(WORKSHEET_CONCEPTS_MAX, Math.max(1, Number(query.get("concepts")) || 1));
    const count = Math.min(WORKSHEET_MAX, Math.max(concepts, Number(query.get("count")) || 10));
    // How many times a writer is asked: each concept's share, a few at a time.
    const writes = shareOut(count, concepts).reduce((n, share) => n + Math.ceil(share / WRITE_AT_ONCE), 0);
    const estimate = await quickEstimate(async () => {
      const config = await loadConfig(home);
      return config.models.primary ? estimateWorksheet({ db: store.db, config, openrouter: deps.openrouterPrices }, writes) : null;
    });
    sendJson(res, 200, { estimate });
    return true;
  }

  if (method === "GET") {
    sendJson(res, 200, { worksheets: store.worksheets(goal.id) });
    return true;
  }
  if (method !== "POST") return false;

  const body = MakeSchema.parse(await readJsonBody(req));
  // Concepts of this goal that have practice of their own (not studied elsewhere, not a topic with its own roadmap).
  const all = new Map(store.concepts(goal.id).map((c) => [c.id, c]));
  const picked = [...new Set(body.conceptIds)].map((id) => all.get(id));
  if (picked.some((c) => !c)) throw new HttpError(404, "not_found", "A concept of this worksheet isn't in this goal.");
  const concepts = picked.map((c) => c!);
  // Each concept chosen gets at least one problem.
  if (body.count < concepts.length) throw new HttpError(400, "invalid", `Ask for at least ${concepts.length} problems: one for each concept.`);
  for (const c of concepts) {
    if (c.subgoal || c.sameAs || c.big) throw new HttpError(409, "elsewhere", `"${c.title}" is studied on its own roadmap or in another goal: make its worksheet there.`);
    const pack = packFor(c);
    if (!pack) throw new HttpError(409, "pack_unsupported", `Practice for "${c.title}" isn't available yet, so it can't be on a worksheet.`);
    if (pack.needsVerifier && !deps.verifier) throw new HttpError(503, "verifier", "The checker isn't available.");
  }
  const config = await loadConfig(home);
  if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");

  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  try {
    const shares = shareOut(body.count, concepts.length);
    // Kept here until every concept is written: nothing is stored unless the whole worksheet is made, so cancelling,
    // or a failure part-way, leaves no stray problems behind.
    const made: { conceptId: string; pack: string; item: BaseItem; model: string | null }[] = [];
    let rejected = 0;
    for (const [i, concept] of concepts.entries()) {
      send("progress", { stage: "concept", concept: concept.title, done: i, total: concepts.length });
      const pack = packFor(concept)!;
      const ctx: PackContext = { streamer: deps.streamer, config, verifier: deps.verifier, art: deps.art, goal, signal: abort.signal, sourceTexts: sourceTextsFor(store, concept.id) };
      // New problems, not ones already made for this concept (in practice, a lesson or another worksheet).
      const avoid = store.items(concept.id).map((r) => String((r.body as BaseItem).prompt ?? ""));
      // A concept's share is written a few at a time (a writer is asked for half as many again, and a reply holds 20 at most).
      for (let left = shares[i]!; left > 0 && !abort.signal.aborted; ) {
        const want = Math.min(WRITE_AT_ONCE, left);
        const result = await generateItems(pack, ctx, { concept, count: want, difficulty: 2, avoid, ...(body.wording ? { wording: body.wording } : {}), onProgress: (p) => send("progress", { ...p, concept: concept.title }) });
        rejected += result.rejected.length;
        for (const item of result.items) {
          made.push({ conceptId: concept.id, pack: pack.id, item, model: result.model });
          avoid.push(item.prompt);
        }
        // The checker let none through this time: more of the same would cost the same and likely end the same.
        if (result.items.length === 0) break;
        left -= result.items.length;
      }
    }
    if (abort.signal.aborted) {
      // Asked for and then left: nothing was stored.
    } else if (made.length === 0) {
      send("error", { message: "No problems could be made for this worksheet just now. Try again." });
    } else {
      const title = body.title?.trim() || (concepts.length === 1 ? concepts[0]!.title : `${concepts[0]!.title} and ${concepts.length - 1} more`);
      const w = store.db.tx(() => store.createWorksheet(goal.id, title, made.map((m) => store.addItem(m.conceptId, m.pack, m.item.type, m.item, m.item.difficulty, m.model)), body.count));
      await writeGoalWorkspace(store, home, goal.id);
      // Fewer than asked for is said on the worksheet, not hidden: the checker rejected the rest.
      send("done", { worksheet: view(store, w), asked: body.count, rejected });
    }
  } catch (err) {
    if (err instanceof ModelCallError) send("error", { message: friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") });
    else if (err instanceof VerifierError) send("error", { message: `The checker had a problem: ${err.message}` });
    else if (!abort.signal.aborted) {
      console.error("[gateway] worksheet generation failed", err);
      send("error", { message: "Couldn't make the worksheet." });
    }
  }
  res.end();
  return true;
}
