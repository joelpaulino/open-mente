import { photoToGrade, PHOTO_BASE64, PHOTO_BODY, unanswered, UNANSWERED } from "./photo.ts";
import { audienceFor, gradeSimplify, gradeTeachBack, keepExplanation, sentenceCount, SIMPLIFY_RUBRIC, studentQuestions, TEACH_RUBRIC, type Audience, type Place, type TeachGap } from "../session/teachback.ts";
import { MAX_CHECKS, moreChecks } from "../session/lesson.ts";
import { tutorBrief, type Transcript } from "../standing/transcript.ts";
import { keepWrittenAnswer, notesPrompt } from "../notes/notes.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { loadConfig, openmenteHome } from "../config.ts";
import { CancelledError, ModelCallError, chainFor, resolveTarget, streamWithFallback } from "../models/runtime.ts";
import { practicePack } from "../packs/registry.ts";
import { hasProgramming } from "../packs/math/pack.ts";
import { answerText, gradeChoice } from "../packs/choice.ts";
import { itemWeight } from "../state/mastery.ts";
import { diagnoseMistakes, gradeOpenAnswer, tutorSystemPrompt } from "../session/grading.ts";
import { WORKSHEET_SKILL_PACKS } from "../session/suggested.ts";
import type { VerifiedLesson } from "../session/lesson.ts";
import type { PrepareProgress, SessionAssets, SessionPreparer } from "../session/prepare.ts";
import type { SessionScheduler } from "../session/scheduler.ts";
import type { LessonQueue } from "../session/queue.ts";
import type { Blueprint } from "../session/blueprint.ts";
import { StateError, type SessionRow, type Store } from "../state/store.ts";
import { writeGoalWorkspace } from "../workspace/write.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { publicItem, secondOpinionConfig, type PracticeDeps } from "./practice.ts";
import { friendlyModelError } from "./setup.ts";
import { withUsage } from "../usage/scope.ts";
import { checkGradedReply, GRADED_RULES, NO_OUTSIDE_HELP_REPLY, SAFE_FALLBACK } from "../session/integrity.ts";
import { usageTotals } from "../usage/ledger.ts";
import { judgeReport, MAX_REPORTS, REPORT_CHARS, REPORT_QUOTE_CHARS } from "../session/correct.ts";
import { bandOf } from "../learner/band.ts";

export interface SessionDeps extends PracticeDeps {
  /** Notes what each finished session showed about the learner (K4). */
  transcript?: Transcript;
  preparer?: SessionPreparer;
  scheduler?: SessionScheduler;
  /** Lessons built one after another, whatever page is open (QU1). */
  lessonQueue?: LessonQueue;
}

/**
 * Can a lesson be made about this concept of the goal (or, with none, the roadmap's next)? Throws why not.
 * "Study" a concept of your choosing: relaxed goals may skip around; strict goals keep their locks.
 */
/** Why a lesson can't be made about this concept now (the checks "Study" makes), or null (the lesson queue, QU1). */
export function whyNotStudyable(store: Store, goalId: string, conceptId: string): string | null {
  try {
    checkStudyable(store, store.getGoal(goalId), conceptId);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

export function checkStudyable(store: Store, goal: { id: string; mode: string }, conceptId: string | null): void {
  const concepts = store.concepts(goal.id);
  if (concepts.length === 0) throw new HttpError(409, "no_roadmap", "Build and approve a roadmap first.");
  if (!conceptId) return;
  const c = concepts.find((x) => x.id === conceptId);
  if (!c) throw new HttpError(404, "not_found", "That concept isn't in this goal.");
  if (c.subgoal) throw new HttpError(409, "has_roadmap", `"${c.title}" has its own roadmap: study it there.`);
  if (c.sameAs) throw new HttpError(409, "elsewhere", `"${c.title}" is the same as "${c.sameAs.title}" in another goal: study it there.`);
  if (c.big) throw new HttpError(409, "big_topic", `"${c.title}" is a big topic: plan its roadmap first, or choose to study it as one concept.`);
  if (goal.mode === "strict" && c.status === "locked") {
    throw new HttpError(409, "locked", c.gatedBy ? `Pass the "${c.gatedBy}" checkpoint first (strict mode).` : "Master what it builds on first (strict mode).");
  }
}

const ParkedSchema = z.strictObject({ conceptId: z.string().min(1).max(64) });
const PrepareSchema = z.strictObject({
  regenerate: z.boolean().optional(),
  conceptId: z.string().max(64).optional(),
  /** What the learner wants this session to focus on (H1). */
  context: z.string().trim().max(1000).optional().nullable(),
});
const ReviewSchema = z.strictObject({ cardId: z.string().min(1), rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]) });
const STEPS = ["warmup", "learn", "check", "practice", "wrapup"] as const;
const StepSchema = z.strictObject({ step: z.enum(STEPS) });
/** The later of two steps in session order (the furthest step reached, so the learner can go back and forth). */
const laterStep = (a: unknown, b: (typeof STEPS)[number]) => (STEPS.indexOf(a as (typeof STEPS)[number]) > STEPS.indexOf(b) ? (a as (typeof STEPS)[number]) : b);
const CheckAppealSchema = z.strictObject({ index: z.number().int().min(0).max(MAX_CHECKS - 1), reason: z.string().trim().max(1000).optional().nullable() });
/** `photo`: graded from a photo of handwritten work instead of `answer` (PH9); what the grader reads in it is kept as the answer. */
const CheckSchema = z.union([
  z.strictObject({ index: z.number().int().min(0).max(MAX_CHECKS - 1), answer: z.string().trim().min(1).max(6000) }),
  z.strictObject({ index: z.number().int().min(0).max(MAX_CHECKS - 1), answer: z.string().max(0).optional(), photo: z.string().max(PHOTO_BASE64) }),
]);
const AskSchema = z.strictObject({
  question: z.string().trim().min(1).max(4000),
  /** A passage the learner highlighted in the session and is asking about, or a problem of the lesson put to the tutor from its card. */
  quote: z.string().trim().max(6000).optional().nullable(),
  /** The quote is a problem the learner is working on, not a passage of the lesson. */
  about: z.enum(["problem"]).optional(),
  /** The learner says this is about graded work (DESIGN §11). */
  graded: z.boolean().optional(),
});
/** A problem reported in the lesson (L2): what was selected, and what the learner says is wrong with it. */
const ReportSchema = z.strictObject({ quote: z.string().trim().min(3).max(REPORT_QUOTE_CHARS), problem: z.string().trim().min(5, "Say what is wrong in a few words.").max(REPORT_CHARS) });
const CompleteSchema = z.strictObject({ reflection: z.string().trim().max(2000).optional().nullable() });

