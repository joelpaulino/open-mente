import { photoToGrade, PHOTO_BASE64, PHOTO_BODY, unanswered, UNANSWERED } from "./photo.ts";
import type { GradePhoto } from "../session/grading.ts";
import { sourceTextsFor } from "../library/library.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { loadConfig, openmenteHome } from "../config.ts";
import { chainFor, ModelCallError, resolveTarget, streamWithFallback, type Streamer } from "../models/runtime.ts";
import { gradeOpenAnswer, tutorSystemPrompt } from "../session/grading.ts";
import { tutorBrief } from "../standing/transcript.ts";
import { notesPrompt } from "../notes/notes.ts";
import type { Config } from "../config.ts";
import { withUsage } from "../usage/scope.ts";
import { generateItems } from "../packs/generate.ts";
import { packFor, practicePack } from "../packs/registry.ts";
import { shownInPractice } from "../packs/math/pack.ts";
import type { BaseItem, GradeResult, PackContext } from "../packs/types.ts";
import { StateError, type Goal, type ItemRow, type Store } from "../state/store.ts";
import { bandOf } from "../learner/band.ts";
import type { Verifier } from "../verify/verifier.ts";
import type { ArtLibrary } from "../art/library.ts";
import { VerifierError } from "../verify/verifier.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { friendlyModelError, type SetupDeps } from "./setup.ts";
import type { LearnerDeps } from "./learner.ts";
import { estimatePractice, quickEstimate } from "../usage/features.ts";
import type { OpenRouterPrices } from "../usage/prices.ts";

export interface PracticeDeps extends SetupDeps, LearnerDeps {
  verifier?: Verifier;
  /** Live OpenRouter prices, for estimates. */
  openrouterPrices?: OpenRouterPrices;
  art?: ArtLibrary;
}

const GenerateSchema = z.strictObject({
  count: z.number().int().min(1).max(10).default(5),
  difficulty: z.number().int().min(1).max(3).default(2),
  types: z.array(z.string().max(20)).min(1).optional(),
});
/** `working`: the steps written above the answer in math and science (PW1), kept with it; only the answer is checked. */
/** `worked`: the response is the steps and the answer together, in the check-in's box (PW2), graded by a model. */
/** `photo`: a worked answer graded from a photo of handwritten work instead (PH9); what the grader reads in it is kept as the response. */
const AttemptSchema = z.strictObject({ response: z.string().max(20_000), working: z.string().max(20_000).optional().nullable(), worked: z.boolean().optional(), photo: z.string().max(PHOTO_BASE64).optional() });
const AppealSchema = z.strictObject({ reason: z.string().trim().max(1000).optional().nullable() });

/**
 * The model for a second opinion: the first grader-chain model that didn't grade the original, so
 * it's a genuinely independent read. With only one model connected, that model grades it afresh.
 */
/** The feature an item's standing exam bills to (U2); undefined for ordinary items and per-goal assessments. */
function examFeature(store: Store, assessmentId: string | null): "standing_exam" | "original_work" | undefined {
  if (!assessmentId) return undefined;
  const exam = store.db.get<{ kind: string }>("SELECT kind FROM standing_exams WHERE id = ?", assessmentId);
  return exam ? (exam.kind === "original_work" ? "original_work" : "standing_exam") : undefined;
}

export function secondOpinionConfig(config: Config, originalModel: string | null): { config: Config; model: string | null; different: boolean } {
  const chain = chainFor(config, "grader");
  const others = chain.filter((ref) => ref !== originalModel);
  if (others.length === 0) return { config, model: chain[0] ?? null, different: false };
  // Only the other models, in order: if one fails, the fallback mustn't be the original grader.
  const [first, ...rest] = others;
  return {
    config: { ...config, models: { ...config.models, primary: first, fallbacks: rest, roles: { ...config.models.roles, grader: first } } },
    model: first!,
    different: originalModel !== null,
  };
}

/**
 * Problems answered as a lesson's check-in problem is (PW2, D110): in math and science, the steps and the answer in
 * one box, graded by a model on the working and on reaching the answer the checker proved. Those checked by code
 * from one line (a number, a formula, a quantity); not in an exam while it is open, and not for the youngest, who
 * give the answer only. A model-graded answer to one of them is always a worked answer: code grades carry no model.
 */
