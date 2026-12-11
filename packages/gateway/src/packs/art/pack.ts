import { z } from "zod";
import type { Artwork } from "../../art/library.ts";
import { gradeOpenAnswer } from "../../session/grading.ts";
import { jsonCall } from "../../session/llm.ts";
import type { GradeResult, Pack, PackContext } from "../types.ts";
import { atMost, text as lenientText } from "../../lenient.ts";
import { audienceLines } from "../../learner/band.ts";

const common = {
  /** Which work: an id from the candidates the gateway found ("aic-16568"). */
  artworkId: z.string().trim().min(3).max(80),
  prompt: z.string().trim().min(5).max(2000),
  solution: lenientText(6000, 5),
  hints: atMost(4, lenientText(600, 2)).default([]),
  difficulty: z.coerce.number().int().min(1).max(3).catch(2),
  /** Copied from the museum record (or the learner's upload) at verification; never trusted from the model. */
  work: z
    .object({
      title: z.string(),
      artist: z.string().nullable(),
      dateText: z.string().nullable(),
      yearStart: z.number().nullable(),
      yearEnd: z.number().nullable(),
      medium: z.string().nullable(),
      credit: z.string(),
      pageUrl: z.string().nullable(),
    })
    .optional(),
};

/** Slide ID: name the artist and the date of the work shown. Graded by code against the record. */
const IdentifySchema = z.object({ type: z.literal("identify"), ...common });
/** Formal analysis of the work shown, graded against a rubric. */
const AnalysisSchema = z.object({ type: z.literal("analysis"), ...common, rubric: atMost(5, lenientText(300, 3)).refine((a) => a.length >= 2, "at least two rubric lines") });

export const ArtItemSchema = z.discriminatedUnion("type", [IdentifySchema, AnalysisSchema]);
export type ArtItem = z.infer<typeof ArtItemSchema>;
type Work = NonNullable<ArtItem["work"]>;

const SYSTEM = `You write practice questions for OpenMente, a personal art history tutor. Every question is about one real artwork from the list you're given; the learner sees its image.

Return ONLY a JSON object in a \`\`\`json code block: { "items": [ ... ] }. Each item is one of:

1. Identify (slide ID): the learner names the artist and the date.
{ "type": "identify", "artworkId": "aic-16568", "prompt": "Who painted this, and about when?", "solution": "The visual clues that point to the artist and period: brushwork, palette, subject, format.", "hints": ["Look at how the water is painted."], "difficulty": 2 }

2. Formal analysis:
{ "type": "analysis", "artworkId": "met-437133", "prompt": "How does the composition lead your eye through this painting?", "rubric": ["names a specific compositional device", "points to where it is in the work", "connects it to the effect on the viewer"], "solution": "A model answer.", "hints": [], "difficulty": 2 }

Rules:
- Use only artworkIds from the list. Never invent works or facts about them.
- An identify prompt asks only who made the work and about when (that's all that is graded); it must not name the artist, the title or the date. Put the visual clues in the solution, not the prompt.
- Analysis questions ask about what can be seen (composition, color, line, light, space, technique, subject) and, at higher difficulty, its context. Rubrics have 2–4 points a grader can check.
- Identify items only for works with a known artist or date. Practice the concept described; vary the works.
- Write in the learner's language.`;

const QueriesSchema = z.object({ queries: z.array(z.string().trim().min(2).max(80)).min(1).max(4) });

const workOf = (a: Artwork): Work => ({
  title: a.title, artist: a.artist, dateText: a.dateText, yearStart: a.yearStart, yearEnd: a.yearEnd, medium: a.medium, credit: a.credit, pageUrl: a.pageUrl,
});

const line = (a: Artwork) => `[${a.id}] "${a.title}" — ${a.artist ?? "unknown artist"}, ${a.dateText ?? "undated"}${a.medium ? `, ${a.medium}` : ""}`;

const norm = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9\s-]/g, " ").replace(/\s+/g, " ").trim();
/** Words of a name, splitting hyphenated surnames ("toulouse-lautrec" → toulouse, lautrec). */
const words = (s: string) => norm(s).split(/[\s-]+/).filter(Boolean);
const ANONYMOUS = /\b(unknown|anonymous|unidentified)\b/i;
const PARTICLES = new Set(["van", "von", "de", "der", "den", "du", "des", "la", "le", "di", "da", "del", "della", "dei", "y", "the", "and", "of", "st", "saint"]);
const SUFFIX = /,?\s*(the\s+)?(elder|younger)\b|,?\s*\b(jr|sr|ii|iii|iv)\b\.?/gi;
const ATTRIBUTION = /\b(attributed to|workshop of|studio of|circle of|follower of|followers of|manner of|style of|after|school of|copy after)\b/gi;

