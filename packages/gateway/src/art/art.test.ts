import { mkdtemp, readdir, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "@openclaw/ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, saveConfig } from "../config.ts";
import type { StreamEvent, Streamer } from "../models/runtime.ts";
import { artistKeys, artPack, ArtItemSchema, givesAway, gradeIdentify, parseYear } from "../packs/art/pack.ts";
import { publicItem } from "../api/practice.ts";
import { generateItems } from "../packs/generate.ts";
import { createGateway, listen } from "../server.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";
import { ArtLibrary, sameWork } from "./library.ts";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
let fetches: string[] = [];

/** A fake of the two museum APIs and their image hosts. */
const museums = (async (input: string | URL | Request) => {
  const url = String(input);
  fetches.push(url);
  if (url.startsWith("https://api.artic.edu/api/v1/artworks/search")) {
    return Response.json({
      data: [
        { id: 16568, title: "Water Lilies", artist_title: "Claude Monet", date_display: "1906", date_start: 1906, date_end: 1906, medium_display: "Oil on canvas", image_id: "abc", is_public_domain: true },
        { id: 99, title: "Recent Work", artist_title: "Someone Living", date_display: "2001", date_start: 2001, date_end: 2001, image_id: "def", is_public_domain: false },
      ],
    });
  }
  if (url.startsWith("https://collectionapi.metmuseum.org/public/collection/v1.1/search")) return Response.json({ total: 2, objectIDs: [1, 2] });
  if (url.endsWith("/v1/objects/1")) {
    return Response.json({ objectID: 1, isPublicDomain: true, primaryImageSmall: "https://images.metmuseum.org/1.jpg", title: "Bridge over a Pond of Water Lilies", artistDisplayName: "Claude Monet", objectDate: "1899", objectBeginDate: 1899, objectEndDate: 1899, medium: "Oil on canvas", objectURL: "https://www.metmuseum.org/art/collection/search/1" });
  }
  if (url.endsWith("/v1/objects/2")) return Response.json({ objectID: 2, isPublicDomain: false, primaryImageSmall: "", title: "Not public" });
  if (url.startsWith("https://www.artic.edu/iiif/") || url.startsWith("https://images.metmuseum.org/")) {
    return new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
  }
  return new Response("not found", { status: 404 });
}) as typeof fetch;

let home: string;
let store: Store;
let art: ArtLibrary;

beforeEach(async () => {
  fetches = [];
  home = await mkdtemp(join(tmpdir(), "om-art-"));
  store = new Store(statePath(home));
  art = new ArtLibrary(store.db, home, museums);
});
afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

describe("art library", () => {
  it("finds public-domain works with images in both museums, and records them", async () => {
    const works = await art.search(["monet"]);
    expect(works.map((w) => w.id).sort()).toEqual(["aic-16568", "met-1"]);
    expect(works.find((w) => w.id === "aic-16568")).toMatchObject({ artist: "Claude Monet", yearStart: 1906, credit: "Art Institute of Chicago, public domain" });
    expect(fetches.some((u) => u.includes("/v1.1/search"))).toBe(true);
    expect(art.get("met-1")?.title).toBe("Bridge over a Pond of Water Lilies");
  });

  it("downloads an image once and serves it from disk after", async () => {
    await art.search(["monet"]);
    const first = await art.readImage("aic-16568");
    expect(first.contentType).toBe("image/jpeg");
    const before = fetches.length;
    await art.readImage("aic-16568");
    expect(fetches.length).toBe(before);
    expect(await readdir(join(home, "images"))).toContain("aic-16568.jpg");
  });

  it("downloads images only from the museums' image hosts", async () => {
    store.db.run("INSERT INTO artworks (id, source, source_id, title, credit, image_url, created_at) VALUES ('met-9', 'met', '9', 'Odd', 'x', 'http://169.254.169.254/latest/meta-data', '2026-12-01')");
    await expect(art.image("met-9")).rejects.toThrow(/only downloaded from the museums/);
    expect(fetches.some((u) => u.includes("169.254"))).toBe(false);
  });

  it("skips a museum that's down", async () => {
    const half = new ArtLibrary(store.db, home, (async (u: string | URL | Request) => (String(u).includes("artic") ? new Response("", { status: 503 }) : museums(u))) as typeof fetch);
    expect((await half.search(["monet"])).map((w) => w.id)).toEqual(["met-1"]);
  });

  it("stores the learner's own images with their facts", async () => {
    const goal = store.createGoal({ kind: "course", statement: "Art history survey", weeklyHours: 3, targetLevel: "working", mode: "relaxed", language: "en" });
    const a = await art.addUpload(goal.id, { title: "Lecture slide 4", artist: "Artemisia Gentileschi", year: 1620, dateText: "c. 1620", medium: null }, JPEG, "image/jpeg");
    expect(a).toMatchObject({ source: "upload", credit: "Your image", yearStart: 1620 });
    expect(art.uploads(goal.id).map((x) => x.id)).toEqual([a.id]);
    // The same slide for a second goal is its own record: neither goal loses it.
    const other = store.createGoal({ kind: "course", statement: "Baroque seminar", weeklyHours: 2, targetLevel: "working", mode: "relaxed", language: "en" });
    const b = await art.addUpload(other.id, { title: "Seminar slide", artist: "Artemisia Gentileschi", year: 1620, dateText: null, medium: null }, JPEG, "image/jpeg");
    expect(b.id).not.toBe(a.id);
    expect(art.uploads(goal.id).map((x) => x.id)).toEqual([a.id]);
    await expect(art.addUpload(goal.id, { title: "x", artist: null, year: null, dateText: null, medium: null }, JPEG, "image/gif")).rejects.toThrow(/JPEG, PNG or WebP/);
  });
});

describe("identify grading", () => {
  const item = ArtItemSchema.parse({
    type: "identify", artworkId: "aic-16568", prompt: "Who painted this, and when?", solution: "Loose broken brushwork on water.", difficulty: 2,
    work: { title: "Water Lilies", artist: "Claude Monet", dateText: "1906", yearStart: 1906, yearEnd: 1906, medium: "Oil on canvas", credit: "AIC", pageUrl: null },
  }) as Extract<ReturnType<typeof ArtItemSchema.parse>, { type: "identify" }>;

  it("checks the surname and the year against the record, with partial credit", () => {
    expect(gradeIdentify(item, JSON.stringify({ artist: "monet", year: "1900" }))).toMatchObject({ correct: true, score: 1, grader: "deterministic" });
    expect(gradeIdentify(item, JSON.stringify({ artist: "Claude Monét", year: "1860" }))).toMatchObject({ correct: false, score: 0.75 }); // 46 years off: half credit
    expect(gradeIdentify(item, JSON.stringify({ artist: "Renoir", year: "1700" })).score).toBe(0);
    expect(artistKeys("Attributed to Jan van Eyck (Netherlandish, ca. 1390–1441)")).toEqual(["jan", "eyck"]);
    expect(artistKeys("Unknown artist")).toEqual([]);
  });

  it("names the artist, date and title only once the answer is right, so trying again means something", () => {
    expect(gradeIdentify(item, JSON.stringify({ artist: "Monet", year: "1860" })).feedback).toBe("The artist is right. Close on the date: within 50 years, but not 25.");
    expect(gradeIdentify(item, JSON.stringify({ artist: "Renoir", year: "1700" })).feedback).toBe("Not the artist. The date is off by more than 50 years.");
    expect(gradeIdentify(item, JSON.stringify({ artist: "Monet", year: "1900" })).feedback).toBe('Yes, Claude Monet. Dated 1906: close enough. It\'s "Water Lilies".');
    // The label and the How to tell stay hidden after a wrong answer, and show once right or revealed.
    const attempt = (kind: "answer" | "reveal", correct: boolean) => ({ id: 1, kind, response: null, working: null, score: correct ? 1 : 0, correct, feedback: null, model: null, ts: "", appeal: null });
    const row = (attempts: ReturnType<typeof attempt>[]) => publicItem({ id: "i1", conceptId: "c1", pack: "visual-art", type: "identify", body: item, difficulty: 2, model: null, createdAt: "", attempts, assessmentId: null, examOpen: false } as Parameters<typeof publicItem>[0]);
    expect(JSON.stringify(row([attempt("answer", false)]))).not.toMatch(/Monet|1906|Water Lilies|brushwork/);
    expect(row([attempt("answer", false), attempt("answer", true)])).toMatchObject({ artwork: { title: "Water Lilies" }, solution: "Loose broken brushwork on water." });
    expect(row([attempt("reveal", false)])).toMatchObject({ artwork: { title: "Water Lilies" } });
  });

  it("matches the names learners actually give, and survives odd answers", () => {
    expect(artistKeys("Pieter Bruegel, the elder")).toEqual(["pieter", "bruegel"]);
    expect(artistKeys("Hans Holbein the Younger")).toEqual(["hans", "holbein"]);
    expect(artistKeys("Henri de Toulouse-Lautrec")).toEqual(["henri", "toulouse", "lautrec"]);
    expect(artistKeys("Rembrandt Harmensz. van Rijn")).toContain("rembrandt");
    const bruegel = { ...item, work: { ...item.work!, artist: "Pieter Bruegel, the elder" } };
    expect(gradeIdentify(bruegel, JSON.stringify({ artist: "Bruegel", year: "1906" })).score).toBe(1);
    // A different artist sharing a first name doesn't count; particles don't matter.
    const gauguin = { ...item, work: { ...item.work!, artist: "Paul Gauguin" } };
    expect(gradeIdentify(gauguin, JSON.stringify({ artist: "Paul Cézanne", year: "1906" })).score).toBe(0.5);
    expect(gradeIdentify(gauguin, JSON.stringify({ artist: "Gauguin", year: "1906" })).score).toBe(1);
    const vanGogh = { ...item, work: { ...item.work!, artist: "Vincent van Gogh" } };
    expect(gradeIdentify(vanGogh, JSON.stringify({ artist: "Van Gogh", year: "1906" })).score).toBe(1);
    expect(gradeIdentify(vanGogh, JSON.stringify({ artist: "van", year: "1906" })).score).toBe(0.5);
    expect(gradeIdentify(item, "null")).toMatchObject({ score: 0, grader: "deterministic" });
    expect(gradeIdentify(item, JSON.stringify({ artist: "Monet", year: 1906 })).score).toBe(1);
    expect(parseYear("500 BC")).toBe(-500);
    expect(parseYear("-500")).toBe(-500);
    expect(parseYear("1880")).toBe(1880);
  });

  it("spots giveaways in prompts and hints", () => {
    expect(givesAway("Think of Monet's series paintings.", item.work!)).toBe(true);
    expect(givesAway("Look at how the water lilies float.", item.work!)).toBe(true); // the title
    expect(givesAway("Painted around 1906.", item.work!)).toBe(true);
    expect(givesAway("Look at the brushwork on the water.", item.work!)).toBe(false);
  });
});

describe("visual-art generation", () => {
  const goal = () => store.createGoal({ kind: "competence", statement: "Understand Impressionism", weeklyHours: 2, targetLevel: "working", mode: "relaxed", language: "en" });
  const writer = (items: unknown[]): Streamer => ({
    streamSimple: (_m, c: Context) =>
      (async function* (): AsyncGenerator<StreamEvent> {
        const sys = c.systemPrompt ?? "";
        const reply = sys.includes("museum search terms") ? { queries: ["monet water lilies"] } : { items };
        yield { type: "text_delta", delta: JSON.stringify(reply) };
        yield { type: "done", reason: "stop" };
      })(),
  });
  const run = async (items: unknown[]) => {
    const g = goal();
    const concept = store.concepts(g.id).find(() => true) ?? (store.addConcept(g.id, { title: "Monet's series paintings", pack: "visual-art", masteryCriteria: "Recognize Monet's late style" }), store.concepts(g.id)[0]!);
    return generateItems(artPack, { streamer: writer(items), config: ConfigSchema.parse({ models: { primary: "ollama/test" } }), art, goal: g, resolve: async () => ({ provider: { id: "ollama" } as never, modelId: "test", apiKey: "" }) }, { concept, count: 2, difficulty: 2, maxRounds: 1 });
  };

  it("writes questions only about works the museums returned, with facts from their records", async () => {
    const r = await run([
      { type: "identify", artworkId: "aic-16568", prompt: "Who painted this, and when?", solution: "Broken color on water.", hints: [], difficulty: 2 },
      { type: "analysis", artworkId: "met-1", prompt: "How does the bridge organize the space?", rubric: ["names the bridge as a framing device", "describes depth"], solution: "The arc frames the pond.", hints: [], difficulty: 2 },
      { type: "identify", artworkId: "made-up-1", prompt: "Who painted this?", solution: "Invented.", hints: [], difficulty: 2 },
    ]);
    expect(r.items.map((i) => i.artworkId)).toEqual(["aic-16568", "met-1"]);
    expect(r.items[0]!.work).toMatchObject({ artist: "Claude Monet", yearStart: 1906 });
    expect(r.rejected.map((x) => x.reason)).toContain("not one of the artworks found");
    const pub = artPack.publicView(r.items[0]!);
    expect(JSON.stringify(pub)).not.toMatch(/Monet|1906|Water Lilies/);
    expect(pub).toMatchObject({ image: "/api/art/aic-16568/image" });
  });

  it("rejects an identify question that gives the answer away", async () => {
    const r = await run([{ type: "identify", artworkId: "aic-16568", prompt: "When did Monet paint this?", solution: "Late work.", hints: [], difficulty: 2 }]);
    expect(r.items).toEqual([]);
    expect(r.rejected[0]!.reason).toMatch(/gives away/);
  });
});

describe("art API", () => {
  let server: Server;
  let base: string;
  beforeEach(async () => {
    await saveConfig(ConfigSchema.parse({ models: { primary: "ollama/test" } }), home);
    server = createGateway({ home, store, art, streamer: { streamSimple: () => (async function* () {})() } });
    base = `http://127.0.0.1:${await listen(server, 0)}`;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
  });

  it("serves images and takes uploads as base64 JSON", async () => {
    await art.search(["monet"]);
    const img = await fetch(`${base}/api/art/aic-16568/image`);
    expect(img.headers.get("content-type")).toBe("image/jpeg");
    expect((await fetch(`${base}/api/art/nope/image`)).status).toBe(404);

    const goal = store.createGoal({ kind: "course", statement: "Survey", weeklyHours: 2, targetLevel: "working", mode: "relaxed", language: "en" });
    const up = await fetch(`${base}/api/goals/${goal.slug}/art`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentType: "image/jpeg", data: JPEG.toString("base64"), title: "Slide 4", artist: "Gentileschi", year: 1620 }),
    });
    expect(up.status).toBe(200);
    const list = await (await fetch(`${base}/api/goals/${goal.slug}/art`)).json();
    expect(list.artworks[0]).toMatchObject({ title: "Slide 4", image: expect.stringMatching(/^\/api\/art\/upload-/) });
  });
});

