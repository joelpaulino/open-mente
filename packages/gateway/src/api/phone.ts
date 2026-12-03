import type { IncomingMessage, ServerResponse } from "node:http";
import type { PhoneLinks, PhoneQuestion } from "../phone/phone.ts";
import type { SessionAssets } from "../session/prepare.ts";
import { StateError, type Store } from "../state/store.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { publicItem } from "./practice.ts";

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
  assets.lesson?.checkQuestions.forEach((q, i) => questions.push({ key: `check:${i}`, group: "Check", prompt: q.question, typed: true }));
  if (assets.lesson) questions.push({ key: "teach", group: "Teach-back", prompt: `Explain **${assets.lesson.title}** in your own words, as you would to someone who hasn't studied it.`, typed: true });
  for (const id of [...assets.itemIds, ...(assets.reviewItemIds ?? [])]) {
    try {
      const item = publicItem(store.item(id)) as unknown as { id: string; type: string; prompt: string };
      questions.push({ key: `item:${item.id}`, group: "Practice", prompt: item.prompt, typed: TYPED.has(item.type) });
    } catch {
      // An item that is gone isn't asked.
    }
  }
  if (questions.length === 0) return null;
  const focus = (s.blueprint as { focus?: { title?: string } | null }).focus?.title;
  return { title: focus ?? assets.lesson?.title ?? "Your lesson", questions };
}

/**
 * `/api/sessions/:id/phone` — answering a lesson from a phone: POST opens a link and returns its
 * address and QR code, GET says whether a phone has connected and what it has sent, DELETE ends it.
 * These are asked by the app on this computer; the phone never reaches them.
 */
export async function handlePhone(deps: { store?: Store; phone?: PhoneLinks }, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const route = /^\/api\/sessions\/([A-Za-z0-9-]+)\/phone$/.exec(path);
  if (!route) return false;
  const { store, phone } = deps;
  if (!store || !phone) throw new HttpError(503, "unavailable", "Answering from a phone isn't available.");
  const sessionId = route[1]!;
  try {
    store.session(sessionId);
  } catch (err) {
    if (err instanceof StateError) throw new HttpError(404, "not_found", "Lesson not found.");
    throw err;
  }
  if (req.method === "GET") {
    sendJson(res, 200, phone.status(sessionId));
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
