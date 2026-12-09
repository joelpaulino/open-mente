import type { IncomingMessage, ServerResponse } from "node:http";
import type { OpenRouterPrices } from "../usage/prices.ts";
import { visionChain } from "../models/vision.ts";
import { loadConfig, openmenteHome } from "../config.ts";
import { ModelCallError, type Streamer } from "../models/runtime.ts";
import type { PhoneLinks, PhoneQuestion, PhoneRead, PhoneSubmit } from "../phone/phone.ts";
import { readHandwriting } from "../phone/read.ts";
import { withUsage } from "../usage/scope.ts";
import { friendlyModelError } from "./setup.ts";
import type { SessionAssets } from "../session/prepare.ts";
import { StateError, type Store } from "../state/store.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { practiceItems, publicItem, workedItem } from "./practice.ts";
import { practicePack } from "../packs/registry.ts";

/** Kinds of practice answer that are plain text, so a typed answer from the phone can be used for them. */
const TYPED = new Set(["numeric", "expression", "short", "essay", "analysis", "task", "revise"]);

/**
 * A lesson's questions as the phone shows them (PH1): the check questions, the practice problems
 * (this lesson's and the ones mixed in from an earlier concept) and the teach-back. Only what is
 * asked: no rubric, hint or solution. Null when there is no such lesson, or it isn't under way.
 */
export function lessonQuestions(store: Store, sessionId: string): { title: string; questions: PhoneQuestion[] } | null {
  let s;
  try {
    s = store.session(sessionId);
  } catch {
    return null;
  }
  if (s.status !== "active") return null;
  const assets = (s.assets ?? { lesson: null, itemIds: [] }) as SessionAssets;
  const questions: PhoneQuestion[] = [];
  // How each went once graded on the computer: a score (and, for a checked problem, right or not). No feedback,
  // rubric or solution goes to the phone: those are read on the computer.
  const checks = (s.progress.checks as { index: number; score: number; feedback?: string }[] | undefined) ?? [];
  const teach = ((s.progress.teach as { result?: { score: number; counted?: boolean } }[] | undefined) ?? []).filter((t) => t.result);
  assets.lesson?.checkQuestions.forEach((q, i) => {
    const done = checks.find((c) => c.index === i);
    // A multiple-choice check is picked, and graded by its key (no model, so no cost on its Submit).
    const choice = q.kind === "choice" && !!q.options?.length;
    questions.push({
      key: `check:${i}`,
      group: "Check",
      prompt: q.question,
      typed: true,
      ...(choice ? { answer: "choice" as const, options: q.options! } : { answer: "text" as const }),
      gradable: true,
      byModel: !choice,
      // A written answer can be graded from a photo of it (PH9).
      ...(choice ? {} : { photo: true }),
      result: done ? { score: done.score, correct: choice ? done.score >= 1 : null, feedback: done.feedback ?? null } : null,
    });
  });
  if (assets.lesson) {
    const graded = teach.find((t) => t.result!.counted) ?? teach[0];
    questions.push({
      key: "teach",
      group: "Teach-back",
      prompt: `Explain **${assets.lesson.title}** in your own words, as you would to someone who hasn't studied it.`,
      typed: true,
      answer: "text",
      // A teach-back goes on on the computer: the student there asks about what was explained.
      gradable: false,
      result: graded ? { score: graded.result!.score, correct: null } : null,
    });
  }
  for (const id of [...assets.itemIds, ...(assets.reviewItemIds ?? [])]) {
    const q = itemQuestion(store, id, "Practice");
    if (q) questions.push(q);
  }
  if (questions.length === 0) return null;
  const focus = (s.blueprint as { focus?: { title?: string } | null }).focus?.title;
  return { title: focus ?? assets.lesson?.title ?? "Your lesson", questions };
}