/** A fake of Wikipedia and Wikimedia Commons beside the museums: two articles about works, one with a free picture. */
let wiki: "up" | "down" = "up";
const withWikimedia = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  if (!/wikipedia|wikimedia/.test(url.hostname)) return museums(input, init);
  fetches.push(String(input));
  if (wiki === "down") return new Response("You are making too many requests", { status: 429 });
  if (new Headers(init?.headers).get("user-agent") !== "OpenMente (https://github.com/joelpaulino/open-mente)") return new Response("who are you?", { status: 403 });
  const q = url.searchParams;
  if (url.hostname === "en.wikipedia.org" && q.get("list") === "search") {
    const about = q.get("srsearch") ?? "";
    return Response.json({ query: { search: /Meadow/.test(about) ? [{ title: "Madonna del Prato (Raphael)" }, { title: "Sfumato" }] : /Guernica/.test(about) ? [{ title: "Guernica (Picasso)" }] : /Parthenon/.test(about) ? [{ title: "Parthenon" }] : /Stele/.test(about) ? [{ title: "Stele of Hammurabi" }] : [] } });
  }
  if (url.hostname === "en.wikipedia.org") {
    // Asked for free pictures only (which is also what is given when nothing is said), Guernica has none; asked for any, it has its fair-use one.
    const free = q.get("pilicense") !== "any";
    return Response.json({
      query: {
        pages: {
          1: { title: "Madonna del Prato (Raphael)", description: "Painting by Raphael", pageimage: "Raphael_-_Madonna_in_the_Meadow.jpg", fullurl: "https://en.wikipedia.org/wiki/Madonna_del_Prato_(Raphael)" },
          2: { title: "Sfumato", description: "Painting technique", pageimage: "MonaLisa_sfumato.jpeg" },
          3: { title: "Guernica (Picasso)", description: "1937 painting by Pablo Picasso", ...(free ? {} : { pageimage: "Guernica_fair_use.jpg" }) },
          4: { title: "Parthenon", description: "Temple in Athens", pageimage: "Parthenon_photo.jpg", fullurl: "javascript:alert(1)" },
          5: { title: "Stele of Hammurabi", description: "Babylonian law code" },
        },
      },
    });
  }
  if (url.hostname === "commons.wikimedia.org") {
    const file = (title: string, pageid: number, license: string, mime = "image/jpeg") => ({
      pageid, index: pageid, title,
      imageinfo: [{ thumburl: `https://thumb.wikimedia.org/thumb/${pageid}.jpg`, descriptionurl: `https://commons.wikimedia.org/wiki/${title}`, mime, extmetadata: { LicenseShortName: { value: license }, ImageDescription: { value: "<b>Still life</b> by Paul Cézanne" } } }],
    });
    // A photograph of a building is free, but not public domain.
    if (q.get("titles")) return Response.json({ query: { pages: { 7: file(q.get("titles")!, 7, /photo/.test(q.get("titles")!) ? "CC BY-SA 4.0" : "Public domain") } } });
    if (/Guernica/.test(q.get("gsrsearch") ?? "")) return Response.json({ query: { pages: { 31: file("File:Picasso Guernica at the museum.jpg", 31, "Public domain") } } });
    if (/Parthenon/.test(q.get("gsrsearch") ?? "")) return Response.json({ query: { pages: { 32: file("File:The Parthenon in 1890.jpg", 32, "Public domain") } } });
    // A search: a file under a licence that needs credit, a scan that isn't a picture format we show, and one that will do.
    return Response.json({ query: { pages: { 21: file("File:Cezanne Basket of Apples photo.jpg", 21, "CC BY-SA 4.0"), 22: file("File:Cezanne Basket of Apples.tif", 22, "Public domain", "image/tiff"), 23: file("File:Cézanne - The Basket of Apples.jpg", 23, "Public domain") } } });
  }
  if (url.hostname === "thumb.wikimedia.org") return new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
  return new Response("not found", { status: 404 });
}) as typeof fetch;

