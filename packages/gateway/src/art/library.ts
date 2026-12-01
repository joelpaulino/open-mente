import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Db } from "../state/db.ts";

/**
 * Artworks for the visual-art pack (P2b, D23): public-domain open-access works from museum APIs
 * (Art Institute of Chicago, the Met) and the learner's own images. The facts (artist, date,
 * medium) come from the museum's record or from the learner, never from a model.
 */
export interface Artwork {
  id: string;
  source: "aic" | "met" | "upload";
  title: string;
  artist: string | null;
  dateText: string | null;
  yearStart: number | null;
  yearEnd: number | null;
  medium: string | null;
  /** Credit line shown under the image (museum + "public domain", or "Your image"). */
  credit: string;
  /** The museum's page for the work; null for uploads. */
  pageUrl: string | null;
  goalId: string | null;
}

interface Found extends Omit<Artwork, "id" | "goalId"> {
  sourceId: string;
  imageUrl: string;
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const TIMEOUT = 15_000;
/** The only hosts images are ever downloaded from: a museum record can't point the gateway elsewhere. */
const IMAGE_HOSTS = new Set(["www.artic.edu", "images.metmuseum.org"]);

export class ArtError extends Error {}

type Row = {
  id: string; source: Artwork["source"]; source_id: string; title: string; artist: string | null; date_text: string | null;
  year_start: number | null; year_end: number | null; medium: string | null; credit: string; image_url: string | null;
  page_url: string | null; goal_id: string | null; image_file: string | null;
};

const toArtwork = (r: Row): Artwork => ({
  id: r.id, source: r.source, title: r.title, artist: r.artist, dateText: r.date_text, yearStart: r.year_start,
  yearEnd: r.year_end, medium: r.medium, credit: r.credit, pageUrl: r.page_url, goalId: r.goal_id,
});

export class ArtLibrary {
  readonly #db: Db;
  readonly #dir: string;
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;

  constructor(db: Db, home: string, fetchImpl: typeof fetch = fetch, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#dir = join(home, "images");
    this.#fetch = fetchImpl;
    this.#now = now;
  }

  get(id: string): Artwork | null {
    const r = this.#db.get<Row>("SELECT * FROM artworks WHERE id = ?", id);
    return r ? toArtwork(r) : null;
  }

  /** The learner's own images for a goal, newest first. */
  uploads(goalId: string): Artwork[] {
    return this.#db.all<Row>("SELECT * FROM artworks WHERE source = 'upload' AND goal_id = ? ORDER BY created_at DESC", goalId).map(toArtwork);
  }

  /**
   * Public-domain works with images matching any of the queries, from both museums, de-duplicated
   * and recorded. A museum that's down or slow is skipped, not fatal.
   */
  async search(queries: string[], perQuery = 4): Promise<Artwork[]> {
    const found = (
      await Promise.all(queries.slice(0, 4).flatMap((q) => [this.#searchAic(q, perQuery).catch(() => []), this.#searchMet(q, perQuery).catch(() => [])]))
    ).flat();
    const seen = new Set<string>();
    const out: Artwork[] = [];
    for (const f of found) {
      const id = `${f.source}-${f.sourceId}`;
      if (seen.has(id)) continue;
      seen.add(id);
      this.#db.run(
        `INSERT INTO artworks (id, source, source_id, title, artist, date_text, year_start, year_end, medium, credit, image_url, page_url, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, artist = excluded.artist, date_text = excluded.date_text,
           year_start = excluded.year_start, year_end = excluded.year_end, medium = excluded.medium, credit = excluded.credit,
           image_url = excluded.image_url, page_url = excluded.page_url`,
        id, f.source, f.sourceId, f.title, f.artist, f.dateText, f.yearStart, f.yearEnd, f.medium, f.credit, f.imageUrl, f.pageUrl, this.#now().toISOString(),
      );
      out.push(this.get(id)!);
    }
    return out;
  }

  async #json(url: string): Promise<unknown> {
    const res = await this.#fetch(url, { signal: AbortSignal.timeout(TIMEOUT), headers: { accept: "application/json" } });
    if (!res.ok) throw new ArtError(`${new URL(url).host}: HTTP ${res.status}`);
    return res.json();
  }

  async #searchAic(q: string, limit: number): Promise<Found[]> {
    const fields = "id,title,artist_title,date_display,date_start,date_end,medium_display,image_id,is_public_domain";
    const body = (await this.#json(`https://api.artic.edu/api/v1/artworks/search?q=${encodeURIComponent(q)}&limit=${limit * 3}&fields=${fields}`)) as {
      data?: { id: number; title?: string; artist_title?: string | null; date_display?: string | null; date_start?: number | null; date_end?: number | null; medium_display?: string | null; image_id?: string | null; is_public_domain?: boolean }[];
    };
    return (body.data ?? [])
      .filter((a) => a.is_public_domain && a.image_id && a.title)
      .slice(0, limit)
      .map((a) => ({
        source: "aic" as const,
        sourceId: String(a.id),
        title: a.title!,
        artist: a.artist_title ?? null,
        dateText: a.date_display ?? null,
        yearStart: a.date_start ?? null,
        yearEnd: a.date_end ?? a.date_start ?? null,
        medium: a.medium_display ?? null,
        credit: "Art Institute of Chicago, public domain",
        imageUrl: `https://www.artic.edu/iiif/2/${a.image_id}/full/843,/0/default.jpg`,
        pageUrl: `https://www.artic.edu/artworks/${a.id}`,
      }));
  }