/** A practice problem as the phone shows it, in `group`; null when it is gone. */
function itemQuestion(store: Store, id: string, group: string): PhoneQuestion | null {
  try {
    const row = store.item(id);
    const item = publicItem(row) as unknown as { id: string; type: string; prompt: string; options?: string[]; events?: string[]; exam?: boolean };
    // While an exam is open its results stay hidden, here as on the computer.
    // The latest answer, as the computer shows it (after "Submit again", or a second opinion).
    const latest = item.exam ? undefined : [...row.attempts].reverse().find((a) => a.kind === "answer");
    const result = latest ? { score: latest.score, correct: latest.correct, feedback: latest.feedback } : null;
    const pack = practicePack(row.pack);
    // Graded by a model (it costs a call), or checked by code.
    const parsed = pack?.schema.safeParse(row.body);
    // Worked out, steps and answer together, and graded by a model (PW2), as on the computer.
    const worked = workedItem(row, store.conceptWithGoal(row.conceptId).goal);
    const byModel = worked || !!(parsed?.success && pack?.appealable?.(parsed.data as never));
    const base = { key: `item:${item.id}`, group, prompt: item.prompt, result, gradable: !item.exam, byModel, ...(worked ? { worked: true, photo: true } : {}) };
    if (item.type === "choice" && item.options?.length) return { ...base, typed: true, answer: "choice", options: item.options };
    if (item.type === "chronology" && item.events?.length) return { ...base, typed: true, answer: "order", options: item.events };
    return { ...base, typed: TYPED.has(item.type) || worked, answer: "text" };
  } catch {
    // An item that is gone isn't asked.
    return null;
  }
}

/** Where a link's own routes are, from its key (a lesson's id, `practice:<concept>` or `worksheet:<id>`). */
function phoneRoute(key: string): string {
  if (key.startsWith("practice:")) return `/api/concepts/${encodeURIComponent(key.slice(9))}/practice/phone`;
  if (key.startsWith("worksheet:")) return `/api/worksheets/${encodeURIComponent(key.slice(10))}/phone`;
  return `/api/sessions/${encodeURIComponent(key)}/phone`;
}

/**
 * The questions a phone link is for (PH7): a lesson's (its id), a concept's practice page (`practice:<concept>`) or a
 * worksheet (`worksheet:<id>`). Null when there is nothing there to answer, which also ends a link to it.
 */
export function phoneQuestions(store: Store, key: string): { title: string; questions: PhoneQuestion[] } | null {
  if (key.startsWith("practice:")) {
    try {
      const { concept } = store.conceptWithGoal(key.slice("practice:".length));
      const questions = practiceItems(store, concept).flatMap((row) => itemQuestion(store, row.id, "Practice") ?? []);
      return questions.length ? { title: concept.title, questions } : null;
    } catch {
      return null;
    }
  }
  if (key.startsWith("worksheet:")) {
    try {
      const sheet = store.worksheet(key.slice("worksheet:".length));
      const questions = sheet.itemIds.flatMap((id) => itemQuestion(store, id, "Problems") ?? []);
      return questions.length ? { title: sheet.title, questions } : null;
    } catch {
      return null;
    }
  }
  return lessonQuestions(store, key);
}

/**
 * Grading an answer submitted on the phone (PH4), and reading a photo the phone asks to have read
 * (PH5), through this gateway's own routes at `base()`, exactly as Submit and Read my handwriting
 * on the computer do: the same graders and reader, evidence, usage records and integrity rules.
 * And what one model grading and one reading cost, for the phone to show by its buttons.
 */
