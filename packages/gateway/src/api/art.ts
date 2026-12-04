import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { ArtError, type ArtLibrary } from "../art/library.ts";
import type { Store } from "../state/store.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";

export interface ArtDeps {
  store?: Store;
  art?: ArtLibrary;
}

/** An upload: the image as base64 (JSON keeps the gateway's cross-site protection simple) plus its facts. */
const UploadSchema = z.strictObject({
  contentType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  data: z.string().min(100).max(21_000_000),
  title: z.string().trim().min(1).max(300),
  artist: z.string().trim().max(200).optional().nullable().transform((v) => v || null),
  year: z.number().int().min(-10_000).max(2100).optional().nullable().transform((v) => v ?? null),
  dateText: z.string().trim().max(100).optional().nullable().transform((v) => v || null),
  medium: z.string().trim().max(200).optional().nullable().transform((v) => v || null),
});

/** A work a tutor named (D89). Asked with POST: finding it sends requests of its own, which another site's page mustn't be able to set off. */
const FindSchema = z.strictObject({
  title: z.string().trim().min(2).max(200),
  artist: z.string().trim().max(120).optional().nullable().transform((v) => v || null),
});

/** `/api/art/:id/image`, `POST /api/art/find` (a work a tutor named, D89) and `/api/goals/:id/art` (the learner's own images). */
export async function handleArt(deps: ArtDeps, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const image = /^\/api\/art\/([A-Za-z0-9_-]+)\/image$/.exec(path);
  const goalArt = /^\/api\/goals\/([A-Za-z0-9-]+)\/art$/.exec(path);
  const find = path === "/api/art/find";
  if (!image && !goalArt && !find) return false;
  const { store, art } = deps;
  if (!store || !art) throw new HttpError(503, "art_unavailable", "Artworks aren't available.");
  const method = req.method ?? "GET";

  if (find && method === "POST") {
    const asked = FindSchema.parse(await readJsonBody(req, 2_000));
    try {
      // Null: no source has it, and the page offers a search link instead.
      const a = await art.find(asked);
      sendJson(res, 200, { artwork: a ? { id: a.id, source: a.source, title: a.title, artist: a.artist, dateText: a.dateText, credit: a.credit, pageUrl: a.pageUrl, image: `/api/art/${a.id}/image` } : null });
    } catch (err) {
      // The sources couldn't be reached: not an answer, so the page asks again another time.
      if (err instanceof ArtError) throw new HttpError(503, "art_unreachable", err.message);
      throw err;
    }
    return true;
  }

  if (image && method === "GET") {
    try {
      const { path: file, contentType } = await art.image(image[1]!);
      res.writeHead(200, { "content-type": contentType, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" });
      res.end(await readFile(file));
    } catch (err) {
      if (err instanceof ArtError) throw new HttpError(404, "not_found", err.message);
      throw err;
    }
    return true;
  }

  if (goalArt) {
    let goal;
    try {
      goal = store.getGoal(goalArt[1]!);
    } catch {
      throw new HttpError(404, "not_found", "Goal not found.");
    }
    if (method === "GET") {
      sendJson(res, 200, { artworks: art.uploads(goal.id).map((a) => ({ ...a, image: `/api/art/${a.id}/image` })) });
      return true;
    }
    if (method === "POST") {
      const body = UploadSchema.parse(await readJsonBody(req, 22_000_000));
      try {
        const a = await art.addUpload(goal.id, body, Buffer.from(body.data, "base64"), body.contentType);
        store.addJournal(goal.id, "art", `Added your image "${a.title}"${a.artist ? ` by ${a.artist}` : ""} for practice.`);
        sendJson(res, 200, { artwork: { ...a, image: `/api/art/${a.id}/image` } });
      } catch (err) {
        if (err instanceof ArtError) throw new HttpError(400, "bad_image", err.message);
        throw err;
      }
      return true;
    }
  }
  return false;
}