const WORKED_TYPES = new Set(["numeric", "expression", "quantity"]);
export function workedItem(row: Pick<ItemRow, "pack" | "type" | "examOpen">, goal: Pick<Goal, "audienceGrade">): boolean {
  return (row.pack === "math" || row.pack === "science") && WORKED_TYPES.has(row.type) && !row.examOpen && bandOf(goal.audienceGrade)?.id !== "k2";
}

/** Grade a worked answer as a lesson's check-in problem is graded: the working and the final result, held to the proved answer. */
export async function gradeWorked(deps: { streamer: Streamer; config: Config }, goal: Goal, item: { prompt: string; answer?: string; solution: string; sigFigs?: number | null }, text: string, photo?: GradePhoto): Promise<GradeResult & { transcript?: string }> {
  const g = await gradeOpenAnswer(
    deps,
    goal,
    {
      question: item.prompt,
      rubric: [
        `Sets the problem up and carries each step out correctly (one correct route, not the only one: ${item.solution.slice(0, 1500)})`,
        "Reaches the correct final result",
        // A quantity whose data sets its precision (the code check held this too).
        ...(item.sigFigs ? [`Gives the final result to ${item.sigFigs} significant figures, with its unit (another number of significant figures is not right)`] : []),
      ],
      kind: "problem",
      answer: item.answer ?? null,
      // The answer was proved by the checker when the problem was written.
      verified: !!item.answer,
    },
    text,
    [],
    photo,
  );
  return { correct: g.score >= 0.8, score: g.score, feedback: g.feedback, grader: "llm", model: g.model, ...(g.transcript !== undefined ? { transcript: g.transcript } : {}) };
}

/**
 * A concept's problems as its practice page shows them: not an open assessment's (they stay with it), not a
 * worksheet's (answered on the worksheet), nor a programming problem written for a pure-math concept (kept, not shown).
 */
export function practiceItems(store: Store, c: Parameters<typeof shownInPractice>[1] & { id: string }): ItemRow[] {
  const onSheet = store.worksheetItemIds(c.id);
  return store.items(c.id).filter((i) => !i.examOpen && !onSheet.has(i.id) && shownInPractice(i, c));
}

/** What the browser sees: the problem, and the answer/solution only once attempted or revealed. */
export function publicItem(row: ItemRow) {
  const pack = practicePack(row.pack);
  const item = (pack ? pack.schema.parse(row.body) : row.body) as BaseItem;
  // Exam rules (M6): while its assessment is open, an answered question shows only that it was recorded.
  const done = row.attempts.length > 0 && !row.examOpen;
  const first = row.attempts[0];
  return {
    id: row.id,
    pack: row.pack,
    ...(pack ? pack.publicView(item) : { type: item.type, prompt: item.prompt, hints: item.hints, difficulty: item.difficulty }),
    attempts: row.attempts.map((a) =>
      row.examOpen
        ? { kind: a.kind, response: a.response, working: a.working, correct: false, score: 0, feedback: null, model: null, ts: a.ts, appeal: null, recorded: true }
        : { kind: a.kind, response: a.response, working: a.working, correct: a.correct, score: a.score, feedback: a.feedback, model: a.model, ts: a.ts, appeal: a.appeal },
    ),
    exam: row.examOpen,
    /** Model-graded: the learner may ask for a second opinion on their latest answer. */
    // (A worked answer (PW2) is model-graded too: a number, formula or quantity graded by a model was worked.)
    appealable: !row.examOpen && (!!pack?.appealable?.(item as never) || WORKED_TYPES.has(row.type)) && !![...row.attempts].reverse().find((a) => a.kind === "answer")?.model,
    firstScore: first ? first.score : null,
    // An identify question names its artist and date, so it keeps them hidden until answered right or revealed.
    ...(done && (row.type !== "identify" || row.attempts.some((a) => a.correct || a.kind === "reveal")) ? { solution: item.solution, ...(pack ? pack.revealView(item) : {}) } : {}),
  };
}