  async #searchMet(q: string, limit: number): Promise<Found[]> {
    // v1 search was retired on 2026-10-01; v1.1 is paginated. Its public-domain filter isn't
    // reliable, so each object's own isPublicDomain flag decides.
    const ids = ((await this.#json(`https://collectionapi.metmuseum.org/public/collection/v1.1/search?q=${encodeURIComponent(q)}&hasImages=true&isPublicDomain=true&limit=${limit * 3}`)) as { objectIDs?: number[] | null }).objectIDs ?? [];
    const objects = await Promise.all(
      ids.slice(0, limit * 3).map((id) =>
        (this.#json(`https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`) as Promise<Record<string, unknown>>).catch(() => null),
      ),
    );
    return objects
      .filter((o): o is Record<string, unknown> => !!o && o.isPublicDomain === true && typeof o.primaryImageSmall === "string" && o.primaryImageSmall !== "" && !!o.title)
      .slice(0, limit)
      .map((o) => ({
        source: "met" as const,
        sourceId: String(o.objectID),
        title: String(o.title),
        artist: (o.artistDisplayName as string) || null,
        dateText: (o.objectDate as string) || null,
        // An undated object comes back with objectBeginDate 0 and an empty objectDate: no year.
        yearStart: o.objectDate && typeof o.objectBeginDate === "number" ? o.objectBeginDate : null,
        yearEnd: o.objectDate && typeof o.objectEndDate === "number" ? o.objectEndDate : null,
        medium: (o.medium as string) || null,
        credit: "The Metropolitan Museum of Art, public domain",
        imageUrl: o.primaryImageSmall as string,
        pageUrl: (o.objectURL as string) || null,
      }));
  }

  /** Save one of the learner's own images with the facts they give about it. */
  async addUpload(
    goalId: string,
    meta: { title: string; artist: string | null; year: number | null; dateText: string | null; medium: string | null },
    bytes: Buffer,
    contentType: string,
  ): Promise<Artwork> {
    const ext = IMAGE_TYPES[contentType];
    if (!ext) throw new ArtError("Use a JPEG, PNG or WebP image.");
    if (bytes.length > MAX_IMAGE_BYTES) throw new ArtError("That image is over 15 MB.");
    // Per goal: the same slide uploaded for two goals is two records, each deleted with its own goal.
    const id = `upload-${createHash("sha256").update(goalId).update(bytes).digest("hex").slice(0, 16)}`;
    const file = await this.#write(id, ext, bytes);
    this.#db.run(
      `INSERT INTO artworks (id, source, source_id, title, artist, date_text, year_start, year_end, medium, credit, image_file, goal_id, created_at)
       VALUES (?, 'upload', ?, ?, ?, ?, ?, ?, ?, 'Your image', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, artist = excluded.artist, date_text = excluded.date_text,
         year_start = excluded.year_start, year_end = excluded.year_end, medium = excluded.medium, goal_id = excluded.goal_id`,
      id, id, meta.title, meta.artist, meta.dateText ?? (meta.year !== null ? String(meta.year) : null), meta.year, meta.year, meta.medium, file, goalId, this.#now().toISOString(),
    );
    return this.get(id)!;
  }

  /**
   * The image file for an artwork, downloading a museum image the first time it's needed. Kept
   * locally so practice works offline and the app never loads images from the web.
   */
  async image(id: string): Promise<{ path: string; contentType: string }> {
    const r = this.#db.get<Row>("SELECT * FROM artworks WHERE id = ?", id);
    if (!r) throw new ArtError("Artwork not found.");
    if (r.image_file && (await stat(join(this.#dir, r.image_file)).catch(() => null))) return this.#typed(r.image_file);
    if (!r.image_url) throw new ArtError("This image is missing.");
    let host: string;
    try {
      host = new URL(r.image_url).hostname;
    } catch {
      throw new ArtError("This image's address is invalid.");
    }
    if (!IMAGE_HOSTS.has(host)) throw new ArtError(`Images are only downloaded from the museums, not ${host}.`);
    const res = await this.#fetch(r.image_url, { signal: AbortSignal.timeout(TIMEOUT), redirect: "error" });
    const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim();
    if (!res.ok || !IMAGE_TYPES[type]) throw new ArtError(`Couldn't download the image (${res.status}).`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_IMAGE_BYTES) throw new ArtError("The image is too large.");
    const file = await this.#write(id, IMAGE_TYPES[type]!, bytes);
    this.#db.run("UPDATE artworks SET image_file = ? WHERE id = ?", file, id);
    return this.#typed(file);
  }

  async #write(id: string, ext: string, bytes: Buffer): Promise<string> {
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    const file = `${id.replace(/[^a-z0-9-]/gi, "_")}.${ext}`;
    // Unique per write: a background preparation and a page load may download the same image at once.
    const tmp = join(this.#dir, `${file}.${randomUUID()}.tmp`);
    await writeFile(tmp, bytes, { mode: 0o600 });
    await rename(tmp, join(this.#dir, file));
    return file;
  }

  #typed(file: string): { path: string; contentType: string } {
    const ext = file.split(".").pop()!;
    return { path: join(this.#dir, file), contentType: Object.entries(IMAGE_TYPES).find(([, e]) => e === ext)?.[0] ?? "application/octet-stream" };
  }

  /** For tests and the image route. */
  async readImage(id: string): Promise<{ bytes: Buffer; contentType: string }> {
    const { path, contentType } = await this.image(id);
    return { bytes: await readFile(path), contentType };
  }
}
