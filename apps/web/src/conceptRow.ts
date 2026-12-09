import type { ConceptView, QueueItem, SessionView } from "./api.ts";

/**
 * Where a concept's lesson stands, as its row on a goal's page shows it (T4): each state has one main action on the
 * row, and the rest is in the row's menu.
 * - `new`: no lesson built for it. Main: Build lesson (in the background, by the lesson queue).
 * - `queued` / `building` / `failed`: in the lesson queue. No button while it waits; Try again once it failed.
 * - `built`: a lesson is ready for it (on the queue's shelf, or the goal's lesson prepared ahead). Main: Start lesson.
 * - `open`: a lesson on it is under way. Main: Continue lesson.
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
  /** The lesson queue's items for this goal, in queue order. */
  queue: QueueItem[];
  /** Flashcards due on this concept. */
  dueCards: number;
  relaxed: boolean;
}

export function rowState(c: Pick<ConceptView, "id" | "status">, f: RowFacts): RowState {
  if (c.status === "locked" && !f.relaxed) return { kind: "locked" };
  const own = f.session?.focusId === c.id ? f.session : null;
  if (own?.status === "active") return { kind: "open" };
  const item = f.queue.find((i) => i.conceptId === c.id);
  if (item?.state === "waiting") return { kind: "queued", item, position: f.queue.filter((i) => i.state === "waiting").indexOf(item) + 1 };
  if (item?.state === "building") return { kind: "building", item };
  if (item?.state === "failed") return { kind: "failed", item };
  if (item?.state === "ready") return { kind: "built", item };
  if (own?.status === "ready" && own.fresh) return { kind: "built", item: null };
  if (c.status === "mastered") return f.dueCards > 0 ? { kind: "due", cards: f.dueCards } : { kind: "mastered" };
  return { kind: "new" };
}

/** "1st", "2nd", "3rd", "4th"… */
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
