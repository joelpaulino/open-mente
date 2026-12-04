import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Db } from "../state/db.ts";

/**
 * Artworks for the visual-art pack (P2b, D23): public-domain open-access works from museum APIs
 * (Art Institute of Chicago, the Met) and the learner's own images. The facts (artist, date,
 * medium) come from the museum's record or from the learner, never from a model.
 *
 * A work a tutor names (D89) is looked up by `find`: the picture of its Wikipedia article first
 * (for a famous work that is the work itself, where a museum may hold a copy or a study of the
 * same name), then the two museums, then files on Wikimedia Commons. A record from Wikipedia or
 * Commons is not a catalogue entry: its name is shown as it is, and it is never used for practice.
 */
export interface Artwork {
  id: string;
  source: "aic" | "met" | "upload" | "commons";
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
const IMAGE_HOSTS = new Set(["www.artic.edu", "images.metmuseum.org", "upload.wikimedia.org", "thumb.wikimedia.org"]);
/**
 * Wikimedia asks every client to name itself and give a contact (its User-Agent policy); one that
 * doesn't is held to 10 requests a minute. The contact is the project's page (Joel's choice, D89).
 * Sent to Wikipedia and Wikimedia Commons only.
 */
const WIKIMEDIA_CLIENT = "OpenMente (https://github.com/joelpaulino/open-mente)";
const wikimedia = (url: string) => /(^|\.)(wikipedia|wikimedia)\.org$/.test(new URL(url).hostname);
/** A work that wasn't found is looked for again after this long. */
const LOOK_AGAIN_MS = 24 * 60 * 60 * 1000;

/** Words that say nothing about which work a title names. */
const SMALL = new Set("the a an of in on at and or with from to by for de la le les du des del della di da el los las van von der den het".split(" "));
const wordsOf = (t: string) => t.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Whether a record is the work that was asked for: the telling words of its title are in the
 * record's text (all of them for a short title, three in four for a long one), and the artist's
 * surname too when one was given. `title`: the record's text is a catalogue title, so it must also
 * be mostly the title asked for ("David" isn't "The Young David Playing the Harp"). Kept strict:
 * no image is better than the wrong one.
 */
export function sameWork(asked: { artist: string | null; title: string }, record: { text: string; artist?: string | null; title?: boolean }): boolean {
  const have = new Set(wordsOf(`${record.text} ${record.artist ?? ""}`));
  // The same word, or the same with an ending ("lily" and "lilies" differ; "wave" and "waves" don't): "night" isn't "nighthawks".
  const has = (w: string) => have.has(w) || [...have].some((x) => x.length > 3 && w.length > 3 && Math.abs(x.length - w.length) <= 2 && (x.startsWith(w) || w.startsWith(x)));
  // A number is telling however short: "No. 1" isn't "No. 2".
  const telling = wordsOf(asked.title).filter((w) => !SMALL.has(w) && (w.length > 1 || /\d/.test(w)));
  if (!telling.length) return false;
  const found = telling.filter(has).length;
  if (found < (telling.length <= 3 ? telling.length : Math.ceil(telling.length * 0.75)) || telling.some((w) => /\d/.test(w) && !have.has(w))) return false;
  if (record.title) {
    const theirs = wordsOf(record.text).filter((w) => !SMALL.has(w) && w.length > 1);
    const ours = new Set(telling);
    if (theirs.filter((w) => ours.has(w) || [...ours].some((x) => x.length > 3 && w.length > 3 && Math.abs(x.length - w.length) <= 2 && (x.startsWith(w) || w.startsWith(x)))).length < theirs.length * 0.6) return false;
  }
  // The surname, or the one name an artist goes by ("Rembrandt van Rijn" is "Rembrandt" in most records). No name, or "unknown": the title decides.
  const names = wordsOf(asked.artist ?? "").filter((w) => !SMALL.has(w) && !/^(unknown|anonymous|anon)$/.test(w));
  return !names.length || has(names[names.length - 1]!) || (names[0]!.length >= 5 && has(names[0]!));
}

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
      out.push(this.#record(f));
    }
    return out;
  }