/**
 * The parts of an artist's name a learner may give: any significant word ("Bruegel" for "Pieter
 * Bruegel, the elder", "Rembrandt" or "Rijn", "Lautrec"), ignoring attributions, dates in
 * brackets, generational suffixes and particles like "van". Empty when the artist is unknown.
 */
export function artistKeys(artist: string | null): string[] {
  if (!artist || ANONYMOUS.test(artist)) return [];
  const cleaned = artist.replace(/\(.*?\)/g, " ").replace(ATTRIBUTION, " ").replace(SUFFIX, " ");
  return [...new Set(words(cleaned).filter((w) => w.length >= 3 && !PARTICLES.has(w) && !/^\d+$/.test(w)))];
}

/** "1880" → 1880; "500 BC", "500 BCE", "-500" → -500; anything else → NaN. */
export function parseYear(text: unknown): number {
  const t = String(text ?? "").trim();
  const n = Number.parseInt(t.replace(/[^\d-]/g, ""), 10);
  if (!Number.isFinite(n)) return Number.NaN;
  return /\bb\.?\s?c\.?(e\.?)?\b/i.test(t) && n > 0 ? -n : n;
}

const formatYear = (y: number) => (y < 0 ? `${-y} BCE` : String(y));
/** "1906", or the years when the record's date text says nothing ("n.d."). */
const when = (w: Work) => (w.dateText && !/^\s*n\.?\s*d\.?\s*$/i.test(w.dateText) ? w.dateText : w.yearStart !== null ? formatYear(w.yearStart) : "undated");

/** How close a guessed year must be: ±50 years (routine), ±25, ±10 (challenging); half credit within twice that. */
const TOLERANCE = { 1: 50, 2: 25, 3: 10 } as const;

export function gradeIdentify(item: Extract<ArtItem, { type: "identify" }>, response: string): GradeResult {
  const work = item.work!;
  let parsed: unknown;
  try {
    parsed = JSON.parse(response);
  } catch {
    parsed = { artist: response };
  }
  const answer = parsed && typeof parsed === "object" ? (parsed as { artist?: unknown; year?: unknown }) : {};
  // `note` names the answer; `hint`, said while the answer is still wrong, doesn't.
  const parts: { score: number; note: string; hint: string }[] = [];
  const keys = artistKeys(work.artist);
  if (keys.length) {
    // Every name word the learner gives must belong to the artist ("Claude", "Monet", "Van Gogh"),
    // so a different artist who shares a first name ("Paul Cézanne" for Gauguin) doesn't count.
    const given = words(String(answer.artist ?? "")).filter((w) => w.length >= 3 && !PARTICLES.has(w));
    const ok = given.length > 0 && given.every((w) => keys.includes(w));
    parts.push({ score: ok ? 1 : 0, note: `Yes, ${work.artist}.`, hint: ok ? "The artist is right." : "Not the artist." });
  }
  if (work.yearStart !== null) {
    const year = parseYear(answer.year);
    const lo = work.yearStart;
    const hi = work.yearEnd ?? work.yearStart;
    const off = Number.isFinite(year) ? (year < lo ? lo - year : year > hi ? year - hi : 0) : Infinity;
    const tol = TOLERANCE[item.difficulty as 1 | 2 | 3] ?? 25;
    const score = off <= tol ? 1 : off <= tol * 2 ? 0.5 : 0;
    parts.push({ score, note: `Dated ${when(work)}: close enough.`, hint: score === 1 ? "The date is close enough." : score > 0 ? `Close on the date: within ${tol * 2} years, but not ${tol}.` : `The date is off by more than ${tol * 2} years.` });
  }
  if (parts.length === 0) return { correct: false, score: 0, feedback: "This work has no artist or date on record.", grader: "deterministic" };
  const score = parts.reduce((s, p) => s + p.score, 0) / parts.length;
  // A wrong answer names nothing, so trying again means something; the answer shows once right or on Show solution.
  if (score < 1) return { correct: false, score, feedback: parts.map((p) => p.hint).join(" "), grader: "deterministic" };
  return { correct: true, score, feedback: `${parts.map((p) => p.note).join(" ")} It's "${work.title}".`, grader: "deterministic" };
}

/** Does this text give away the work: an artist name word, its year, or its title? */
export function givesAway(text: string, work: Work): boolean {
  const t = norm(text);
  const ws = words(text);
  if (artistKeys(work.artist).some((k) => ws.includes(k))) return true;
  if (work.yearStart !== null && Math.abs(work.yearStart) >= 100 && new RegExp(`(^|\\D)${Math.abs(work.yearStart)}(\\D|$)`).test(t)) return true;
  const title = norm(work.title);
  return title.length >= 4 && t.includes(title);
}

