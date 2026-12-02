import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { addNote, deleteNote, getNote, getNotebook, goalNotebook, listNotebooks, listNotes, MAX_DOC_CHARS, NoteInputSchema, searchNotes, setTutorReads, updateNote } from "../notes/notes.ts";
import { getSnapshot, quoteInSnapshot } from "../library/reader.ts";
import { StateError, type Store } from "../state/store.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";

/** Pasted images travel inside the note (the limit on the document itself is in characters). */
const MAX_BODY = MAX_DOC_CHARS * 2;

/**
 * Notebooks (NB1): `/api/notebooks` (list), `/api/notebooks/:id` (its notes; PATCH the tutor switch),
 * `/api/notebooks/:id/notes` (add), `/api/notes/:id` (read, change, delete), `/api/notes?q=` (search),
 * `/api/goals/:id/notebook` (a goal's notebook with its notes, for the panel beside a session).
 */
export async function handleNotes(deps: { store?: Store }, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname;
  const book = /^\/api\/notebooks(?:\/(\d+)(\/notes)?)?$/.exec(path);
  const note = /^\/api\/notes(?:\/(\d+))?$/.exec(path);
  const ofGoal = /^\/api\/goals\/([A-Za-z0-9-]+)\/notebook$/.exec(path);
  if (!book && !note && !ofGoal) return false;
  const { store } = deps;
  if (!store) throw new HttpError(503, "state_unavailable", "Notebooks aren't available.");
  const method = req.method ?? "GET";
  const withNotes = (id: number) => ({ notebook: getNotebook(store, id), notes: listNotes(store, id) });
  try {
    if (ofGoal && method === "GET") {
      sendJson(res, 200, withNotes(goalNotebook(store, store.getGoal(ofGoal[1]!).id).id));
      return true;
    }
    if (book && !book[1] && method === "GET") {
      sendJson(res, 200, { notebooks: listNotebooks(store) });
      return true;
    }
    if (book?.[1]) {
      const id = Number(book[1]);
      if (!book[2] && method === "GET") {
        sendJson(res, 200, withNotes(id));
        return true;
      }
      if (!book[2] && method === "PATCH") {
        const { tutorReads } = z.strictObject({ tutorReads: z.boolean() }).parse(await readJsonBody(req));
        sendJson(res, 200, { notebook: setTutorReads(store, id, tutorReads) });
        return true;
      }
      if (book[2] && method === "POST") {
        const input = NoteInputSchema.parse(await readJsonBody(req, MAX_BODY));
        // A passage quoted from a resource counts only if code finds it in the saved copy (§13d).
        if (input.quote && input.origin?.kind === "resource") {
          const snapshot = input.origin.resourceId ? getSnapshot(store, input.origin.resourceId) : null;
          if (!snapshot || !quoteInSnapshot(snapshot, input.quote)) throw new HttpError(400, "quote_not_found", "That passage isn't in the saved copy of this resource.");
        }
        sendJson(res, 201, { note: addNote(store, id, input) });
        return true;
      }
    }
    if (note && !note[1] && method === "GET") {
      sendJson(res, 200, { hits: searchNotes(store, (url.searchParams.get("q") ?? "").slice(0, 200)) });
      return true;
    }
    if (note?.[1]) {
      const id = Number(note[1]);
      if (method === "GET") {
        sendJson(res, 200, { note: getNote(store, id) });
        return true;
      }
      if (method === "PUT") {
        sendJson(res, 200, { note: updateNote(store, id, NoteInputSchema.parse(await readJsonBody(req, MAX_BODY))) });
        return true;
      }
      if (method === "DELETE") {
        deleteNote(store, id);
        sendJson(res, 200, { ok: true });
        return true;
      }
    }
  } catch (err) {
    if (err instanceof StateError) throw new HttpError(err.code === "not_found" ? 404 : err.code === "invalid" ? 400 : 409, err.code, err.message);
    throw err;
  }
  throw new HttpError(405, "method_not_allowed", "Method not allowed.");
}
