import { z } from "zod";
import { secondOpinionConfig } from "../api/practice.ts";
import type { Config } from "../config.ts";
import type { ModelTarget, Streamer } from "../models/runtime.ts";
import { gradeOpenAnswer } from "../session/grading.ts";
import { jsonCall } from "../session/llm.ts";
import { StateError, type Store } from "../state/store.ts";
import { SHOWN_CONCEPTS } from "../state/store.ts";
import { withUsage } from "../usage/scope.ts";
import { standingView, topicsAbove } from "./view.ts";
import { atMost, text } from "../lenient.ts";
import { audienceLines } from "../learner/band.ts";

/**
 * Connection questions (N2, DESIGN §13b): learning is also making links. Code picks two concepts
 * the learner has mastered by graded evidence — from different subfields, or from different goals
 * in one subfield — a model writes a question whose answer is the connection between them, and the
 * answer is graded by rubric (a second opinion on request). The result is evidence for the link
 * only: it is stored here and never touches either concept's mastery or standing.
 */

/** A link counts as proven at this score. */
export const LINK_PROVEN = 0.8;

export interface ConceptRef {
  id: string;
  title: string;
  field: string;
  subfield: string;
  goalSlug: string;
}

export interface Connection {
  id: number;
  a: ConceptRef;
  b: ConceptRef;
  status: "open" | "answered";
  question: string;
  rubric: string[];
  /** A model answer; null until the learner has answered. */
  reference: string | null;
  response: string | null;
  score: number | null;
  feedback: string | null;
  proven: boolean;
  /** A second opinion was given; this was the first grade. */
  originalScore: number | null;
  /** The first grade came from a model, and no second opinion has been asked yet. */
  appealable: boolean;
  createdAt: string;
  answeredAt: string | null;
}

type Row = {
  id: number;
  concept_a: string;
  concept_b: string;
  status: "open" | "answered" | "none";
  question: string | null;
  rubric: string | null;
  reference: string | null;
  created_at: string;
  response: string | null;
  score: number | null;
  feedback: string | null;
  grader_model: string | null;
  answered_at: string | null;
  original_score: number | null;
  appealed_at: string | null;
};

export interface ConnectionDeps {
  store: Store;
  streamer: Streamer;
  config: () => Promise<Config>;
  resolve?: (ref: string, config: Config) => Promise<ModelTarget>;
  now?: () => Date;
}

const QuestionSchema = z.union([
  z.object({ none: z.literal(true) }),
  z.object({
    question: text(1200, 15),
    rubric: atMost(4, text(300, 3)).refine((a) => a.length >= 2, "at least two rubric lines"),
    reference: text(3000, 20),
  }),
]);

const QUESTION_SYSTEM = `You write one connection question for OpenMente, a personal tutor. The learner has mastered two concepts separately; the question asks them to connect the two.

A good connection question can only be answered well by someone who understands both concepts, and its answer IS the link between them: a shared structure, one as a special case, tool or generalisation of the other, an analogy that holds (and where it breaks), or a problem that needs both. Ask one focused question, answerable in a paragraph or two. Don't ask for two separate definitions.

Return ONLY a JSON object in a \`\`\`json code block:
{ "question": "...", "rubric": ["2–4 points a good answer must make, at least one of which is the connection itself"], "reference": "A model answer in a short paragraph." }

If there is no genuine, non-trivial connection between the two concepts, don't force one: return { "none": true }.
Write in the learner's language. LaTeX in $...$ is fine.`;

export class Connections {
  readonly #d: ConnectionDeps;
  constructor(deps: ConnectionDeps) {
    this.#d = deps;
  }