  #record(f: Found): Artwork {
    const id = `${f.source}-${f.sourceId}`;
    // The page links to it: only a web address is kept.
    if (!/^https:\/\//.test(f.pageUrl ?? "")) f = { ...f, pageUrl: null };
    this.#db.run(
        `INSERT INTO artworks (id, source, source_id, title, artist, date_text, year_start, year_end, medium, credit, image_url, page_url, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, artist = excluded.artist, date_text = excluded.date_text,
           year_start = excluded.year_start, year_end = excluded.year_end, medium = excluded.medium, credit = excluded.credit,
           image_url = excluded.image_url, page_url = excluded.page_url`,
      id, f.source, f.sourceId, f.title, f.artist, f.dateText, f.yearStart, f.yearEnd, f.medium, f.credit, f.imageUrl, f.pageUrl, this.#now().toISOString(),
    );
    return this.get(id)!;
  }

  /**
   * The work a tutor named (D89), or null when no source has it: its Wikipedia article's picture,
   * then the museums, then Wikimedia Commons. The answer is remembered, so the same work is shown
   * again at once and offline; one that wasn't found is looked for again a day later.
   */
  find(asked: { artist: string | null; title: string }): Promise<Artwork | null> {
    const key = `${wordsOf(asked.artist ?? "").join(" ")}|${wordsOf(asked.title).join(" ")}`;
    // Asked for twice at once (two replies naming it, a page shown twice): looked up once.
    let looking = this.#finding.get(key);
    if (!looking) {
      looking = this.#find(key, asked).finally(() => this.#finding.delete(key));
      this.#finding.set(key, looking);
    }
    return looking;
  }

  readonly #finding = new Map<string, Promise<Artwork | null>>();

  async #find(key: string, asked: { artist: string | null; title: string }): Promise<Artwork | null> {
    const known = this.#db.get<{ artwork_id: string | null; looked_at: string }>("SELECT artwork_id, looked_at FROM artwork_lookups WHERE key = ?", key);
    if (known?.artwork_id) return this.get(known.artwork_id);
    if (known && this.#now().getTime() - Date.parse(known.looked_at) < LOOK_AGAIN_MS) return null;
    const q = [asked.artist, asked.title].filter(Boolean).join(" ").slice(0, 200);
    // A source that can't be reached (offline, asked too often) is passed over, and then "not found"
    // isn't remembered: the work is looked for again the next time it is named.
    let unreachable = false;
    const reach = <T>(looking: Promise<T>, none: T): Promise<T> => looking.catch(() => ((unreachable = true), none));
    const pictured = await reach(this.#wikipediaPicture(asked, q), null);
    // An article about the work whose own picture isn't free means the work is still in copyright:
    // a file someone marked as public domain on Commons isn't trusted over that. Nor when Wikipedia
    // couldn't be asked: without its answer, a Commons file isn't shown (and so never remembered).
    const inCopyright = pictured === "not free" || unreachable;
    let hit: Found | null | undefined = pictured === "not free" ? null : pictured;
    if (!hit) {
      const [aic, met] = await Promise.all([reach(this.#searchAic(q, 3), []), reach(this.#searchMet(q, 3), [])]);
      hit = [...aic, ...met].find((f) => sameWork(asked, { text: f.title, artist: f.artist, title: true }));
    }
    if (!inCopyright) hit ??= (await reach(this.#searchCommons(q), [])).find((f) => sameWork(asked, { text: f.about }));
    const artwork = hit ? this.#record(hit) : null;
    if (!artwork && unreachable) throw new ArtError("The sources couldn't be reached just now.");
    this.#db.run(
      "INSERT INTO artwork_lookups (key, artwork_id, looked_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET artwork_id = excluded.artwork_id, looked_at = excluded.looked_at",
      key, artwork?.id ?? null, this.#now().toISOString(),
    );
    return artwork;
  }

  /**
   * The picture at the head of the work's English Wikipedia article, when the article is about
   * the work asked for (by its name, a name it redirects from, its picture's name or its short
   * description) and the picture is in the public domain. "not free": there is such an article,
   * and the picture at its head isn't under a free licence (the work is in copyright). An article
   * with no picture, or one that is free but needs credit, says nothing either way.
   */
  async #wikipediaPicture(asked: { artist: string | null; title: string }, q: string): Promise<Found | "not free" | null> {
    const api = "https://en.wikipedia.org/w/api.php";
    const hits = ((await this.#json(`${api}?${new URLSearchParams({ action: "query", format: "json", list: "search", srsearch: q, srlimit: "3", srprop: "redirecttitle" })}`)) as {
      query?: { search?: { title: string; redirecttitle?: string }[] };
    }).query?.search ?? [];
    if (!hits.length) return null;
    const pages = Object.values(
      ((await this.#json(`${api}?${new URLSearchParams({ action: "query", format: "json", titles: hits.map((h) => h.title).join("|"), prop: "pageimages|description|info", piprop: "name", pilicense: "free", inprop: "url" })}`)) as {
        query?: { pages?: Record<string, { title: string; description?: string; pageimage?: string; fullurl?: string }> };
      }).query?.pages ?? {},
    );
    let notFree = false;
    for (const h of hits) {
      const page = pages.find((p) => p.title === h.title);
      if (!page || !sameWork(asked, { text: `${page.title} ${h.redirecttitle ?? ""} ${(page.pageimage ?? "").replace(/_/g, " ")} ${page.description ?? ""}` })) continue;
      const file = page.pageimage ? (await this.#commonsFiles({ titles: `File:${page.pageimage}` }))[0] : undefined;
      if (file) return { ...file, title: page.title.slice(0, 300), pageUrl: page.fullurl ?? file.pageUrl };
      if (page.pageimage) continue;
      // No free picture at its head: is there one at all? (Asked again for a picture under any licence.)
      const any = Object.values(
        ((await this.#json(`${api}?${new URLSearchParams({ action: "query", format: "json", titles: page.title, prop: "pageimages", piprop: "name", pilicense: "any" })}`)) as { query?: { pages?: Record<string, { title: string; pageimage?: string }> } }).query?.pages ?? {},
      ).find((p) => p.title === page.title);
      if (any?.pageimage) notFree = true;
    }
    return notFree ? "not free" : null;
  }

  /**
   * Public-domain image files on Wikimedia Commons for a search, best first. What a file shows is
   * known only from its name and description (`about`); its "artist" field is as often the
   * photographer, so no artist or date is taken from it.
   */
  #searchCommons(q: string): Promise<(Found & { about: string })[]> {
    return this.#commonsFiles({ generator: "search", gsrnamespace: "6", gsrlimit: "8", gsrsearch: `${q} filetype:bitmap` });
  }

  /** Files on Wikimedia Commons (named, or found by a search), keeping the public-domain images. */
  async #commonsFiles(which: Record<string, string>): Promise<(Found & { about: string })[]> {
    const params = new URLSearchParams({
      action: "query", format: "json", ...which,
      prop: "imageinfo", iiprop: "url|mime|extmetadata", iiurlwidth: "900", iiextmetadatafilter: "LicenseShortName|ObjectName|ImageDescription",
    });
    const body = (await this.#json(`https://commons.wikimedia.org/w/api.php?${params}`)) as {
      query?: { pages?: Record<string, { pageid: number; index?: number; title: string; imageinfo?: { thumburl?: string; descriptionurl?: string; mime?: string; extmetadata?: Record<string, { value?: unknown }> }[] }> };
    };
    const plain = (v: unknown) => String(v ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    return Object.values(body.query?.pages ?? {})
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .flatMap((p) => {
        const info = p.imageinfo?.[0];
        const meta = info?.extmetadata ?? {};
        if (!info?.thumburl || !IMAGE_TYPES[info.mime ?? ""] || !/^(public domain|pd\b|cc0)/i.test(plain(meta.LicenseShortName?.value))) return [];
        const name = p.title.replace(/^File:/, "").replace(/\.[a-z0-9]+$/i, "").replace(/_/g, " ");
        return [{
          source: "commons" as const,
          sourceId: String(p.pageid),
          title: name.slice(0, 300),
          artist: null,
          dateText: null,
          yearStart: null,
          yearEnd: null,
          medium: null,
          credit: "Wikimedia Commons, public domain",
          imageUrl: info.thumburl,
          pageUrl: info.descriptionurl ?? null,
          about: `${name} ${plain(meta.ObjectName?.value).slice(0, 300)} ${plain(meta.ImageDescription?.value).slice(0, 600)}`,
        }];
      });
  }

  async #json(url: string): Promise<unknown> {
    const res = await this.#fetch(url, { signal: AbortSignal.timeout(TIMEOUT), headers: { accept: "application/json", ...(wikimedia(url) ? { "user-agent": WIKIMEDIA_CLIENT } : {}) } });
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
    if (!IMAGE_HOSTS.has(host)) throw new ArtError(`Images are only downloaded from the museums and Wikimedia Commons, not ${host}.`);
    const res = await this.#fetch(r.image_url, { signal: AbortSignal.timeout(TIMEOUT), redirect: "error", ...(wikimedia(r.image_url) ? { headers: { "user-agent": WIKIMEDIA_CLIENT } } : {}) });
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
