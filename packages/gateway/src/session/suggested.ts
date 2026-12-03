import type { Goal, Store } from "../state/store.ts";

/**
 * Goals a tutor suggested (D67). Wherever the learner talks to a tutor (a study session, a research
 * space), a goal it suggests can be started as an ordinary goal of its own, which remembers where it
 * was suggested. Nothing is planned or spent for it until its roadmap is built on its own page.
 */

/** The goals started from a goal's (or space's) tutor, oldest first, each with how far it has got: required concepts mastered, of those on its roadmap (none until it is built). */
export function startedFrom(store: Store, fromId: string): { title: string; slug: string; mastered: number; total: number }[] {
  return store.db.all<{ id: string; title: string; slug: string }>("SELECT id, statement AS title, slug FROM goals WHERE suggested_from = ? ORDER BY created_at", fromId).map(({ id, ...g }) => {
    const required = store.concepts(id).filter((c) => !c.optional);
    return { ...g, mastered: required.filter((c) => c.status === "mastered").length, total: required.length };
  });
}

/** Start one. No model is called. Starting the same suggestion twice gives the goal that is already there. */
export function startSuggestedGoal(store: Store, from: Goal, suggestion: { title: string; why: string }, document?: { title: string; text: string } | null, alsoInTx?: (goal: Goal) => void): Goal {
  const already = startedFrom(store, from.id).find((g) => g.title.toLowerCase() === suggestion.title.toLowerCase());
  if (already) return store.getGoal(already.slug);
  return store.db.tx(() => {
    const goal = store.createGoal({ kind: "competence", statement: suggestion.title, why: suggestion.why || null, weeklyHours: from.weeklyHours, targetLevel: from.targetLevel, mode: from.mode, language: from.language });
    store.db.run("UPDATE goals SET suggested_from = ? WHERE id = ?", from.id, goal.id);
    // Recommended from a document's sections (RN3b): they are the goal's own document, which its roadmap is planned from.
    if (document) store.setSource(goal.id, "notes", document.title, document.text);
    alsoInTx?.(goal);
    return goal;
  });
}

/** What a tutor that replies in prose is told, so its suggestions can be read back out of the reply. */
export const SUGGEST_GOALS_RULE =
  "If the learner asks what else to learn, what to study next or first, for learning goals, or about something that deserves study of its own, you may end the reply with up to 6 lines, each exactly of the form `GOAL: <what they would learn, 3 to 10 words, starting with a verb such as Learn or Understand> | <one sentence on why>`. The learner gets a button beside each to start it as a goal of its own, so tell them they can, and don't list the same goals again in the text. Keep the word GOAL as written here, in capitals, whatever language the rest is in. Write no such line otherwise.";