  #now(): Date {
    return this.#d.now?.() ?? new Date();
  }

  /** Concepts mastered by graded evidence (as standing counts them), with where they sit. */
  #mastered(): ConceptRef[] {
    const seen = new Map<string, ConceptRef>();
    for (const f of standingView(this.#d.store, this.#now())) {
      for (const s of f.subfields) {
        for (const r of s.rungs ?? []) {
          for (const e of r.entries) {
            for (const c of e.concepts) if (c.mastered && !seen.has(c.id)) seen.set(c.id, { id: c.id, title: c.title, field: f.field, subfield: s.name, goalSlug: c.goalSlug });
          }
        }
      }
    }
    return [...seen.values()];
  }

  /**
   * Pairs that can be asked now, best first: different subfields of one field, then different
   * fields, then different goals within one subfield. Not pairs already proven, open, or set aside;
   * a pair answered below the line can be asked again, after the fresh ones.
   */
  candidates(): [ConceptRef, ConceptRef][] {
    const db = this.#d.store.db;
    const state = new Map<string, "blocked" | "retry">();
    /** How often each concept has already been asked about: the next question prefers fresh ones. */
    const asked = new Map<string, number>();
    for (const r of db.all<{ concept_a: string; concept_b: string; status: string; score: number | null }>(`SELECT concept_a, concept_b, status, score FROM connections WHERE concept_a IN ${SHOWN_CONCEPTS} ORDER BY id`)) {
      const key = [r.concept_a, r.concept_b].sort().join("|");
      if (r.status !== "none") for (const c of [r.concept_a, r.concept_b]) asked.set(c, (asked.get(c) ?? 0) + 1);
      const blocked = r.status !== "answered" || (r.score ?? 0) >= LINK_PROVEN;
      state.set(key, blocked || state.get(key) === "blocked" ? "blocked" : "retry");
    }
    const concepts = this.#mastered().sort((x, y) => x.title.localeCompare(y.title) || x.id.localeCompare(y.id));
    const above = topicsAbove(this.#d.store);
    const pairs: { pair: [ConceptRef, ConceptRef]; rank: number; used: number }[] = [];
    for (let i = 0; i < concepts.length; i++) {
      for (let j = i + 1; j < concepts.length; j++) {
        const a = concepts[i]!;
        const b = concepts[j]!;
        const sameSub = a.field === b.field && a.subfield === b.subfield;
        if (sameSub && a.goalSlug === b.goalSlug) continue; // one goal, one subfield: the roadmap already links them
        if (above(a.id).includes(b.id) || above(b.id).includes(a.id)) continue; // a topic and its own roadmap's concept: the same work
        const st = state.get([a.id, b.id].sort().join("|"));
        if (st === "blocked") continue;
        const kind = sameSub ? 2 : a.field === b.field ? 0 : 1;
        pairs.push({ pair: [a, b], rank: kind + (st === "retry" ? 10 : 0), used: (asked.get(a.id) ?? 0) + (asked.get(b.id) ?? 0) });
      }
    }
    // Within a rank, concepts asked about least come first, so one concept isn't in every question.
    return pairs.sort((x, y) => x.rank - y.rank || x.used - y.used).map((p) => p.pair);
  }

  #ref(id: string): ConceptRef {
    const r = this.#d.store.db.get<{ id: string; title: string; slug: string; field: string | null; name: string | null }>(
      `SELECT c.id, c.title, g.slug, sf.field, sf.name FROM concepts c JOIN goals g ON g.id = c.goal_id
       LEFT JOIN subfields sf ON sf.id = c.subfield_id WHERE c.id = ?`,
      id,
    );
    if (!r) throw new StateError("not_found", "Concept not found.");
    return { id: r.id, title: r.title, field: r.field ?? "General", subfield: r.name ?? "", goalSlug: r.slug };
  }

  #view(r: Row): Connection {
    const answered = r.status === "answered";
    return {
      id: r.id,
      a: this.#ref(r.concept_a),
      b: this.#ref(r.concept_b),
      status: answered ? "answered" : "open",
      question: r.question ?? "",
      rubric: r.rubric ? (JSON.parse(r.rubric) as string[]) : [],
      reference: answered ? r.reference : null,
      response: r.response,
      score: r.score,
      feedback: r.feedback,
      proven: answered && (r.score ?? 0) >= LINK_PROVEN,
      originalScore: r.original_score,
      appealable: answered && !!r.grader_model && !r.appealed_at,
      createdAt: r.created_at,
      answeredAt: r.answered_at,
    };
  }

  #row(id: number): Row {
    const r = this.#d.store.db.get<Row>("SELECT * FROM connections WHERE id = ? AND status != 'none'", id);
    if (!r) throw new StateError("not_found", "Connection question not found.");
    return r;
  }

  get(id: number): Connection {
    return this.#view(this.#row(id));
  }

  /** The open question (if any), every answered one (newest first), and how many pairs could be asked. */
  list(): { open: Connection | null; answered: Connection[]; available: number } {
    const rows = this.#d.store.db.all<Row>(`SELECT * FROM connections WHERE status != 'none' AND concept_a IN ${SHOWN_CONCEPTS} ORDER BY id DESC`);
    const open = rows.find((r) => r.status === "open");
    return { open: open ? this.#view(open) : null, answered: rows.filter((r) => r.status === "answered").map((r) => this.#view(r)), available: this.candidates().length };
  }

  /** Proven links, for the map (N5) and network diversity (N3). */
  proven(): { a: ConceptRef; b: ConceptRef; score: number }[] {
    return this.list()
      .answered.filter((c) => c.proven)
      .map((c) => ({ a: c.a, b: c.b, score: c.score! }));
  }

  /** Write the next question. One open question at a time; pairs with no real connection are set aside. */
  async next(): Promise<Connection> {
    const { store } = this.#d;
    // One open question a learner (D99).
    const existing = store.db.get<Row>(`SELECT * FROM connections WHERE status = 'open' AND concept_a IN ${SHOWN_CONCEPTS} ORDER BY id DESC LIMIT 1`);
    if (existing) return this.#view(existing);
    const config = await this.#d.config();
    // A few tries: the model may say a pair has no genuine connection.
    let setAside = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      const pair = this.candidates()[0];
      if (!pair) break;
      const [a, b] = pair;
      const goal = store.conceptWithGoal(a.id).goal;
      const criteria = (id: string) => store.conceptWithGoal(id).concept.masteryCriteria;
      const user = [
        `Learner's language: ${goal.language}`,
        ...audienceLines(goal),
        `Concept A: ${a.title} (${a.field} → ${a.subfield}). The learner can: ${criteria(a.id)}`,
        `Concept B: ${b.title} (${b.field} → ${b.subfield}). The learner can: ${criteria(b.id)}`,
        "Reply with the JSON only.",
      ].join("\n");
      const { value, model } = await withUsage({ goalId: goal.id, feature: "connections" }, () =>
        jsonCall({ streamer: this.#d.streamer, config, ...(this.#d.resolve ? { resolve: this.#d.resolve } : {}) }, "tutor", "practice", QUESTION_SYSTEM, user, QuestionSchema, { maxTokens: 4000 }),
      );
      const now = this.#now().toISOString();
      if ("none" in value) {
        store.db.run("INSERT INTO connections (concept_a, concept_b, status, model, created_at) VALUES (?, ?, 'none', ?, ?)", a.id, b.id, model, now);
        setAside++;
        continue;
      }
      // Someone else may have opened one while the model was writing.
      const raced = store.db.get<Row>(`SELECT * FROM connections WHERE status = 'open' AND concept_a IN ${SHOWN_CONCEPTS} ORDER BY id DESC LIMIT 1`);
      if (raced) return this.#view(raced);
      const id = Number(
        store.db.run(
          "INSERT INTO connections (concept_a, concept_b, status, question, rubric, reference, model, created_at) VALUES (?, ?, 'open', ?, ?, ?, ?, ?)",
          a.id,
          b.id,
          value.question,
          JSON.stringify(value.rubric),
          value.reference,
          model,
          now,
        ).lastInsertRowid,
      );
      return this.get(id);
    }
    if (setAside > 0 && this.candidates().length > 0) {
      throw new StateError("conflict", `The ${setAside} pair${setAside === 1 ? "" : "s"} tried had no real connection and were set aside. Ask again for a different pair.`);
    }
    throw new StateError("conflict", "There's nothing to connect yet: master concepts in two subfields (or in two goals) and a question will be ready.");
  }

  /** Set the open question aside: the pair isn't asked again. */
  skip(id: number): void {
    const r = this.#row(id);
    if (r.status !== "open") throw new StateError("conflict", "Only an unanswered question can be skipped.");
    this.#d.store.db.run("UPDATE connections SET status = 'none' WHERE id = ?", id);
  }

  /** Grade the answer against the rubric. It becomes evidence for the link, and for nothing else. */
  async answer(id: number, response: string): Promise<Connection> {
    const { store } = this.#d;
    const r = this.#row(id);
    if (r.status !== "open") throw new StateError("conflict", "This question is already answered.");
    const goal = store.conceptWithGoal(r.concept_a).goal;
    const config = await this.#d.config();
    const g = await withUsage({ goalId: goal.id, feature: "connections" }, () =>
      gradeOpenAnswer({ streamer: this.#d.streamer, config, ...(this.#d.resolve ? { resolve: this.#d.resolve } : {}) }, goal, { question: r.question!, rubric: JSON.parse(r.rubric!) as string[] }, response, []),
    );
    const changed = store.db.run(
      "UPDATE connections SET status = 'answered', response = ?, score = ?, feedback = ?, grader_model = ?, answered_at = ? WHERE id = ? AND status = 'open'",
      response,
      g.score,
      g.feedback,
      g.model,
      this.#now().toISOString(),
      id,
    ).changes;
    if (!changed) throw new StateError("conflict", "This question is already answered.");
    return this.get(id);
  }

  /** "This grade looks wrong": a second model grades the same answer afresh; its grade stands. Once. */
  async appeal(id: number): Promise<Connection & { differentModel: boolean }> {
    const { store } = this.#d;
    const r = this.#row(id);
    if (r.status !== "answered" || r.response === null) throw new StateError("conflict", "Answer the question first.");
    if (r.appealed_at) throw new StateError("conflict", "This answer already has a second opinion.");
    const goal = store.conceptWithGoal(r.concept_a).goal;
    const second = secondOpinionConfig(await this.#d.config(), r.grader_model);
    if (!second.model) throw new StateError("conflict", "Connect a model first.");
    const g = await withUsage({ goalId: goal.id, feature: "connections" }, () =>
      gradeOpenAnswer({ streamer: this.#d.streamer, config: second.config, ...(this.#d.resolve ? { resolve: this.#d.resolve } : {}) }, goal, { question: r.question!, rubric: JSON.parse(r.rubric!) as string[] }, r.response!, []),
    );
    const changed = store.db.run(
      "UPDATE connections SET original_score = score, score = ?, feedback = ?, appeal_model = ?, appealed_at = ? WHERE id = ? AND appealed_at IS NULL",
      g.score,
      g.feedback,
      g.model,
      this.#now().toISOString(),
      id,
    ).changes;
    if (!changed) throw new StateError("conflict", "This answer already has a second opinion.");
    return { ...this.get(id), differentModel: !!g.model && g.model !== r.grader_model };
  }
}