function toHttp(err: unknown): never {
  if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : 409, err.code, err.message);
  if (err instanceof VerifierError) throw new HttpError(503, "verifier", `The checker had a problem: ${err.message}`);
  if (err instanceof ModelCallError) throw new HttpError(502, "grader", friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model"));
  throw err;
}

/** What the tutor beside a practice page or a worksheet is asked: the question, what it is about, and the conversation so far (kept by the page). */
const PracticeAskSchema = z.strictObject({
  question: z.string().trim().min(1).max(4000),
  /** A problem put to the tutor from its card, or a passage highlighted on the page. */
  quote: z.string().trim().max(6000).optional().nullable(),
  about: z.enum(["problem"]).optional(),
  /** The concept being practised, when the page is about one. */
  conceptId: z.string().max(64).optional().nullable(),
  history: z.array(z.strictObject({ role: z.enum(["user", "assistant"]), text: z.string().max(8000) })).max(10).default([]),
});

/**
 * The tutor beside practice, outside a lesson (PT2): `POST /api/goals/:slug/practice/ask`, streamed
 * as the lesson's tutor is. The same tutor (the goal, the concept, what it knows of the learner),
 * with no lesson behind it; the conversation is the page's and is not kept.
 */
async function practiceAsk(deps: PracticeDeps, store: Store, home: string, slug: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = PracticeAskSchema.parse(await readJsonBody(req, 200_000));
  let goal;
  let concept = null;
  try {
    goal = store.getGoal(slug);
    if (body.conceptId) {
      const found = store.conceptWithGoal(body.conceptId);
      if (found.goal.id !== goal.id) throw new HttpError(404, "not_found", "That concept isn't in this goal.");
      concept = found.concept;
    }
  } catch (err) {
    toHttp(err);
  }
  // A starting-point check or a checkpoint is closed-book: while one of this goal is open, this tutor waits.
  if (store.db.get("SELECT 1 AS open FROM assessments WHERE goal_id = ? AND status = 'open'", goal!.id)) throw new HttpError(409, "exam_open", "A check of this goal is open, and it is closed-book: the tutor is here again once it is finished.");
  const config = await loadConfig(home);
  if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
  const { question: asked, quote, about } = body;
  const question = quote ? `${asked}\n\n${quote.split("\n").map((l) => `> ${l}`).join("\n")}` : asked;
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  try {
    const transcript = body.history.map((m) => `${m.role === "user" ? "Learner" : "Tutor"}: ${m.text}`).join("\n\n");
    const system = [
      tutorSystemPrompt(goal!, concept?.title ?? null, null, [tutorBrief(store, goal!, concept?.id ?? null), notesPrompt(store, goal!, concept?.id ?? null)].filter(Boolean).join("\n\n") || null),
      "The learner is practising problems, outside a lesson. For a problem they are working on, give a hint or a guiding question; don't work it out for them or give its answer.",
    ].join("\n");
    const note = !quote
      ? ""
      : about === "problem"
        ? "\n\n(The lines starting with > just above are a practice problem the learner is working on and may not have answered yet; this question is about it. Help with a hint or a guiding question; don't work it out for them or give its answer.)"
        : "\n\n(The lines starting with > just above are a passage the learner highlighted on the page; this question is about it.)";
    await withUsage({ purpose: "tutor", role: "tutor", goalId: goal!.id }, () =>
      streamWithFallback(
        deps.streamer,
        chainFor(config, "tutor"),
        config,
        { systemPrompt: system, messages: [{ role: "user", content: `${transcript ? `Conversation so far:\n${transcript}\n\n` : ""}${transcript ? "Learner: " : ""}${question}${note}`, timestamp: Date.now() }] },
        (d) => send("delta", { text: d }),
        resolveTarget,
        { maxTokens: 4000, signal: abort.signal, live: true },
      ),
    );
    send("done", {});
  } catch (err) {
    const msg = err instanceof ModelCallError ? friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") : "The tutor couldn't answer.";
    if (!abort.signal.aborted) send("error", { message: msg });
  }
  res.end();
}

