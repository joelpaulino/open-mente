import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Store } from "../state/store.ts";
import { renderGoal, renderJournal, renderLearner, renderPlan } from "./render.ts";
import { renderStanding } from "../standing/text.ts";
import { standingView } from "../standing/view.ts";

export const workspaceDir = (home: string) => join(home, "workspace");
export const goalDir = (home: string, slug: string) => join(workspaceDir(home), "goals", slug);

async function writeAtomic(path: string, content: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, content, { mode: 0o600 });
  await rename(tmp, path);
}

/**
 * Regenerate a goal's readable files from the database:
 * goals/<slug>/{GOAL.md, PLAN.md, LEARNER.md, journal/YYYY-MM-DD.md}.
 */
export async function writeGoalWorkspace(store: Store, home: string, goalId: string, now = new Date()): Promise<string> {
  const goal = store.getGoal(goalId);
  const profile = store.getProfile() ?? { name: null, language: goal.language, timezone: "UTC", slots: [] };
  const concepts = store.concepts(goal.id);
  const cards = store.allCards(goal.id);
  const dir = goalDir(home, goal.slug);
  await mkdir(join(dir, "journal"), { recursive: true, mode: 0o700 });
  await writeAtomic(join(dir, "GOAL.md"), renderGoal(goal, profile.timezone, store.sources(goal.id)));
  await writeAtomic(join(dir, "PLAN.md"), renderPlan(goal, concepts, store.currentPlan(goal.id), store.milestones(goal.id)));
  await writeAtomic(join(dir, "LEARNER.md"), renderLearner(goal, profile, concepts, cards, now));
  for (const [day, content] of renderJournal(goal, store.journal(goal.id), profile.timezone)) {
    await writeAtomic(join(dir, "journal", `${day}.md`), content);
  }
  await writeStandingFile(store, home, now);
  return dir;
}

/** workspace/STANDING.md: standing across all goals (K2). Also records any newly reached rung. */
export async function writeStandingFile(store: Store, home: string, now = new Date()): Promise<void> {
  await mkdir(workspaceDir(home), { recursive: true, mode: 0o700 });
  await writeAtomic(join(workspaceDir(home), "STANDING.md"), renderStanding(standingView(store, now)));
}
