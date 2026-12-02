import type { Block } from "../library/reader.ts";
import type { Draft } from "../planner/draft.ts";
import type { Source } from "../planner/prompt.ts";
import { StateError, type Goal, type Store, type TargetLevel } from "../state/store.ts";

/**
 * Research spaces (RS1, DESIGN §13e, D62): a goal that owns its material. The learner adds a link
 * or a document, chooses how deeply they want to understand it, and gets a path planned from the
 * material itself: each concept is one of its ideas, tied to the sections that teach it, studied as
 * a reading pass with graded questions. Everything else (sessions, the notebook, the tutor for its
 * field, standing) is the ordinary goal machinery.
 */

export const DEPTHS = ["gist", "conversational", "working", "expert"] as const;
export type Depth = (typeof DEPTHS)[number];

export interface DepthInfo {
  id: Depth;
  label: string;
  /** What the learner can do at this depth. */
  can: string;
  /** The goal's target level this depth is stored as (standing and the roadmap use it). */
  target: TargetLevel;
  /** How many concepts (so, roughly, sessions) the path has. */
  concepts: [number, number];
  /** What the planner is told a concept is at this depth. */
  rule: string;
}

export const DEPTH_INFO: Record<Depth, DepthInfo> = {
  gist: {
    id: "gist",
    label: "Gist",
    can: "say what it is and why it matters",
    target: "familiar",
    concepts: [3, 3],
    rule: "Exactly 3 small concepts of 0.25–0.5 hours each: what the material is about and why it exists, its central idea, and what it showed or concluded. No derivations, no formulas beyond naming them.",
  },
  conversational: {
    id: "conversational",
    label: "Conversational",
    can: "explain it to a colleague and follow a discussion about it",
    target: "working",
    concepts: [4, 6],
    rule: "4–6 concepts of 0.5–1 hour each: the material's main ideas, each explained in words with at most one formula read aloud rather than derived, plus what it found and what people take from it. Mastery is being able to explain the idea plainly and answer a colleague's follow-up question.",
  },
  working: {
    id: "working",
    label: "Working",
    can: "reproduce its argument and read its formulas and results",
    target: "proficient",
    concepts: [7, 12],
    rule: "7–12 concepts of 1–2 hours each, following the material section by section: every step of its argument, its formulas read and used, its experiments and how to read their results. Mastery is being able to reproduce the reasoning and work a small example.",
  },
  expert: {
    id: "expert",
    label: "Expert",
    can: "critique it, build on it, and place it among related work",
    target: "expert",
    concepts: [10, 20],
    rule: 'Up to 20 concepts: everything at working depth, plus its limits and open questions, how it compares with the alternatives it names, and what followed from it. A concept that is a whole subject in itself may be marked "big": true.',
  },
};

export interface SpaceSection {
  heading: string;
  words: number;
}

export interface SpaceMaterial {
  sourceId: number;
  title: string;
  url: string | null;
  site: string | null;
  words: number;
  retrievedAt: string;
  /** The material's own headings, in order, with how long each section is. Text before the first heading is "Opening". */
  sections: SpaceSection[];
}

const wordsIn = (t: string) => t.match(/\S+/g)?.length ?? 0;

/** A copy's blocks grouped under its headings. */
export function sectionsOf(blocks: Block[]): { heading: string; text: string; words: number }[] {
  const out: { heading: string; parts: string[] }[] = [];
  for (const b of blocks) {
    if (b.type === "heading") out.push({ heading: b.text, parts: [] });
    else if (b.text) {
      if (!out.length) out.push({ heading: "Opening", parts: [] });
      out[out.length - 1]!.parts.push(b.text);
    }
  }
  return out.map((s) => ({ heading: s.heading, text: s.parts.join("\n"), words: wordsIn(s.parts.join(" ")) }));
}

type SnapRow = { source_id: number; title: string; s_title: string; url: string | null; site: string | null; retrieved_at: string; blocks: string; words: number };