interface CheckResult {
  index: number;
  answer: string;
  score: number;
  feedback: string;
  misconception: string | null;
  /** Who graded it, so a second opinion can ask someone else. */
  model?: string | null;
  /** Submitted again after seeing the rubric. For a lesson's own question the latest answer is the one that counts (D92); it gets no second opinion. */
  resubmitted?: boolean;
  /** A second opinion (one per check): it already replaced `score` and `feedback`. */
  appeal?: { reason: string | null; originalScore: number; originalFeedback: string; model: string | null } | null;
}

/** One teach-back attempt (F1): the explanation, the student's questions, the answers, and the grade once given. */
interface TeachAttempt {
  explanation: string;
  questions: string[];
  answers?: string[];
  result?: { score: number; feedback: string; gaps: TeachGap[]; misconception: string | null; /** Terms used without explaining (F3). */ jargon?: string[]; model: string | null; /** The session's first graded attempt: the one that counts as evidence. */ counted: boolean };
  /** A second opinion on the counted attempt (one): it already replaced the score and feedback. */
  appeal?: { originalScore: number; model: string | null } | null;
}
const teachOf = (s: SessionRow) => ((s.progress.teach as TeachAttempt[] | undefined) ?? []);
const TeachSchema = z.strictObject({ explanation: z.string().trim().min(20, "Explain it in a few sentences at least.").max(6000) });
/** The simplify pass (F3): at most three sentences, and an analogy. Practice only. */
interface TeachSimplify {
  short: string;
  analogy: string;
  score: number;
  feedback: string;
}
const TeachSimplifySchema = z.strictObject({ short: z.string().trim().min(10).max(1200), analogy: z.string().trim().min(10).max(1200) });
const TeachAnswerSchema = z.strictObject({ answers: z.array(z.string().trim().max(2000)).max(3) });

/** Places a teach-back gap can point back to: today's lesson sections, then the learner's sources for the concept. */
function placesOf(assets: SessionAssets): Place[] {
  return [
    ...(assets.lesson?.sections ?? []).map((x) => ({ kind: "lesson" as const, label: x.heading })),
    ...(assets.sources ?? []).map((x) => ({ kind: "source" as const, label: `${x.title}${x.locator ? `, ${x.locator}` : ""}` })),
  ];
}

const assetsOf = (s: SessionRow) => (s.assets ?? { lesson: null, itemIds: [], models: {}, rejectedPractice: 0 }) as SessionAssets;
const checksOf = (s: SessionRow) => ((s.progress.checks as CheckResult[] | undefined) ?? []);

/** The audience for a teach-back; if standing can't be read, a newcomer (the page must still load). */
function audienceSafe(store: Store, conceptId: string): Audience {
  try {
    return audienceFor(store, conceptId);
  } catch {
    return { label: "a curious friend who hasn't studied this", knows: "nothing about this subject; ordinary school knowledge only" };
  }
}

/** What the browser sees. Check-question rubrics stay hidden until that question is answered. */
/** The lessons already finished on a lesson's concept (not counting this one), and the work on it so far. */
function priorOf(store: Store, s: SessionRow): { lessons: number; estimate: number | null } | null {
  const focus = (s.blueprint as Blueprint).focus;
  const concept = focus ? store.concepts(s.goalId).find((c) => c.id === focus.conceptId) : undefined;
  return concept ? { lessons: concept.lessons - (s.status === "done" ? 1 : 0), estimate: concept.mastery.estimate } : null;
}

function sessionView(store: Store, s: SessionRow, fresh: boolean) {
  const assets = assetsOf(s);
  const checks = checksOf(s);
  const lesson: (Omit<VerifiedLesson, "checkQuestions"> & { checkQuestions: { question: string; kind?: "problem" | "explain" | "choice"; rubric?: string[]; answer?: string | null; options?: string[]; correctIndex?: number }[] }) | null = assets.lesson
    ? {
        ...assets.lesson,
        // Before it is answered: the question, its kind and a choice's options only (not the rubric, a problem's answer or the key). After: those too.
        checkQuestions: assets.lesson.checkQuestions.map((q, i) => {
          const shown = { question: q.question, kind: q.kind ?? "explain", ...(q.kind === "choice" ? { options: q.options ?? [] } : {}) };
          if (!checks.some((c) => c.index === i)) return shown;
          return { ...shown, rubric: q.rubric, answer: q.answer ?? null, ...(q.kind === "choice" ? { correctIndex: q.correct ?? 0 } : {}) };
        }),
      }
    : null;
  return {
    id: s.id,
    status: s.status,
    fresh,
    error: s.error,
    blueprint: s.blueprint as Blueprint,
    // The age band the page is laid out for (D101): the goal's grade as it is now, so a change shows at once. Null: no grade.
    band: bandOf(store.getGoal(s.goalId).audienceGrade)?.id ?? null,
    // Where the learner stands on the concept this lesson is about: a second lesson on it says why there is one.
    prior: priorOf(store, s),
    lesson,
    items: assets.itemIds.flatMap((id) => {
      try {
        return [publicItem(store.item(id))];
      } catch {
        return [];
      }
    }),
    // Interleaved problems from an earlier concept.
    reviewItems: (assets.reviewItemIds ?? []).flatMap((id) => {
      try {
        return [publicItem(store.item(id))];
      } catch {
        return [];
      }
    }),
    reviewConcept: assets.reviewConcept ?? null,
    // The learner's own sources for this concept, and the reading this session assigned (N1).
    sources: assets.sources ?? [],
    reading: assets.reading ?? null,
    // Problems the learner reported in the lesson, and what the tutor made of each (L2).
    reports: assets.reports ?? [],
    // Teach-back (F1): who to explain to, the rubric, and the attempts so far. Only with a lesson.
    teach: (() => {
      const focus = (s.blueprint as Blueprint).focus;
      return assets.lesson && focus
        ? { audience: audienceSafe(store, focus.conceptId), rubric: TEACH_RUBRIC, attempts: teachOf(s), simplify: (s.progress.teachSimplify as TeachSimplify | undefined) ?? null, simplifyRubric: SIMPLIFY_RUBRIC }
        : null;
    })(),
    progress: {
      step: (s.progress.step as string | undefined) ?? null,
      reached: (s.progress.reached as string | undefined) ?? (s.progress.step as string | undefined) ?? null,
      checks, reviews: (s.progress.reviews as number | undefined) ?? 0 },
    messages: store.tutorMessages(s.id),
    summary: s.summary,
    usage: usageTotals(store.db, { sessionId: s.id }),
    preparedAt: s.preparedAt,
    startedAt: s.startedAt,
  };
}

