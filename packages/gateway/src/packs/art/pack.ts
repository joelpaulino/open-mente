import { z } from "zod";
import type { Artwork } from "../../art/library.ts";
import { gradeOpenAnswer } from "../../session/grading.ts";
import { jsonCall } from "../../session/llm.ts";
import type { GradeResult, Pack, PackContext } from "../types.ts";

const common = {
  /** Which work: an id from the candidates the gateway found ("aic-16568"). */
  artworkId: z.string().trim().min(3).max(80),
  prompt: z.string().trim().min(5).max(2000),
  solution: z.string().trim().min(5).max(6000),
  hints: z.array(z.string().trim().min(2).max(600)).max(4).default([]),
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
const AnalysisSchema = z.object({ type: z.literal("analysis"), ...common, rubric: z.array(z.string().trim().min(3).max(300)).min(2).max(5) });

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
const ANONYMOUS = /\b(unknown|anonymous|unidentified)\b/i;

/** The name a learner must give: the surname (last word), ignoring "attributed to", "workshop of", dates in brackets. */
export function artistKey(artist: string | null): string | null {
  if (!artist || ANONYMOUS.test(artist)) return null;
  const words = norm(artist.replace(/\(.*?\)/g, "").replace(/\b(attributed to|workshop of|circle of|follower of|after|school of)\b/gi, "")).split(" ").filter(Boolean);
  return words.at(-1) ?? null;
}

/** How close a guessed year must be: ±50 years (routine), ±25, ±10 (challenging); half credit within twice that. */
const TOLERANCE = { 1: 50, 2: 25, 3: 10 } as const;

export function gradeIdentify(item: Extract<ArtItem, { type: "identify" }>, response: string): GradeResult {
  const work = item.work!;
  let answer: { artist?: string; year?: string };
  try {
    answer = JSON.parse(response) as { artist?: string; year?: string };
  } catch {
    answer = { artist: response };
  }
  const parts: { score: number; note: string }[] = [];
  const key = artistKey(work.artist);
  if (key) {
    const ok = norm(answer.artist ?? "").split(" ").includes(key);
    parts.push({ score: ok ? 1 : 0, note: ok ? `Yes, ${work.artist}.` : `The artist is ${work.artist}.` });
  }
  if (work.yearStart !== null) {
    const year = Number.parseInt((answer.year ?? "").replace(/[^\d-]/g, ""), 10);
    const lo = work.yearStart;
    const hi = work.yearEnd ?? work.yearStart;
    const off = Number.isFinite(year) ? (year < lo ? lo - year : year > hi ? year - hi : 0) : Infinity;
    const tol = TOLERANCE[item.difficulty as 1 | 2 | 3] ?? 25;
    const score = off <= tol ? 1 : off <= tol * 2 ? 0.5 : 0;
    const when = work.dateText ?? String(lo);
    parts.push({ score, note: score === 1 ? `Dated ${when}: close enough.` : score > 0 ? `Dated ${when}: you're within ${tol * 2} years.` : `It's dated ${when}.` });
  }
  if (parts.length === 0) return { correct: false, score: 0, feedback: "This work has no artist or date on record.", grader: "deterministic" };
  const score = parts.reduce((s, p) => s + p.score, 0) / parts.length;
  return { correct: score === 1, score, feedback: `${parts.map((p) => p.note).join(" ")} It's "${work.title}".`, grader: "deterministic" };
}

async function gather(ctx: PackContext, concept: { title: string; masteryCriteria: string }) {
  if (!ctx.art) return null;
  const { value } = await jsonCall(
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
  );
  const found = await ctx.art.search(value.queries);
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
      if (!artistKey(work.artist) && work.yearStart === null) return { reason: "the work has no known artist or date to identify" };
      const prompt = norm(item.prompt);
      const key = artistKey(work.artist);
      if ((key && prompt.split(" ").includes(key)) || (work.yearStart !== null && prompt.includes(String(work.yearStart))) || prompt.includes(norm(work.title))) {
        return { reason: "the question gives away the answer" };
      }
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
  expectedText: (item) => (item.type === "identify" ? `${item.work?.artist ?? "?"}, ${item.work?.dateText ?? "?"}` : item.solution),
};
