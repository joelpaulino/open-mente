import type { ConceptView, QueueItem, SessionView } from "./api.ts";

/**
 * Where a concept's lesson stands, as its row on a goal's page shows it (T4): each state has one main action on the
 * row, and the rest is in the row's menu.
 * - `new`: no lesson built for it. Main: Build lesson (in the background, by the lesson queue).
 * - `queued` / `building` / `failed`: in the lesson queue. No button while it waits; Try again once it failed.
 * - `built`: a lesson is ready for it (on the queue's shelf, set aside, or the goal's lesson prepared ahead). Main: Start lesson.
 * - `open`: a lesson on it is under way (or was, and was set aside when another was opened). Main: Continue lesson.
 * - `due`: mastered, with flashcards due. Main: Review.
 * - `mastered`: Main: Read lesson, when there is one to read.
 * - `locked`: waiting for a checkpoint (strict mode). No button.
 */
export type RowState =
  | { kind: "new" }
  | { kind: "queued"; item: QueueItem; position: number }
  | { kind: "building"; item: QueueItem }
  | { kind: "failed"; item: QueueItem }
  | { kind: "built"; item: QueueItem | null }
  | { kind: "open" }
  | { kind: "due"; cards: number }
  | { kind: "mastered" }
  | { kind: "locked" };

export interface RowFacts {
  /** The goal's own lesson (getSession): the one under way, or the one prepared ahead. */
  session: Pick<SessionView, "status" | "fresh"> & { focusId: string | null } | null;
  /** The whole lesson queue, in queue order: places in it count every goal's lessons. */
  queue: QueueItem[];
  /** Lessons set aside when another was opened (PK1). */
  parked: { conceptId: string; status: "ready" | "active" }[];
  /** Flashcards due on this concept. */
  dueCards: number;
  relaxed: boolean;
}

export function rowState(c: Pick<ConceptView, "id" | "status">, f: RowFacts): RowState {
  if (c.status === "locked" && !f.relaxed) return { kind: "locked" };
  const own = f.session?.focusId === c.id ? f.session : null;
  const parked = f.parked.filter((p) => p.conceptId === c.id);
  if (own?.status === "active" || parked.some((p) => p.status === "active")) return { kind: "open" };
  const items = f.queue.filter((i) => i.conceptId === c.id);
  const find = (state: QueueItem["state"]) => items.find((i) => i.state === state);
  const waiting = find("waiting");
  if (waiting) return { kind: "queued", item: waiting, position: f.queue.filter((i) => i.state === "waiting").indexOf(waiting) + 1 };
  const building = find("building");
  if (building) return { kind: "building", item: building };
  const ready = find("ready");
  if (ready) return { kind: "built", item: ready };
  // A lesson set aside before it was started (PK1) is started from its row, like the goal's own ready lesson: on a
  // mastered concept it is a refresher the learner asked for.
  if ((own?.status === "ready" && own.fresh) || parked.length) return { kind: "built", item: null };
  // A failed build matters only while nothing better stands: a lesson ready to start, or the concept mastered.
  if (c.status === "mastered") return f.dueCards > 0 ? { kind: "due", cards: f.dueCards } : { kind: "mastered" };
  const failed = find("failed");
  if (failed) return { kind: "failed", item: failed };
  return { kind: "new" };
}

/** "1st", "2nd", "3rd", "4th"… */
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/**
 * What a goal's next lesson is about ("Up next"), of its required concepts: this goal's own next concept first; a topic
 * with its own roadmap only when nothing here is open. (Big topics rank like sub-goals: the gateway's sessions teach
 * this goal's ordinary concepts first.) Studied in this goal's own lessons, or apart: in a roadmap of its own, or in
 * another goal (D93).
 */
export function upNext<C extends Pick<ConceptView, "status" | "subgoal" | "big" | "sameAs">>(required: C[]): C | undefined {
  const own = required.filter((c) => !c.subgoal && !c.big && !c.sameAs);
  const apart = required.filter((c) => c.subgoal || c.big || c.sameAs);
  return own.find((c) => c.status === "in_progress") ?? own.find((c) => c.status === "ready") ?? apart.find((c) => c.status === "in_progress") ?? apart.find((c) => c.status === "ready");
}