export function phoneGrading(base: () => string): { submit: PhoneSubmit; gradeCost: () => Promise<unknown>; read: PhoneRead; readCost: () => Promise<unknown>; photoCost: () => Promise<unknown> } {
  const cached = new Map<string, { at: number; value: unknown }>();
  const local = async <T>(path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${base()}${path}`, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as T & { message?: string };
    if (!res.ok) throw new Error(data.message ?? `It couldn't be graded (${res.status}).`);
    return data;
  };
  return {
    submit: async (sessionId, question, text, photo) => {
      // Graded from a photo (PH9): sent instead of the text.
      const sent = photo ? { photo: photo.toString("base64") } : null;
      if (question.key.startsWith("check:")) {
        const r = await local<{ result: { score: number; feedback: string } }>(`/api/sessions/${sessionId}/check`, { index: Number(question.key.slice(6)), ...(sent ?? { answer: text }) });
        // A multiple-choice check is right or not; a written one has a score.
        return { score: r.result.score, correct: question.answer === "choice" ? r.result.score >= 1 : null, feedback: r.result.feedback };
      }
      if (question.key.startsWith("item:")) {
        const r = await local<{ score: number; correct: boolean; feedback?: string | null }>(`/api/items/${encodeURIComponent(question.key.slice(5))}/attempt`, { response: sent ? "" : text, ...(question.worked ? { worked: true } : {}), ...(sent ?? {}) });
        // A worked answer has a score, as a check-in's does: shown as a percentage, not right or wrong.
        return { score: r.score, correct: question.worked ? null : r.correct, feedback: r.feedback ?? null };
      }
      throw new Error("This one is answered on your computer.");
    },
    gradeCost: () => cost("grade"),
    read: (sessionId, key) => local<{ text: string; at: string | null }>(`${phoneRoute(sessionId)}/read/${encodeURIComponent(key)}`, {}),
    readCost: () => cost("handwriting"),
    photoCost: () => cost("gradePhoto"),
  };
  // Worked out at most once a minute: the phone asks every few seconds.
  async function cost(action: "grade" | "handwriting" | "gradePhoto"): Promise<unknown> {
    const had = cached.get(action);
    if (had && Date.now() - had.at < 60_000) return had.value;
    const value = await local<{ actions: Record<string, unknown> | null }>("/api/usage/actions").then((r) => r.actions?.[action] ?? null);
    if (value) cached.set(action, { at: Date.now(), value });
    return value ?? had?.value ?? null;
  }
}

/**
 * `/api/sessions/:id/phone`, `/api/concepts/:id/practice/phone` and `/api/worksheets/:id/phone` — answering a
 * lesson, a practice page or a worksheet from a phone (PH7): POST opens a link and returns its address and QR code,
 * GET says whether a phone has connected and what it has sent, DELETE ends it. These are asked by the app on this
 * computer; the phone never reaches them.
 */