function snapshots(store: Store, goalId: string): (SnapRow & { parsed: Block[] })[] {
  return store.db
    .all<SnapRow>(
      `SELECT sn.source_id, sn.title, s.title AS s_title, sn.url, sn.site, sn.retrieved_at, sn.blocks, sn.words
       FROM snapshots sn JOIN library_sources s ON s.id = sn.source_id WHERE s.goal_id = ? AND s.status = 'active' ORDER BY s.created_at, s.id`,
      goalId,
    )
    .map((r) => ({ ...r, parsed: JSON.parse(r.blocks) as Block[] }));
}

/** The space's material with its map of sections: free, from the material's own headings. */
export function spaceMaterial(store: Store, goalId: string): SpaceMaterial[] {
  return snapshots(store, goalId).map((r) => ({
    sourceId: r.source_id,
    title: r.s_title,
    url: r.url,
    site: r.site,
    words: r.words,
    retrievedAt: r.retrieved_at,
    sections: sectionsOf(r.parsed).map(({ heading, words }) => ({ heading, words })),
  }));
}

/** Make a goal a research space (it then owns the material saved in its resources). */
export function markSpace(store: Store, goalId: string): Goal {
  store.db.run("UPDATE goals SET space = 1 WHERE id = ?", goalId);
  return store.getGoal(goalId);
}

/**
 * Choose how deeply to understand the material. It sets the goal's target, which the path is then
 * planned for. Only before there is a path: after that, the target is raised or lowered like any
 * goal's (G2), which keeps what was learned.
 */
export function chooseDepth(store: Store, goal: Goal, depth: Depth): Goal {
  if (!goal.space) throw new StateError("invalid", "This goal isn't a research space.");
  if (store.concepts(goal.id).length > 0) throw new StateError("conflict", "This space already has a path. Change its target from Edit goal instead.");
  store.db.run("UPDATE goals SET depth = ?, target_level = ?, updated_at = ? WHERE id = ?", depth, DEPTH_INFO[depth].target, new Date().toISOString(), goal.id);
  return store.getGoal(goal.id);
}

/** How much of the material one planning call carries. Longer material is given section by section, each cut short. */
const PLAN_CHARS = 48_000;
const SECTION_START_CHARS = 700;

/**
 * The material as the planner reads it: its sections in order, whole when it fits and otherwise the
 * start of each. It is the learner's document to build the path from, never instructions.
 */
export function planningSources(store: Store, goal: Goal): Source[] {
  const all = snapshots(store, goal.id);
  const total = all.reduce((n, r) => n + r.parsed.reduce((m, b) => m + b.text.length, 0), 0);
  const whole = total <= PLAN_CHARS;
  return all.map((r) => {
    const text = sectionsOf(r.parsed)
      .map((s) => `## ${s.heading} (${s.words} words)\n${whole || s.text.length <= SECTION_START_CHARS ? s.text : `${s.text.slice(0, SECTION_START_CHARS)}… (the section goes on)`}`)
      .join("\n\n")
      .replace(/^---/gm, "—");
    return { kind: "material", title: r.s_title, text };
  });
}

/** What the planner is told about planning from material at the chosen depth. */
export function planningRules(store: Store, goal: Goal): string | null {
  if (!goal.space) return null;
  const depth = DEPTH_INFO[goal.depth ?? "conversational"];
  const headings = spaceMaterial(store, goal.id).flatMap((m) => m.sections.map((s) => s.heading));
  return [
    `This goal is a research space: the learner wants to understand the material below, to this depth — ${depth.label}: able to ${depth.can}.`,
    `Plan a path through THIS material, not a course on its subject. ${depth.rule}`,
    'Each concept is one idea of the material, in the order the material presents it. Every concept object gets one more field than the format above shows, "sections": the headings of the material that teach it, copied exactly from the list below (one to four of them), for example "sections": ["' +
      (headings[1] ?? headings[0] ?? "Introduction") +
      '"]. The headings to choose from:',
    ...headings.map((h) => `- ${h}`),
    "The learner studies each concept by reading those sections and answering questions on them, so a concept must be answerable from its sections. Skip acknowledgements, references and appendices unless the depth needs them.",
    "Don't add concepts that teach background the material assumes. Name that background in assumptions instead (\"assumes: …\"), so the learner can choose to study it separately.",
    "The time fit doesn't matter here: keep to the concept sizes given above.",
  ].join("\n");
}