async function gather(ctx: PackContext, concept: { title: string; masteryCriteria: string }) {
  if (!ctx.art) return null;
  // If the model can't suggest search terms, search the concept's own title rather than giving up.
  const suggested = await jsonCall(
    ctx,
    "drill",
    "practice",
    "You suggest museum search terms. Reply ONLY with JSON in a ```json code block: { \"queries\": [\"...\"] }.",
    [
      `Concept: ${concept.title}`,
      `Mastery means: ${concept.masteryCriteria}`,
      `Learner's goal: ${ctx.goal.statement}`,
      "Give 2–4 short search terms (artists, movements, specific famous works) that would find public-domain artworks in the Art Institute of Chicago and the Met collections to practice this concept on. English, no quotes or operators.",
    ].join("\n"),
    QueriesSchema,
    { maxTokens: 2000 },
  ).catch(() => null);
  const found = await ctx.art.search(suggested?.value.queries ?? [concept.title]).catch(() => []);
  const works = [...ctx.art.uploads(ctx.goal.id), ...found].slice(0, 16);
  if (works.length < 2) return null;
  return {
    prompt: `Artworks you may use (only these):\n${works.map(line).join("\n")}`,
    material: new Map(works.map((w) => [w.id, w])),
  };
}

/** Visual art (P2b, D23): slide ID graded by code against museum records; formal analysis by rubric. */
export const artPack: Pack<ArtItem> = {
  id: "visual-art",
  types: ["identify", "analysis"],
  schema: ArtItemSchema,
  system: SYSTEM,
  needsVerifier: false,
  gather,
  userPrompt: ({ goal, concept, count, difficulty, types, avoid, material }) =>
    [
      `Learner's goal: ${goal.statement} (target: ${goal.targetLevel}${goal.targetNote ? ` — ${goal.targetNote}` : ""})`,
      `Learner's language: ${goal.language}`,
      ...audienceLines(goal),
      `Concept: ${concept.title}`,
      `Mastery means: ${concept.masteryCriteria}`,
      material ?? null,
      `Write ${count} questions at difficulty ${difficulty}, each about a different work where possible. Allowed types: ${types.join(", ")}.`,
      avoid.length ? `Don't repeat these existing questions:\n${avoid.map((p) => `- ${p.slice(0, 160)}`).join("\n")}` : null,
      "Reply with the JSON only.",
    ]
      .filter(Boolean)
      .join("\n"),

  async verify(item, ctx) {
    const works = ctx.material as Map<string, Artwork> | undefined;
    const artwork = works?.get(item.artworkId);
    if (!artwork || !ctx.art) return { reason: "not one of the artworks found" };
    const work = workOf(artwork);
    if (item.type === "identify") {
      if (!artistKeys(work.artist).length && work.yearStart === null) return { reason: "the work has no known artist or date to identify" };
      // Hints show before answering too.
      if ([item.prompt, ...item.hints].some((t) => givesAway(t, work))) return { reason: "the question or a hint gives away the answer" };
    }
    // The image must actually download before a learner is shown the question.
    try {
      await ctx.art.image(artwork.id);
    } catch (err) {
      return { reason: `image unavailable: ${(err as Error).message}` };
    }
    return { item: { ...item, work } };
  },

  async grade(item, response, ctx) {
    if (item.type === "identify") return gradeIdentify(item, response);
    const w = item.work!;
    const about = `About the artwork shown: "${w.title}" by ${w.artist ?? "an unknown artist"}, ${w.dateText ?? "undated"}${w.medium ? `, ${w.medium}` : ""}.`;
    const g = await gradeOpenAnswer(ctx, ctx.goal, { question: `${about}\n${item.prompt}`, rubric: item.rubric }, response, []);
    return { correct: g.score >= 0.8, score: g.score, feedback: g.feedback, grader: "llm", model: g.model };
  },

  appealable: (item) => item.type === "analysis",

  publicView(item) {
    const w = item.work;
    const base = { type: item.type, prompt: item.prompt, hints: item.hints, difficulty: item.difficulty, image: `/api/art/${encodeURIComponent(item.artworkId)}/image`, credit: w?.credit ?? "" };
    // Identify hides who and when until answered; analysis shows the label like a museum wall.
    return item.type === "identify" ? { ...base, medium: w?.medium ?? null } : { ...base, artwork: w ?? null, rubric: item.rubric };
  },

  revealView: (item) => (item.type === "identify" ? { artwork: item.work ?? null } : {}),
  expectedText: (item) => (item.type === "identify" ? `${item.work?.artist ?? "?"}, ${item.work ? when(item.work) : "?"}` : item.solution),
};