describe("a work a tutor names (D89)", () => {
  beforeEach(() => {
    wiki = "up";
    art = new ArtLibrary(store.db, home, withWikimedia);
  });

  it("tells the work asked for from another of the same artist or name", () => {
    const rubens = { artist: "Peter Paul Rubens", title: "The Descent from the Cross" };
    expect(sameWork(rubens, { text: "The Descent from the Cross (Rubens, 1612–1614)" })).toBe(true);
    expect(sameWork(rubens, { text: "Descent from the Cross", artist: "Rembrandt van Rijn" })).toBe(false);
    expect(sameWork(rubens, { text: "The Raising of the Cross", artist: "Peter Paul Rubens" })).toBe(false);
    // Accents and word endings don't matter; a title of only small words names nothing.
    expect(sameWork({ artist: "Paul Cezanne", title: "Basket of Apples" }, { text: "Cézanne - The Basket of Apples" })).toBe(true);
    expect(sameWork({ artist: null, title: "The Of" }, { text: "The Of" })).toBe(false);
    // A number tells works apart, and a word isn't a longer word that starts the same.
    expect(sameWork({ artist: "Whistler", title: "Symphony in White, No. 1" }, { text: "Whistler - Symphony in White, No. 2" })).toBe(false);
    expect(sameWork({ artist: "Edward Hopper", title: "Night" }, { text: "Nighthawks by Edward Hopper" })).toBe(false);
    expect(sameWork({ artist: "Frans Hals", title: "Portrait" }, { text: "Portrait of Dalí", artist: "Philippe Halsman" })).toBe(false);
    expect(sameWork({ artist: "Hokusai", title: "The Great Wave" }, { text: "Great waves off Kanagawa, Hokusai" })).toBe(true);
    // A museum's title must also be mostly the title asked for.
    expect(sameWork({ artist: "Michelangelo", title: "David" }, { text: "The Young David Playing the Harp", artist: "After Michelangelo", title: true })).toBe(false);
    expect(sameWork({ artist: "Claude Monet", title: "Water Lilies" }, { text: "Water Lilies", artist: "Claude Monet", title: true })).toBe(true);
    // The one name an artist goes by; "unknown" is no name.
    expect(sameWork({ artist: "Rembrandt van Rijn", title: "The Night Watch" }, { text: "The Night Watch painting by Rembrandt" })).toBe(true);
    expect(sameWork({ artist: "Unknown", title: "Venus of Willendorf" }, { text: "Venus of Willendorf" })).toBe(true);
  });

  it("shows the picture of the work's Wikipedia article, and remembers it", async () => {
    const found = await art.find({ artist: "Raphael", title: "Madonna of the Meadow" });
    expect(found).toMatchObject({ id: "commons-7", source: "commons", title: "Madonna del Prato (Raphael)", artist: null, credit: "Wikimedia Commons, public domain", pageUrl: "https://en.wikipedia.org/wiki/Madonna_del_Prato_(Raphael)" });
    expect((await art.readImage("commons-7")).contentType).toBe("image/jpeg");
    fetches = [];
    expect((await art.find({ artist: "RAPHAEL", title: "madonna of the meadow" }))?.id).toBe("commons-7");
    expect(fetches).toEqual([]);
    // Practice never draws on what a tutor's reply was shown.
    expect((await art.search(["monet"])).every((w) => w.source !== "commons")).toBe(true);
  });

  it("looks in the museums, then among Commons files, keeping only public-domain pictures", async () => {
    expect(await art.find({ artist: "Claude Monet", title: "Water Lilies" })).toMatchObject({ id: "aic-16568", artist: "Claude Monet" });
    expect(await art.find({ artist: "Paul Cézanne", title: "The Basket of Apples" })).toMatchObject({ id: "commons-23", title: "Cézanne - The Basket of Apples" });
  });

  it("shows nothing for a work still in copyright, and nothing it isn't sure of", async () => {
    // Wikipedia's article has a picture that isn't free: Commons isn't searched, whatever a file there is marked as.
    expect(await art.find({ artist: "Pablo Picasso", title: "Guernica" })).toBeNull();
    expect(fetches.some((u) => u.includes("commons.wikimedia.org"))).toBe(false);
    // An article with no picture at all, or a free one that needs credit, says nothing: the search goes on.
    expect(await art.find({ artist: null, title: "Stele of Hammurabi" })).toBeNull();
    expect(fetches.some((u) => u.includes("gsrsearch"))).toBe(true);
    const parthenon = await art.find({ artist: null, title: "The Parthenon" });
    expect(parthenon).toMatchObject({ id: "commons-32", title: "The Parthenon in 1890" });
    expect(await art.find({ artist: "Nobody", title: "Zzyzx Qwerty" })).toBeNull();
    // Not found is remembered for a day.
    fetches = [];
    expect(await art.find({ artist: "Nobody", title: "Zzyzx Qwerty" })).toBeNull();
    expect(fetches).toEqual([]);
  });

  it("says so when a source couldn't be reached, remembers nothing, and looks again", async () => {
    wiki = "down";
    await expect(art.find({ artist: "Raphael", title: "Madonna of the Meadow" })).rejects.toThrow(/couldn't be reached/);
    // Without Wikipedia's word on it, a museum's record is still shown.
    expect((await art.find({ artist: "Claude Monet", title: "Water Lilies" }))?.id).toBe("aic-16568");
    wiki = "up";
    expect((await art.find({ artist: "Raphael", title: "Madonna of the Meadow" }))?.id).toBe("commons-7");
  });

  it("looks a work up once when it is asked for twice at once, and keeps only web addresses", async () => {
    const [a, b] = await Promise.all([art.find({ artist: "Raphael", title: "Madonna of the Meadow" }), art.find({ artist: "raphael", title: "Madonna of the Meadow." })]);
    expect(a?.id).toBe(b?.id);
    expect(fetches.filter((u) => u.includes("list=search"))).toHaveLength(1);
    expect((await art.find({ artist: null, title: "The Parthenon" }))?.pageUrl).toMatch(/^https:\/\/commons\.wikimedia\.org\//);
  });

  it("answers the page's question with the image's address, or nothing", async () => {
    const server = createGateway({ home, store, art, streamer: { streamSimple: () => (async function* () {})() } });
    const base = `http://127.0.0.1:${await listen(server, 0)}`;
    try {
      const ask = (body: unknown) => fetch(`${base}/api/art/find`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const got = await (await ask({ artist: "Raphael", title: "Madonna of the Meadow" })).json();
      expect(got.artwork).toMatchObject({ id: "commons-7", image: "/api/art/commons-7/image" });
      expect((await fetch(`${base}${got.artwork.image}`)).status).toBe(200);
      expect((await (await ask({ artist: "Nobody", title: "Zzyzx" })).json()).artwork).toBeNull();
      expect((await ask({ title: "" })).status).toBe(400);
      // A link or an image on another site's page can't set a lookup off.
      expect((await fetch(`${base}/api/art/find?title=Mona+Lisa`)).status).toBe(404);
      // The sources unreachable: not "no such work".
      wiki = "down";
      expect((await ask({ artist: "Raphael", title: "The School of Athens" })).status).toBe(503);
    } finally {
      await new Promise((done) => server.close(done));
    }
  });
});