/** `/api/concepts/:id/practice`, `/api/items/:id/{attempt,reveal}` and `/api/goals/:slug/practice/ask`. */
export async function handlePractice(deps: PracticeDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const concept = /^\/api\/concepts\/([A-Za-z0-9-]+)\/practice$/.exec(path);
  const itemAction = /^\/api\/items\/([A-Za-z0-9-]+)\/(attempt|reveal|appeal)$/.exec(path);
  const ask = /^\/api\/goals\/([A-Za-z0-9-]+)\/practice\/ask$/.exec(path);
  if (!concept && !itemAction && !ask) return false;
  const store: Store | undefined = deps.store;
  if (!store) throw new HttpError(503, "state_unavailable", "Learner state isn't available.");
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";

  if (ask) {
    if (method !== "POST") return false;
    await practiceAsk(deps, store, home, ask[1]!, req, res);
    return true;
  }

  if (concept && method === "GET") {
    try {
      const { goal, concept: c } = store.conceptWithGoal(concept[1]!);
      // What "5 more problems" would take with the drill model (tokens; cost when priced). Never blocks the page.
      const pack = packFor(c);
      const estimate =
        pack && !(pack.needsVerifier && !deps.verifier)
          ? await quickEstimate(async () => {
              const config = await loadConfig(home);
              return config.models.primary ? estimatePractice({ db: store.db, config, openrouter: deps.openrouterPrices }) : null;
            })
          : null;
      sendJson(res, 200, {
        estimate,
        goal: { slug: goal.slug, statement: goal.statement, mode: goal.mode },
        // The age band the page is laid out for (D101): the youngest answer without the formula box (PW1).
        band: bandOf(goal.audienceGrade)?.id ?? null,
        concept: c,
        supported: !!packFor(c),
        // Skills improve gradually: show the recent scores, not just the mastery estimate.
        trend: store.evidenceTrend(c.id),
        // Assessment questions stay with their assessment while it's open.
        // (Nor a worksheet's problems: those are answered on the worksheet.)
        // (Nor a programming problem written for a pure-math concept: still kept, not shown.)
        items: practiceItems(store, c).map(publicItem),
      });
    } catch (err) {
      toHttp(err);
    }
    return true;
  }

  if (concept && method === "POST") {
    const body = GenerateSchema.parse(await readJsonBody(req));
    let ctx;
    try {
      ctx = store.conceptWithGoal(concept[1]!);
    } catch (err) {
      toHttp(err);
    }
    if (ctx.concept.subgoal) throw new HttpError(409, "has_roadmap", `"${ctx.concept.title}" has its own roadmap: practise its concepts there.`);
    if (ctx.concept.sameAs) throw new HttpError(409, "elsewhere", `"${ctx.concept.title}" is studied in another goal, as "${ctx.concept.sameAs.title}": practise it there.`);
    if (ctx.concept.big) throw new HttpError(409, "big_topic", `"${ctx.concept.title}" is a big topic: plan its roadmap first, or choose to study it as one concept.`);
    const pack = packFor(ctx.concept);
    if (!pack) throw new HttpError(409, "pack_unsupported", `Practice for ${ctx.concept.pack} concepts isn't available yet.`);
    if (pack.needsVerifier && !deps.verifier) throw new HttpError(503, "verifier", "The checker isn't available.");
    const config = await loadConfig(home);
    if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");

    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    try {
      const packCtx: PackContext = { streamer: deps.streamer, config, verifier: deps.verifier, art: deps.art, goal: ctx.goal, signal: abort.signal, sourceTexts: sourceTextsFor(store, ctx.concept.id) };
      const existing = store.items(ctx.concept.id).map((r) => String((r.body as BaseItem).prompt ?? ""));
      const result = await generateItems(pack, packCtx, {
        concept: ctx.concept,
        count: body.count,
        difficulty: body.difficulty,
        ...(body.types ? { types: body.types } : {}),
        avoid: existing,
        onProgress: (p) => send("progress", p),
      });
      const ids = result.items.map((item) => store.addItem(ctx.concept.id, pack.id, item.type, item, item.difficulty, result.model));
      store.addJournal(
        ctx.goal.id,
        "practice",
        `${ids.length} practice problem${ids.length === 1 ? "" : "s"} for "${ctx.concept.title}" (${result.rejected.length} rejected by the checker).`,
      );
      send("done", { items: ids.map((id) => publicItem(store.item(id))), rejected: result.rejected.length, model: result.model });
    } catch (err) {
      if (err instanceof ModelCallError) send("error", { message: friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") });
      else if (err instanceof VerifierError) send("error", { message: `The checker had a problem: ${err.message}` });
      else if (!abort.signal.aborted) {
        console.error("[gateway] practice generation failed", err);
        send("error", { message: "Couldn't make practice problems." });
      }
    }
    res.end();
    return true;
  }

  // POST /api/items/:id/appeal — "This grade looks wrong": a second model grades the latest answer afresh.
  if (itemAction?.[2] === "appeal" && method === "POST") {
    try {
      const { reason } = AppealSchema.parse(await readJsonBody(req));
      const row = store.item(itemAction[1]!);
      if (row.examOpen) throw new HttpError(409, "exam", "Second opinions are available after the assessment is finished.");
      const pack = practicePack(row.pack);
      const item = pack?.schema.parse(row.body);
      const workedAnswer = WORKED_TYPES.has(row.type);
      if (!pack || !item || !(pack.appealable?.(item) || workedAnswer)) throw new HttpError(409, "not_appealable", "This answer was graded by code, so there's no second opinion to ask for.");
      const attempt = [...row.attempts].reverse().find((a) => a.kind === "answer" && a.response !== null);
      if (!attempt) throw new HttpError(409, "no_answer", "Answer the question first.");
      if (!attempt.model) throw new HttpError(409, "not_appealable", "This answer wasn't graded by a model, so there's no second opinion to ask for.");
      if (attempt.appeal) throw new HttpError(409, "conflict", "This answer already has a second opinion.");
      const { goal } = store.conceptWithGoal(row.conceptId);
      const second = secondOpinionConfig(await loadConfig(home), attempt.model);
      if (!second.model) throw new HttpError(409, "no_model", "Connect a model first.");
      // A second opinion on an answer given in a standing exam belongs to the exam's cost (U2).
      const appealFeature = row.attempts[0]?.id === attempt.id ? examFeature(store, row.assessmentId) : undefined;
      const g = await withUsage({ goalId: goal.id, ...(appealFeature ? { feature: appealFeature } : {}) }, () =>
        workedAnswer
          ? gradeWorked({ streamer: deps.streamer, config: second.config }, goal, item as { prompt: string; answer?: string; solution: string; sigFigs?: number | null }, attempt.response!)
          : pack.grade(item, attempt.response!, { streamer: deps.streamer, config: second.config, verifier: deps.verifier, goal }),
      );
      const { mastery } = store.appealAttempt(row.id, attempt.id, {
        reason: reason ?? null,
        score: g.score,
        correct: g.correct,
        feedback: g.feedback,
        model: g.model ?? second.model,
      });
      store.addJournal(goal.id, "practice", `Second opinion on a graded answer: ${Math.round(attempt.score * 100)}% → ${Math.round(g.score * 100)}%${reason ? ` (learner: ${reason.slice(0, 200)})` : ""}.`);
      await writeGoalWorkspace(store, home, goal.id);
      // Who actually graded it: a fallback could have landed back on the original model.
      sendJson(res, 200, { ...g, originalScore: attempt.score, differentModel: !!g.model && g.model !== attempt.model, mastery, item: publicItem(store.item(row.id)) });
    } catch (err) {
      toHttp(err);
    }
    return true;
  }

  if (itemAction && method === "POST") {
    try {
      const row = store.item(itemAction[1]!);
      const pack = practicePack(row.pack);
      if (!pack) throw new HttpError(409, "pack_unsupported", "This problem can't be graded.");
      const item = pack.schema.parse(row.body);
      const { goal } = store.conceptWithGoal(row.conceptId);
      const reveal = itemAction[2] === "reveal";
      if (row.examOpen) {
        if (reveal) throw new HttpError(409, "exam", "Solutions show after you finish.");
        if (store.db.get("SELECT 1 FROM standing_exams WHERE id = ? AND status = 'grading'", row.assessmentId)) {
          throw new HttpError(409, "exam", "This exam is finished and being scored.");
        }
        if (row.attempts.some((a) => a.kind === "answer")) throw new HttpError(409, "exam", "You've already answered this one.");
      }
      const body = await readJsonBody(req, PHOTO_BODY);
      let response: string | null = null;
      let working: string | null = null;
      let feedback: GradeResult;
      if (reveal) {
        // Looking at the solution before answering counts as not knowing it (first time only).
        feedback = { correct: false, score: 0, feedback: "Solution shown.", grader: "deterministic" };
      } else {
        const parsed = AttemptSchema.parse(body);
        response = parsed.response;
        working = parsed.working?.trim() ? parsed.working : null;
        // Steps and answer in one box (PW2): only for a problem that is answered that way here; otherwise the answer line.
        const worked = !!parsed.worked && workedItem(row, goal);
        if (parsed.worked && !worked) throw new HttpError(409, "not_worked", "This problem takes its answer on the answer line.");
        // From a photo (PH9): only a worked answer, which a model grades.
        if (parsed.photo && !worked) throw new HttpError(409, "not_worked", "Only a problem you work out can be graded from a photo.");
        if (worked && !parsed.photo && !response.trim()) throw new HttpError(422, "not_an_answer", "Write your working and your answer first.");
        const refusal = worked ? null : pack.precheck?.(item, response);
        if (refusal) throw new HttpError(422, "not_an_answer", refusal);
        if (pack.needsVerifier && !deps.verifier && !worked) throw new HttpError(503, "verifier", "The checker isn't available.");
        const config = await loadConfig(home);
        if (worked && !config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
        const photo = parsed.photo ? await photoToGrade(parsed.photo, config, deps.openrouterPrices) : undefined;
        // Billed to the item's goal; an answer in a standing exam or original work is billed to that feature (U2).
        // Only while the exam is open: practising one of its questions afterwards is ordinary practice.
        const feature = row.examOpen ? examFeature(store, row.assessmentId) : undefined;
        try {
          feedback = await withUsage({ goalId: goal.id, ...(feature ? { feature } : {}) }, () =>
            worked
              ? gradeWorked({ streamer: deps.streamer, config }, goal, item as { prompt: string; answer?: string; solution: string; sigFigs?: number | null }, response!, photo)
              : pack.grade(item, response!, { streamer: deps.streamer, config, verifier: deps.verifier, goal }),
          );
        } catch (err) {
          if (worked && err instanceof ModelCallError) throw new HttpError(502, "grader", friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model"));
          throw err;
        }
        // What the photo says is the answer kept, as if it had been typed.
        if (photo) {
          // A photo with no answer in it isn't counted, as an answer that couldn't be read isn't (CK8).
          if (unanswered((feedback as { transcript?: string }).transcript)) throw new HttpError(422, "unreadable", UNANSWERED);
          response = (feedback as { transcript?: string }).transcript ?? "";
        }
        // Not read is not wrong (CK8): nothing is recorded, not even as a first attempt; it's written again.
        if (feedback.unreadable) throw new HttpError(422, "unreadable", `${feedback.feedback} It isn't counted: write it again.`);
      }
      const { counted, mastery } = store.recordAttempt(row.id, {
        kind: reveal ? "reveal" : "answer",
        response,
        working,
        score: feedback.score,
        correct: feedback.correct,
        feedback: feedback.feedback,
        grader: feedback.grader,
        model: feedback.model ?? null,
      });
      await writeGoalWorkspace(store, home, goal.id);
      // During an exam the grade is kept back until the assessment is finished.
      if (row.examOpen) sendJson(res, 200, { recorded: true, correct: false, score: 0, feedback: "", counted, item: publicItem(store.item(row.id)) });
      else sendJson(res, 200, { ...feedback, counted, mastery, item: publicItem(store.item(row.id)) });
    } catch (err) {
      toHttp(err);
    }
    return true;
  }

  return false;
}