function toHttp(err: unknown): never {
  if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : 409, err.code, err.message);
  throw err;
}

/** `/api/goals/:id/session*`, `/api/goals/:id/reviews`, `/api/goals/:id/lessons`, `/api/sessions/:id/*`. */
export async function handleSession(deps: SessionDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const goalRoute = /^\/api\/goals\/([A-Za-z0-9-]+)\/(session|session\/prepare|session\/cancel|session\/parked\/remove|reviews|lessons)$/.exec(path);
  const sessionRoute = /^\/api\/sessions\/([A-Za-z0-9-]+)\/(start|step|check|check-appeal|teach|teach-answer|teach-appeal|teach-simplify|ask|report|more-checks|complete)$/.exec(path);
  const finishedRoute = /^\/api\/sessions\/([A-Za-z0-9-]+)$/.exec(path);
  if (!goalRoute && !sessionRoute && !finishedRoute) return false;
  const store = deps.store;
  const preparer = deps.preparer;
  if (!store || !preparer) throw new HttpError(503, "state_unavailable", "Lessons aren't available.");
  const home = deps.home ?? openmenteHome();
  const method = req.method ?? "GET";

  // GET /api/sessions/:id — a finished lesson, read again as it was taken (LS1): nothing is written or asked of a model.
  if (finishedRoute) {
    if (method !== "GET") return false;
    let s: SessionRow;
    try {
      s = store.session(finishedRoute[1]!);
    } catch (err) {
      toHttp(err);
    }
    if (s.status !== "done" || !assetsOf(s).lesson) throw new HttpError(404, "not_found", "That lesson isn't finished, so it can't be read here.");
    const goal = store.getGoal(s.goalId);
    sendJson(res, 200, { session: sessionView(store, s, false), goal: { slug: goal.slug, statement: goal.statement }, endedAt: s.endedAt });
    return true;
  }

  if (goalRoute) {
    let goal;
    try {
      goal = store.getGoal(goalRoute[1]!);
    } catch (err) {
      toHttp(err);
    }

    // GET /api/goals/:id/session — current session (if any), due reviews, and whether it's stale.
    if (goalRoute[2] === "session" && method === "GET") {
      const s = store.currentSession(goal.id);
      const fresh = s ? s.status === "active" || (s.status === "ready" && preparer.isFresh(s)) : false;
      sendJson(res, 200, {
        session: s ? sessionView(store, s, fresh) : null,
        preparing: preparer.isPreparing(goal.id),
        parked: preparer.parked(goal.id).map((p) => ({ conceptId: (p.blueprint as Blueprint).focus!.conceptId, status: p.status })),
        dueCards: store.dueCards(goal.id, 30),
        hasRoadmap: store.concepts(goal.id).length > 0,
      });
      return true;
    }

    // POST /api/goals/:id/session/parked/remove — { conceptId } throw away the lesson set aside on it (PK1).
    if (goalRoute[2] === "session/parked/remove" && method === "POST") {
      const { conceptId } = ParkedSchema.parse(await readJsonBody(req));
      sendJson(res, 200, { removed: store.discardParked(goal.id, conceptId) });
      return true;
    }

    // POST /api/goals/:id/session/cancel — stop an in-flight preparation (its model calls are aborted).
    if (goalRoute[2] === "session/cancel" && method === "POST") {
      await readJsonBody(req);
      sendJson(res, 200, { cancelled: preparer.cancel(goal.id) });
      return true;
    }

    // POST /api/goals/:id/session/prepare — make sure a fresh session exists; progress over SSE.
    // { regenerate: true } throws away the current unfinished session and makes a new one.
    if (goalRoute[2] === "session/prepare" && method === "POST") {
      const { regenerate, conceptId, context } = PrepareSchema.parse(await readJsonBody(req));
      checkStudyable(store, goal, conceptId ?? null);
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
      const send = (event: string, data: unknown) => {
        if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      try {
        const s = await preparer.ensure(goal.id, (p: PrepareProgress) => send("progress", p), regenerate ?? false, conceptId ?? null, context?.trim() || null);
        send("done", { session: sessionView(store, s, true) });
      } catch (err) {
        if (err instanceof CancelledError) send("cancelled", {});
        else {
          const msg = err instanceof ModelCallError ? friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") : (err as Error).message;
          send("error", { message: msg });
        }
      }
      res.end();
      return true;
    }

    // GET /api/goals/:id/lessons — the lessons finished on this goal, newest first (LS1).
    if (goalRoute[2] === "lessons" && method === "GET") {
      sendJson(res, 200, { lessons: store.finishedLessons(goal.id) });
      return true;
    }

    // POST /api/goals/:id/reviews — rate a due flashcard (works while a session is still preparing).
    if (goalRoute[2] === "reviews" && method === "POST") {
      const body = ReviewSchema.parse(await readJsonBody(req));
      if (!store.allCards(goal.id).some((c) => c.id === body.cardId)) throw new HttpError(404, "not_found", "Card not found.");
      const r = store.reviewCard(body.cardId, body.rating);
      const active = store.currentSession(goal.id);
      if (active && (active.status === "active" || active.status === "ready")) {
        store.updateSession(active.id, { progress: { ...active.progress, reviews: ((active.progress.reviews as number) ?? 0) + 1 } });
      }
      sendJson(res, 200, { due: r.due, dueCards: store.dueCards(goal.id, 30) });
      return true;
    }
    return false;
  }

  // ---------- /api/sessions/:id/* ----------
  let s: SessionRow;
  try {
    s = store.session(sessionRoute![1]!);
  } catch (err) {
    toHttp(err);
  }
  const goal = store.getGoal(s.goalId);
  const action = sessionRoute![2];
  if (method !== "POST") return false;

  if (action === "start") {
    await readJsonBody(req);
    if (s.status === "ready" && !preparer.isFresh(s)) throw new HttpError(409, "stale", "This lesson is out of date; preparing a new one.");
    if (s.status !== "ready" && s.status !== "active") throw new HttpError(409, "not_ready", "This lesson isn't ready.");
    if (s.status === "ready") s = store.updateSession(s.id, { status: "active", startedAt: true });
    sendJson(res, 200, { session: sessionView(store, s, true) });
    return true;
  }

  if (s.status !== "active") throw new HttpError(409, "not_active", "Start the lesson first.");

  if (action === "step") {
    const { step } = StepSchema.parse(await readJsonBody(req));
    s = store.updateSession(s.id, { progress: { ...s.progress, step, reached: laterStep(s.progress.reached ?? s.progress.step, step) } });
    sendJson(res, 200, { ok: true });
    return true;
  }

  const config = await loadConfig(home);
  const llm = { streamer: deps.streamer, config };
  const assets = assetsOf(s);
  const bp = s.blueprint as Blueprint;

  // POST /check — grade an "explain why" answer against its rubric (grader model → LLM evidence).
  if (action === "check") {
    const body = CheckSchema.parse(await readJsonBody(req, PHOTO_BODY));
    const q = assets.lesson?.checkQuestions[body.index];
    if (!q || !bp.focus) throw new HttpError(404, "not_found", "Question not found.");
    // Multiple choice (MC2): graded by its key, no model; it counts half, as in practice (D102).
    const choice = q.kind === "choice" ? { type: "choice" as const, prompt: q.question, options: q.options ?? [], correct: q.correct ?? 0, mistakes: q.mistakes } : null;
    if ("photo" in body && choice) throw new HttpError(422, "not_an_answer", "Choose one of the options.");
    const photo = "photo" in body ? await photoToGrade(body.photo, config, deps.openrouterPrices) : undefined;
    if (choice && !(/^\d+$/.test(body.answer ?? "") && Number(body.answer) < choice.options.length)) throw new HttpError(422, "not_an_answer", "Choose one of the options.");
    let grade: { score: number; feedback: string; misconception?: string | null; model: string | null };
    try {
      grade = choice
        ? { ...gradeChoice(choice, body.answer ?? ""), misconception: null, model: null }
        : await withUsage({ goalId: goal.id, sessionId: s.id }, () => gradeOpenAnswer(llm, goal, { ...q, kind: q.kind === "problem" ? "problem" : "explain" }, body.answer ?? "", assets.lesson!.keyIdeas, photo));
    } catch (err) {
      const msg = err instanceof ModelCallError ? friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") : (err as Error).message;
      throw new HttpError(502, "grader", msg);
    }
    // The answer kept: what was typed, or what the grader read in the photo (PH9). A photo with no answer in it isn't counted.
    if (photo && unanswered((grade as { transcript?: string }).transcript)) throw new HttpError(422, "unreadable", UNANSWERED);
    const answer = photo ? ((grade as { transcript?: string }).transcript ?? "") : (body.answer ?? "");
    const before = checksOf(s).find((c) => c.index === body.index);
    const first = !before;
    // Only the lesson's own questions are mastery evidence: extra ones asked for while checking are practice
    // (Joel's choice), so asking for many can't raise mastery. A misconception they show is still noted.
    if (first && !q.extra) {
      store.recordEvidence(bp.focus.conceptId, {
        kind: choice ? "problem" : "explain",
        score: grade.score,
        grader: choice ? "deterministic" : "llm",
        note: q.question.slice(0, 200),
        artifactRef: `check:${s.id}:${body.index}`,
        ...(choice ? { weight: itemWeight("choice") } : {}),
      });
    }
    // Answered again: the latest answer is the one that counts (Joel's choice, D92). It keeps the
    // question's place in time: answering again can't move it ahead of the practice done since.
    // (Not a multiple-choice question: once answered its key is shown, so a second pick says nothing. The first one counts.)
    if (!first && !q.extra && !choice) {
      store.rescoreEvidence(bp.focus.conceptId, `check:${s.id}:${body.index}`, grade.score);
      // What the earlier answer showed is no longer what the counted answer shows: cleared by a clean
      // answer, replaced by a different misunderstanding (the same one again stays as it is, once).
      if (before.misconception && before.misconception !== grade.misconception && (grade.misconception || grade.score >= 0.8)) {
        store.resolveMisconceptionNamed(bp.focus.conceptId, before.misconception);
      }
    }
    // What the answer that counts shows is what is noted: the first answer's, or the one given again.
    if (grade.misconception && (first || (!q.extra && grade.misconception !== before?.misconception))) store.addMisconception(bp.focus.conceptId, grade.misconception);
    // In a research space the notebook is the centre: what the learner wrote is kept there as their explanation.
    if (goal.space && !choice) keepWrittenAnswer(store, goal.id, { sessionId: s.id, conceptId: bp.focus.conceptId, label: bp.focus.title, check: body.index }, q.question, answer, grade.score);
    const result: CheckResult = { index: body.index, answer, score: grade.score, feedback: grade.feedback, misconception: grade.misconception ?? null, model: grade.model, resubmitted: !first };
    // Re-read: another request (a second opinion, another check, a step) may have written meanwhile.
    s = store.session(s.id);
    s = store.updateSession(s.id, { progress: { ...s.progress, checks: [...checksOf(s).filter((c) => c.index !== body.index), result] } });
    await writeGoalWorkspace(store, home, goal.id);
    sendJson(res, 200, { result, counted: !q.extra, rubric: q.rubric, answer: q.answer ?? null, ...(choice ? { correctIndex: choice.correct } : {}) });
    return true;
  }

  // ----- Teach-back (F1–F2, the Feynman technique): explain it to someone below your level -----
  const teachUsage = { goalId: goal.id, sessionId: s.id, feature: "teach_back" as const };
  const modelError = (err: unknown): never => {
    const msg = err instanceof ModelCallError ? friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") : (err as Error).message;
    throw new HttpError(502, "grader", msg);
  };

  // POST /more-checks — more check questions while checking (CK2): one call to the tutor's model, proved
  // like the lesson's own, added after the ones there. A lesson holds at most MAX_CHECKS.
  if (action === "more-checks") {
    const { count } = z.strictObject({ count: z.number().int().min(1).max(3).default(2) }).parse(await readJsonBody(req));
    const lesson = assets.lesson;
    if (!lesson || !bp.focus) throw new HttpError(404, "not_found", "This lesson has no check questions to add to.");
    const room = MAX_CHECKS - lesson.checkQuestions.length;
    if (room <= 0) throw new HttpError(409, "conflict", "This lesson has as many check questions as it holds.");
    const concept = store.conceptWithGoal(bp.focus.conceptId).concept;
    const made = await withUsage({ goalId: goal.id, sessionId: s.id }, () => moreChecks({ ...llm, ...(deps.verifier ? { verifier: deps.verifier } : {}) }, goal, concept, lesson, Math.min(count, room), hasProgramming(concept))).catch(modelError);
    if (made.checks.length === 0) throw new HttpError(502, "model", "No new check questions could be made just now. Try again.");
    // The lesson as it is now: added after whatever it holds (another request may have added some),
    // and only while it is still under way (it may have been finished or replaced meanwhile).
    try {
      s = store.session(s.id);
    } catch (err) {
      toHttp(err);
    }
    const now = assetsOf(s);
    if (!now.lesson || s.status !== "active") throw new HttpError(409, "conflict", "This lesson changed.");
    const checkQuestions = [...now.lesson.checkQuestions, ...made.checks].slice(0, MAX_CHECKS);
    s = store.updateSession(s.id, { assets: { ...now, lesson: { ...now.lesson, checkQuestions } } });
    sendJson(res, 200, { session: sessionView(store, s, true), added: Math.min(made.checks.length, checkQuestions.length - now.lesson.checkQuestions.length) });
    return true;
  }

  // POST /report — the learner selected part of the lesson and says something is wrong with it (L2).
  // The tutor judges the report; the lesson is changed only if it is right, by replacements code places.
  if (action === "report") {
    const body = ReportSchema.parse(await readJsonBody(req));
    const lesson = assets.lesson;
    if (!lesson) throw new HttpError(404, "not_found", "This lesson has no explanation to correct.");
    if ((assets.reports ?? []).length >= MAX_REPORTS) throw new HttpError(409, "conflict", "This explanation has taken all the reports it can. Prepare the lesson again for a fresh one.");
    const judged = await withUsage({ goalId: goal.id, sessionId: s.id }, () => judgeReport(llm, goal, lesson, body)).catch(modelError);
    // The lesson as it is now: a report answered meanwhile may have changed it (or the session is gone).
    try {
      s = store.session(s.id);
    } catch (err) {
      toHttp(err);
    }
    const now = assetsOf(s);
    // Check questions added meanwhile (more-checks) don't change the explanation: they are kept.
    const sansChecks = (l: typeof lesson | null | undefined) => JSON.stringify(l ? { ...l, checkQuestions: [] } : l);
    if (!now.lesson || sansChecks(now.lesson) !== sansChecks(lesson)) throw new HttpError(409, "conflict", "The explanation changed while this was being checked. Report it again if it is still wrong.");
    s = store.updateSession(s.id, { assets: { ...now, lesson: { ...judged.lesson, checkQuestions: now.lesson.checkQuestions }, reports: [...(now.reports ?? []), judged.report] } });
    store.addJournal(
      goal.id,
      "session",
      judged.report.edits.length
        ? `The explanation in "${lesson.title}" was corrected after a report ("${body.problem.slice(0, 120)}"): ${judged.report.edits.length} change${judged.report.edits.length === 1 ? "" : "s"}.`
        : `A problem was reported in the explanation in "${lesson.title}" ("${body.problem.slice(0, 120)}"); ${judged.report.verdict === "right" ? "the tutor agreed but couldn't place a correction" : "the tutor found the explanation right as written"}.`,
    );
    await writeGoalWorkspace(store, home, goal.id);
    sendJson(res, 200, { report: judged.report, session: sessionView(store, s, true) });
    return true;
  }
  /** Grade an attempt and store it. The session's first graded attempt is evidence; later ones show the improvement only. */
  const gradeAttempt = async (attempt: TeachAttempt): Promise<TeachAttempt> => {
    const focus = bp.focus!;
    const concept = store.conceptWithGoal(focus.conceptId).concept;
    const g = await withUsage(teachUsage, () =>
      gradeTeachBack(llm, goal, {
        concept,
        audience: audienceSafe(store, focus.conceptId),
        keyIdeas: assets.lesson!.keyIdeas,
        places: placesOf(assets),
        explanation: attempt.explanation,
        questions: attempt.questions,
        answers: attempt.answers ?? [],
      }),
    ).catch(modelError);
    s = store.session(s.id); // another request may have written meanwhile
    const counted = !teachOf(s).some((a) => a.result);
    if (counted) {
      store.recordEvidence(focus.conceptId, { kind: "explain", score: g.score, grader: "llm", note: "teach-back", artifactRef: `teach:${s.id}` });
      if (g.misconception) store.addMisconception(focus.conceptId, g.misconception);
    }
    const done: TeachAttempt = { ...attempt, result: { score: g.score, feedback: g.feedback, gaps: g.gaps, misconception: g.misconception, jargon: g.jargon, model: g.model, counted } };
    // The best explanation of each concept is kept (F4), whether or not this attempt counted.
    keepExplanation(store, focus.conceptId, attempt.explanation, g.score, "teach");
    s = store.updateSession(s.id, { progress: { ...s.progress, teach: [...teachOf(s).filter((a) => a.result), done] } });
    await writeGoalWorkspace(store, home, goal.id);
    return done;
  };

  // POST /teach — the learner's explanation; a student at the audience's level asks up to 3 questions.
  if (action === "teach") {
    const { explanation } = TeachSchema.parse(await readJsonBody(req));
    if (!assets.lesson || !bp.focus) throw new HttpError(404, "not_found", "This lesson has nothing to teach back.");
    // The first attempt is the one that counts, so it can't be reworked after seeing the student's
    // questions: answer them first. Later attempts (shown, not counted) can be replaced freely.
    if (teachOf(s).some((a) => !a.result) && !teachOf(s).some((a) => a.result)) {
      throw new HttpError(409, "conflict", "Answer your student's questions first: your first explanation is the one that counts.");
    }
    const concept = store.conceptWithGoal(bp.focus.conceptId).concept;
    const { questions } = await withUsage(teachUsage, () => studentQuestions(llm, goal, concept, audienceSafe(store, bp.focus!.conceptId), explanation)).catch(modelError);
    let attempt: TeachAttempt = { explanation, questions };
    if (questions.length === 0) attempt = await gradeAttempt(attempt); // nothing to ask: grade it as it stands
    else {
      s = store.session(s.id);
      // One open attempt at a time: a new explanation replaces an unanswered one.
      s = store.updateSession(s.id, { progress: { ...s.progress, teach: [...teachOf(s).filter((a) => a.result), attempt] } });
    }
    sendJson(res, 200, { attempt, attempts: teachOf(s) });
    return true;
  }

  // POST /teach-answer — answers to the student's questions; then the whole exchange is graded.
  if (action === "teach-answer") {
    const { answers } = TeachAnswerSchema.parse(await readJsonBody(req));
    const open = teachOf(s).find((a) => !a.result);
    if (!open || !assets.lesson || !bp.focus) throw new HttpError(409, "conflict", "Explain it first.");
    const attempt = await gradeAttempt({ ...open, answers: open.questions.map((_, i) => answers[i] ?? "") });
    sendJson(res, 200, { attempt, attempts: teachOf(s) });
    return true;
  }

  // POST /teach-simplify — F3: boil it down to three sentences and an analogy. Graded, shown, never evidence.
  if (action === "teach-simplify") {
    const body = TeachSimplifySchema.parse(await readJsonBody(req));
    if (!assets.lesson || !bp.focus || !teachOf(s).some((a) => a.result)) throw new HttpError(409, "conflict", "Explain it in full first; then simplify.");
    const n = sentenceCount(body.short);
    if (n > 3) throw new HttpError(400, "too_long", `That's ${n} sentences. The short version is three at most.`);
    const focus = bp.focus;
    const g = await withUsage(teachUsage, () =>
      gradeSimplify(llm, goal, { concept: store.conceptWithGoal(focus.conceptId).concept, audience: audienceSafe(store, focus.conceptId), keyIdeas: assets.lesson!.keyIdeas, short: body.short, analogy: body.analogy }),
    ).catch(modelError);
    const simplify: TeachSimplify = { short: body.short, analogy: body.analogy, score: g.score, feedback: g.feedback };
    s = store.session(s.id);
    s = store.updateSession(s.id, { progress: { ...s.progress, teachSimplify: simplify } });
    sendJson(res, 200, { simplify });
    return true;
  }

  // POST /teach-appeal — one second opinion, on the attempt that counted.
  if (action === "teach-appeal") {
    const counted = teachOf(s).find((a) => a.result?.counted);
    if (!counted?.result || !assets.lesson || !bp.focus) throw new HttpError(409, "conflict", "There's no graded teach-back to look at again.");
    if (counted.appeal) throw new HttpError(409, "conflict", "This teach-back already has a second opinion.");
    const second = secondOpinionConfig(config, counted.result.model ?? null);
    if (!second.model) throw new HttpError(409, "no_model", "Connect a model first.");
    const focus = bp.focus;
    const g = await withUsage(teachUsage, () =>
      gradeTeachBack({ ...llm, config: second.config }, goal, {
        concept: store.conceptWithGoal(focus.conceptId).concept,
        audience: audienceSafe(store, focus.conceptId),
        keyIdeas: assets.lesson!.keyIdeas,
        places: placesOf(assets),
        explanation: counted.explanation,
        questions: counted.questions,
        answers: counted.answers ?? [],
      }),
    ).catch(modelError);
    s = store.session(s.id);
    const now = teachOf(s);
    const target = now.find((a) => a.result?.counted);
    if (!target?.result || target.appeal) throw new HttpError(409, "conflict", "This teach-back already has a second opinion.");
    const updated: TeachAttempt = {
      ...target,
      result: { ...target.result, score: g.score, feedback: g.feedback, gaps: g.gaps, misconception: g.misconception, jargon: g.jargon },
      appeal: { originalScore: target.result.score, model: g.model },
    };
    store.rescoreEvidence(focus.conceptId, `teach:${s.id}`, g.score);
    // As for explain checks: a clean second grade clears the misconception the first one noted; a new one is recorded.
    if (target.result.misconception && g.score >= 0.8 && !g.misconception) {
      store.resolveMisconceptionNamed(focus.conceptId, target.result.misconception);
    }
    if (g.misconception && g.misconception !== target.result.misconception) store.addMisconception(focus.conceptId, g.misconception);
    // The kept explanation (F4) carries this attempt's grade when it is this attempt's text: keep it in step.
    store.db.run("UPDATE explanations SET score = ? WHERE concept_id = ? AND text = ?", g.score, focus.conceptId, target.explanation);
    s = store.updateSession(s.id, { progress: { ...s.progress, teach: now.map((a) => (a === target ? updated : a)) } });
    store.addJournal(goal.id, "session", `Second opinion on a teach-back: ${Math.round(target.result.score * 100)}% → ${Math.round(g.score * 100)}%.`);
    await writeGoalWorkspace(store, home, goal.id);
    sendJson(res, 200, { attempt: updated, attempts: teachOf(s), differentModel: !!g.model && g.model !== target.result.model });
    return true;
  }

  // POST /check-appeal — a second opinion on an "explain in your own words" answer (one per check).
  if (action === "check-appeal") {
    const body = CheckAppealSchema.parse(await readJsonBody(req));
    const q = assets.lesson?.checkQuestions[body.index];
    const prior = checksOf(s).find((c) => c.index === body.index);
    if (!q || !prior || !bp.focus) throw new HttpError(404, "not_found", "Answer that question first.");
    if (q.kind === "choice") throw new HttpError(409, "not_appealable", "This answer was checked against the answer key, so there's no second opinion to ask for.");
    if (prior.appeal) throw new HttpError(409, "conflict", "This answer already has a second opinion.");
    // An answer written after seeing the rubric and the feedback doesn't get a second grader as well.
    if (prior.resubmitted) throw new HttpError(409, "resubmitted", "An answer given again can't get a second opinion.");
    const second = secondOpinionConfig(config, prior.model ?? null);
    if (!second.model) throw new HttpError(409, "no_model", "Connect a model first.");
    let grade;
    try {
      grade = await withUsage({ goalId: goal.id, sessionId: s.id }, () => gradeOpenAnswer({ ...llm, config: second.config }, goal, { ...q, kind: q.kind === "problem" ? "problem" : "explain" }, prior.answer, assets.lesson!.keyIdeas));
    } catch (err) {
      const msg = err instanceof ModelCallError ? friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") : (err as Error).message;
      throw new HttpError(502, "grader", msg);
    }
    // Re-read after the slow call, and re-check: another request may have appealed or written meanwhile.
    s = store.session(s.id);
    const fresh = checksOf(s).find((c) => c.index === body.index);
    if (!fresh || fresh.appeal || fresh.resubmitted) throw new HttpError(409, "conflict", "This answer changed while it was being re-graded.");
    // The counted evidence (if this check made it) takes the new score.
    store.rescoreEvidence(bp.focus.conceptId, `check:${s.id}:${body.index}`, grade.score);
    // A clean second grade clears the misconception the first one noted.
    if (prior.misconception && grade.score >= 0.8 && !grade.misconception) {
      store.resolveMisconceptionNamed(bp.focus.conceptId, prior.misconception);
    }
    const result: CheckResult = {
      ...fresh,
      score: grade.score,
      feedback: grade.feedback,
      misconception: grade.misconception ?? null,
      appeal: { reason: body.reason ?? null, originalScore: prior.score, originalFeedback: prior.feedback, model: grade.model },
    };
    s = store.updateSession(s.id, { progress: { ...s.progress, checks: [...checksOf(s).filter((c) => c.index !== body.index), result] } });
    store.addJournal(goal.id, "session", `Second opinion on a check answer: ${Math.round(prior.score * 100)}% → ${Math.round(grade.score * 100)}%.`);
    await writeGoalWorkspace(store, home, goal.id);
    sendJson(res, 200, { result, differentModel: !!prior.model && !!grade.model && grade.model !== prior.model });
    return true;
  }

  // POST /ask — the tutor answers a question in context, streamed.
  if (action === "ask") {
    const { question: asked, quote, graded, about } = AskSchema.parse(await readJsonBody(req));
    // A highlighted passage travels with the question: kept in the conversation as a quote after it
    // (the question comes first, so whatever reads the start of a message — the journal, the
    // learner's notes, the graded-work check — reads the question), and given to the tutor as the
    // thing being asked about.
    const question = quote ? `${asked}\n\n${quote.split("\n").map((l) => `> ${l}`).join("\n")}` : asked;
    const history = store.tutorMessages(s.id).slice(-10);
    store.addTutorMessage(s.id, "user", question);
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    try {
      const transcript = history.map((m) => `${m.role === "user" ? "Learner" : "Tutor"}: ${m.text}`).join("\n\n");
      const system = tutorSystemPrompt(goal, bp.focus?.title ?? null, assets.lesson ? assets.lesson.keyIdeas.join("; ") : null, [tutorBrief(store, goal, bp.focus?.conceptId ?? null), notesPrompt(store, goal, bp.focus?.conceptId ?? null)].filter(Boolean).join("\n\n") || null, { worksheet: !!bp.focus && WORKSHEET_SKILL_PACKS.includes(bp.focus.pack) });
      const ask = (extra: string | null, onDelta: (d: string) => void, live = false) =>
        withUsage({ purpose: "tutor", role: "tutor", goalId: goal.id, sessionId: s.id }, () =>
          streamWithFallback(
            deps.streamer,
            chainFor(config, "tutor"),
            config,
            {
              systemPrompt: extra ? `${system}\n\n${extra}` : system,
              messages: [{ role: "user", content: `${transcript ? `Conversation so far:\n${transcript}\n\n` : ""}${transcript ? "Learner: " : ""}${question}${quote ? (about === "problem" ? "\n\n(The lines starting with > just above are a problem of this lesson that the learner is working on and may not have answered yet; this question is about it. Help with a hint or a guiding question; don't work it out for them or give its answer.)" : "\n\n(The lines starting with > just above are a passage the learner highlighted in this lesson; this question is about it.)") : ""}`, timestamp: Date.now() }],
            },
            onDelta,
            resolveTarget,
            { maxTokens: 4000, signal: abort.signal, live },
          ),
        );

      let reply: string;
      if (!graded) {
        // Read as it is written; a reply about graded work (below) is checked whole first.
        reply = (await ask(null, (d) => send("delta", { text: d }), true)).text.trim();
      } else if (goal.integrity === "no_outside_help") {
        // The course forbids help on graded work: no model call at all.
        reply = NO_OUTSIDE_HELP_REPLY;
        send("delta", { text: reply });
        store.addJournal(goal.id, "integrity", `Asked the tutor about graded work ("${question.slice(0, 120)}"); this course allows no outside help, so it didn't engage.`);
      } else {
        // Graded work: write the whole reply, have a second model check it, and only then show it.
        send("checking", {});
        let draft = (await ask(GRADED_RULES, () => {})).text.trim();
        // The check stops too if the learner closes the drawer.
        const checker = { ...llm, signal: abort.signal };
        let verdict = await withUsage({ goalId: goal.id, sessionId: s.id }, () => checkGradedReply(checker, goal, question, draft));
        let rewritten = false;
        if (verdict.ghostwritten) {
          rewritten = true;
          draft = (await ask(`${GRADED_RULES}\n\nA reviewer rejected your previous reply because: ${verdict.reason} Answer again without doing the graded work.`, () => {})).text.trim();
          verdict = await withUsage({ goalId: goal.id, sessionId: s.id }, () => checkGradedReply(checker, goal, question, draft));
        }
        reply = verdict.ghostwritten ? SAFE_FALLBACK : draft;
        send("delta", { text: reply });
        store.addJournal(
          goal.id,
          "integrity",
          `Tutor help on graded work: "${question.slice(0, 120)}" — reply checked for ghost-writing${rewritten ? (verdict.ghostwritten ? "; rewritten, then replaced with a safe reply" : "; rewritten once") : ""}.`,
        );
      }
      store.addTutorMessage(s.id, "assistant", reply);
      send("done", {});
    } catch (err) {
      const msg = err instanceof ModelCallError ? friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model") : "The tutor couldn't answer.";
      if (!abort.signal.aborted) send("error", { message: msg });
    }
    res.end();
    return true;
  }

  // POST /complete — diagnose mistakes, add flashcards, journal, and prepare the next session.
  if (action === "complete") {
    const { reflection } = CompleteSchema.parse(await readJsonBody(req));
    const items = assets.itemIds.flatMap((id) => {
      try {
        return [store.item(id)];
      } catch {
        return [];
      }
    });
    const firsts = items.filter((i) => i.attempts.length > 0).map((i) => ({ item: i, first: i.attempts[0]! }));
    const wrong = firsts
      .filter((f) => f.first.kind === "answer" && !f.first.correct)
      .flatMap((f) => {
        const pack = practicePack(f.item.pack);
        if (!pack) return [];
        const body = pack.schema.parse(f.item.body);
        return [{ prompt: body.prompt, expected: pack.expectedText(body), response: answerText(body, f.first.response ?? "") }];
      });
    let newMisconceptions: string[] = [];
    if (bp.focus && wrong.length) {
      const known = store.concepts(goal.id).find((c) => c.id === bp.focus!.conceptId)?.openMisconceptions ?? [];
      try {
        newMisconceptions = await withUsage({ goalId: goal.id, sessionId: s.id }, () => diagnoseMistakes(llm, goal, bp.focus!.title, wrong, known));
        for (const m of newMisconceptions) store.addMisconception(bp.focus.conceptId, m);
      } catch (err) {
        console.error(`[session] diagnosis failed: ${(err as Error).message}`);
      }
    }
    let cardsAdded = 0;
    if (bp.focus && assets.lesson && !s.progress.cardsAdded) {
      // Only new cards are counted: one the concept already has isn't added again (WU1).
      const count = () => store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM cards")!.n;
      const before = count();
      for (const c of assets.lesson.cards) store.addCard(bp.focus.conceptId, c.front, c.back);
      cardsAdded = count() - before;
    }
    // The lesson's check score: its own questions, not extra ones asked for while checking.
    const checks = checksOf(s).filter((c) => !assets.lesson?.checkQuestions[c.index]?.extra);
    // Interleaved problems from an earlier concept: counted in the summary, and diagnosed against that concept.
    const reviewItems = (assets.reviewItemIds ?? []).flatMap((id) => {
      try {
        return [store.item(id)];
      } catch {
        return [];
      }
    });
    const reviewFirsts = reviewItems.filter((i) => i.attempts.length > 0).map((i) => i.attempts[0]!);
    if (assets.reviewConcept) {
      const reviewWrong = reviewItems.flatMap((it) => {
        const f = it.attempts[0];
        const pack = practicePack(it.pack);
        if (!f || f.kind !== "answer" || f.correct || !pack) return [];
        const body = pack.schema.parse(it.body);
        return [{ prompt: body.prompt, expected: pack.expectedText(body), response: answerText(body, f.response ?? "") }];
      });
      if (reviewWrong.length) {
        const rc = assets.reviewConcept;
        const known = store.concepts(goal.id).find((c) => c.id === rc.id)?.openMisconceptions ?? [];
        try {
          for (const m of await withUsage({ goalId: goal.id, sessionId: s.id }, () => diagnoseMistakes(llm, goal, rc.title, reviewWrong, known))) store.addMisconception(rc.id, m);
        } catch {
          /* best-effort, like the focus diagnosis */
        }
      }
    }
    const summary = {
      concept: bp.focus?.title ?? null,
      review: reviewItems.length ? { concept: assets.reviewConcept?.title ?? null, answered: reviewFirsts.length, correct: reviewFirsts.filter((f) => f.kind === "answer" && f.correct).length, total: reviewItems.length } : null,
      practice: { answered: firsts.length, correct: firsts.filter((f) => f.first.correct).length, total: items.length },
      check: checks.length ? Math.round((checks.reduce((a, c) => a + c.score, 0) / checks.length) * 100) : null,
      reviews: (s.progress.reviews as number | undefined) ?? 0,
      newMisconceptions,
      cardsAdded,
      reflection: reflection ?? null,
      minutes: s.startedAt ? Math.max(1, Math.round((Date.now() - new Date(s.startedAt).getTime()) / 60_000)) : null,
      // Where the concept stands after this lesson: whether the roadmap moves on, or the next lesson stays on it.
      standing: (() => {
        const concept = bp.focus ? store.concepts(goal.id).find((c) => c.id === bp.focus!.conceptId) : undefined;
        return concept ? { estimate: concept.mastery.estimate, mastered: concept.status === "mastered" } : null;
      })(),
    };
    store.updateSession(s.id, { status: "done", endedAt: true, summary, progress: { ...s.progress, cardsAdded: true } });
    const taught = teachOf(s).find((a) => a.result?.counted);
    const parts = [
      summary.practice.answered ? `practice ${summary.practice.correct}/${summary.practice.answered} right first try` : null,
      summary.check !== null ? `check answers ${summary.check}%` : null,
      taught?.result ? `teach-back ${Math.round(taught.result.score * 100)}%` : null,
      summary.reviews ? `${summary.reviews} reviews` : null,
      newMisconceptions.length ? `to work on: ${newMisconceptions.join("; ")}` : null,
    ].filter(Boolean);
    store.addJournal(goal.id, "session", `Lesson on ${summary.concept ?? "reviews"}: ${parts.join(", ") || "done"}.${reflection ? ` Reflection: ${reflection}` : ""}`);
    await writeGoalWorkspace(store, home, goal.id);
    // In the background: note what this session showed about the learner (its own errors are logged).
    void deps.transcript?.afterSession(s.id); // once: only an active session can be completed
    deps.scheduler?.kick(goal.id);
    sendJson(res, 200, { summary, usage: usageTotals(store.db, { sessionId: s.id }) });
    return true;
  }

  return false;
}