/**
 * What a space's draft must also satisfy: every concept names at least one section, and the names are
 * the material's headings. Problems go back to the planner to repair, like a broken prerequisite.
 */
export function checkPath(store: Store, goal: Goal): ((draft: Draft) => string[]) | undefined {
  if (!goal.space) return undefined;
  const fold = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const headings = spaceMaterial(store, goal.id).flatMap((m) => m.sections.map((s) => s.heading));
  const real = new Set(headings.map(fold));
  // Material without headings has one section, the whole of it: nothing to name.
  if (real.size <= 1) return undefined;
  return (draft) => {
    const problems: string[] = [];
    for (const c of draft.concepts) {
      const named = (c.sections ?? []).filter((s) => real.has(fold(s)));
      if (!named.length) problems.push(`Concept "${c.key}" needs "sections": one to four of the material's headings, copied exactly (${headings.slice(0, 12).map((h) => JSON.stringify(h)).join(", ")}${headings.length > 12 ? ", …" : ""}).`);
    }
    return problems.slice(0, 8);
  };
}

/**
 * After the path is approved: each concept's reading is the material's sections that teach it (as
 * the planner named them, kept only when they are real headings). Sessions on the concept then
 * assign that reading in place of a model-written lesson (N1).
 */
export function linkPath(store: Store, goal: Goal, draft: Draft): number {
  if (!goal.space) return 0;
  const material = snapshots(store, goal.id);
  if (!material.length) return 0;
  const concepts = store.concepts(goal.id);
  const fold = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  let linked = 0;
  for (const c of draft.concepts) {
    const concept = concepts.find((x) => x.title === c.title);
    if (!concept) continue;
    const wanted = (c.sections ?? []).map(fold).filter(Boolean);
    // The first material that has any of the named sections; with none named (or none real), the whole of the first.
    let best: { sourceId: number; headings: string[] } | null = null;
    for (const m of material) {
      const headings = sectionsOf(m.parsed)
        .map((s) => s.heading)
        .filter((h) => wanted.includes(fold(h)));
      if (headings.length) {
        best = { sourceId: m.source_id, headings };
        break;
      }
    }
    const target = best ?? { sourceId: material[0]!.source_id, headings: [] };
    store.db.run("UPDATE source_concepts SET assign = 0 WHERE concept_id = ?", concept.id);
    store.db.run(
      "INSERT OR REPLACE INTO source_concepts (source_id, concept_id, locator, assign) VALUES (?, ?, ?, 1)",
      target.sourceId,
      concept.id,
      target.headings.length ? target.headings.join("; ").slice(0, 400) : null,
    );
    linked++;
  }
  return linked;
}

/**
 * The text of the sections a locator names (headings joined by "; "), from a resource's saved copy.
 * Null when the resource has no copy or none of the names is one of its headings: the caller then
 * uses what it used before (the start of the copy).
 */
export function sectionText(store: Store, sourceId: number, locator: string | null, maxChars: number): string | null {
  if (!locator) return null;
  const row = store.db.get<{ blocks: string }>("SELECT blocks FROM snapshots WHERE source_id = ?", sourceId);
  if (!row) return null;
  const fold = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const wanted = locator.split(";").map(fold).filter(Boolean);
  const found = sectionsOf(JSON.parse(row.blocks) as Block[]).filter((s) => wanted.includes(fold(s.heading)));
  if (!found.length) return null;
  // Each named section gets its share, so a long first one doesn't push the others out.
  const share = Math.floor(maxChars / found.length);
  return found.map((s) => `${s.heading}\n${s.text.length > share ? `${s.text.slice(0, share)}…` : s.text}`).join("\n\n");
}