export async function handlePhone(deps: { store?: Store; phone?: PhoneLinks; streamer?: Streamer; home?: string; openrouterPrices?: OpenRouterPrices }, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  // …/phone/photo/<question> is the photo sent for a question (GET shows it, DELETE forgets it); …/phone/read/<question> has it read.
  const match = /^\/api\/(?:sessions\/([A-Za-z0-9-]+)|concepts\/([A-Za-z0-9-]+)\/practice|worksheets\/([A-Za-z0-9-]+))\/phone(?:\/(photo|read|submit)\/([A-Za-z0-9:_%-]{1,160}))?$/.exec(path);
  if (!match) return false;
  const { store, phone } = deps;
  if (!store || !phone) throw new HttpError(503, "unavailable", "Answering from a phone isn't available.");
  // The link's key (a lesson's id, `practice:<concept>` or `worksheet:<id>`), and the goal a reading is billed to.
  const [, lessonId, conceptId, worksheetId, action, question] = match;
  let sessionId: string;
  let goalId: string;
  try {
    if (lessonId) {
      sessionId = lessonId;
      goalId = store.session(lessonId).goalId;
    } else if (conceptId) {
      sessionId = `practice:${conceptId}`;
      goalId = store.conceptWithGoal(conceptId).goal.id;
    } else {
      const sheet = store.worksheet(worksheetId!);
      sessionId = `worksheet:${sheet.id}`;
      goalId = sheet.goalId;
    }
  } catch (err) {
    if (err instanceof StateError) throw new HttpError(404, "not_found", lessonId ? "Lesson not found." : conceptId ? "Concept not found." : "Worksheet not found.");
    throw err;
  }
  const route = [match[0], sessionId, action, question] as const;
  if (route[2]) {
    // The question's name as the page wrote it into the address ("check:0" arrives as "check%3A0").
    let key: string;
    try {
      key = decodeURIComponent(route[3]!);
    } catch {
      throw new HttpError(404, "not_found", "There's no photo for that question.");
    }
    // POST …/submit/<question> — grade the question's photo itself (PH9), within the phone's limits on gradings.
    if (route[2] === "submit") {
      if (req.method !== "POST") throw new HttpError(405, "method_not_allowed", "Method not allowed.");
      await readJsonBody(req);
      const r = await phone.submitPhoto(sessionId, key);
      if ("ok" in r) {
        sendJson(res, 200, { result: r.result, status: phone.status(sessionId) });
        return true;
      }
      const refused: Record<string, [number, string]> = {
        no_link: [404, "There's no phone link open here."],
        no_photo: [404, "There's no photo for that question."],
        not_photo: [409, "This one can't be graded from a photo."],
        no_vision: [409, "Your grading model can't see pictures. Read the photo into text and submit that, or choose a model that can."],
        busy: [409, "It's being graded."],
        limit: [429, "That's as many gradings as this link allows. Submit it in the box instead."],
        too_soon: [429, "Give it a few seconds before submitting again."],
      };
      const [status, message] = refused[r.error] ?? [502, r.message ?? "It couldn't be graded."];
      throw new HttpError(status, r.error, message);
    }
    const photo = phone.photo(sessionId, key);
    // Which photo these bytes are: taken with them, so a photo taken again meanwhile isn't credited with this reading.
    const at = phone.photoAt(sessionId, key);
    if (route[2] === "photo" && req.method === "DELETE") {
      // Which photo the learner was looking at: one taken again since then isn't thrown away unseen.
      const body = (await readJsonBody(req)) as { at?: unknown } | null;
      phone.discardPhoto(sessionId, key, typeof body?.at === "string" ? body.at : null);
      sendJson(res, 200, phone.status(sessionId));
      return true;
    }
    if (!photo) throw new HttpError(404, "not_found", "There's no photo for that question.");
    if (route[2] === "photo" && req.method === "GET") {
      // Shown as a picture and nothing else, whatever its bytes hold.
      res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox", "content-disposition": 'inline; filename="photo.jpg"' });
      res.end(photo);
      return true;
    }
    // POST …/read/<question> — what is written in the photo, as text and formulas (one call to the tutor's model, which must read images).
    if (route[2] === "read" && req.method === "POST") {
      await readJsonBody(req);
      if (!deps.streamer) throw new HttpError(503, "unavailable", "Reading a photo isn't available.");
      const config = await loadConfig(deps.home ?? openmenteHome());
      if (!config.models.primary) throw new HttpError(409, "no_model", "Connect a model first.");
      // Only by a model that can see it (PH9).
      const chain = await visionChain(config, "tutor", { openrouter: deps.openrouterPrices });
      if (!chain.length) throw new HttpError(409, "no_vision", "Your tutor's model can't see pictures, so it can't read a photo. Choose a model that can, or type your answer.");
      try {
        const read = await withUsage({ goalId, ...(lessonId ? { sessionId } : {}) }, () => readHandwriting({ streamer: deps.streamer!, config, chain }, photo));
        // `at`: which photo this is the reading of.
        sendJson(res, 200, { text: read.text, at });
      } catch (err) {
        if (err instanceof ModelCallError) throw new HttpError(502, "model", friendlyModelError(err.message, err.ref.split("/")[0] ?? "The model"));
        throw new HttpError(502, "model", (err as Error).message);
      }
      return true;
    }
    throw new HttpError(405, "method_not_allowed", "Method not allowed.");
  }
  if (req.method === "GET") {
    const status = phone.status(sessionId);
    // What a photo can be used for here (PH9): read into text by the tutor's model, graded by the grader's; each only by one that can see it.
    if (status.open) {
      const config = await loadConfig(deps.home ?? openmenteHome());
      const vision = { openrouter: deps.openrouterPrices };
      const [read, grade] = await Promise.all([visionChain(config, "tutor", vision), visionChain(config, "grader", vision)]);
      sendJson(res, 200, { ...status, sees: { read: read.length > 0, grade: grade.length > 0 } });
    } else sendJson(res, 200, status);
    return true;
  }
  if (req.method === "POST") {
    await readJsonBody(req);
    try {
      sendJson(res, 201, await phone.open(sessionId));
    } catch (err) {
      throw new HttpError(409, "conflict", (err as Error).message);
    }
    return true;
  }
  if (req.method === "DELETE") {
    await readJsonBody(req);
    phone.close(sessionId);
    sendJson(res, 200, { open: false });
    return true;
  }
  throw new HttpError(405, "method_not_allowed", "Method not allowed.");
}
