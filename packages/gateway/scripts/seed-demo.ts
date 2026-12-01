/**
 * Seed a demo linear-algebra goal with concepts, evidence, misconceptions and review cards, then
 * render its workspace. Writes to OPENMENTE_HOME, which must be set explicitly so a demo never
 * lands in someone's real ~/.openmente by accident.
 *
 *   OPENMENTE_HOME=/tmp/om-demo pnpm --filter @openmente/gateway seed:demo
 */
import { Rating } from "ts-fsrs";
import { statePath } from "../src/state/db.ts";
import { Store } from "../src/state/store.ts";
import { writeGoalWorkspace } from "../src/workspace/write.ts";

const home = process.env.OPENMENTE_HOME;
if (!home) {
  console.error("Set OPENMENTE_HOME to a scratch directory, e.g. OPENMENTE_HOME=/tmp/om-demo");
  process.exit(2);
}

const store = new Store(statePath(home));
if (!store.getProfile()) {
  store.saveProfile({
    name: "Demo learner",
    language: "en",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    slots: [
      { weekday: 2, start: "19:00", minutes: 90 },
      { weekday: 4, start: "19:00", minutes: 90 },
      { weekday: 6, start: "10:00", minutes: 180 },
    ],
  });
}

const goal = store.createGoal({
  kind: "competence",
  statement: "Become competent at linear algebra",
  why: "Prep for ML coursework next term",
  weeklyHours: 6,
  selfEstimate: "some",
  selfEstimateNote: "finished Calc II, no proofs yet",
  targetLevel: "proficient",
  targetNote: "read ML papers' linear algebra without stalling",
  mode: "strict",
  language: "en",
});

const c = (title: string, masteryCriteria: string) => store.addConcept(goal.id, { title, pack: "math", masteryCriteria });
const vectors = c("Vectors and linear combinations", "Compute and interpret span of 2–3 vectors");
const matrices = c("Matrices as linear maps", "Explain a 2x2 matrix as a transformation of the plane");
const systems = c("Systems and elimination", "Solve 3x3 systems; identify no/infinite solutions");
const spaces = c("Subspaces, basis, dimension", "Find a basis for column and null spaces");
const eigen = c("Eigenvalues and eigenvectors", "Find eigenpairs; explain them geometrically");
const svd = c("Singular value decomposition", "Compute an SVD by hand for 2x2; relate it to PCA");
store.addPrereq(vectors, matrices);
store.addPrereq(matrices, systems);
store.addPrereq(systems, spaces);
store.addPrereq(spaces, eigen);
store.addPrereq(eigen, svd);

for (const score of [1, 1, 0.9, 1]) store.recordEvidence(vectors, { kind: "problem", score, grader: "deterministic" });
for (const score of [1, 0.5, 0.75]) store.recordEvidence(matrices, { kind: "problem", score, grader: "deterministic" });
store.addMisconception(matrices, "Multiplies matrices entry by entry instead of row-by-column");

const card = store.addCard(vectors, "What does span{v, w} mean?", "Every linear combination av + bw");
store.addCard(matrices, "What does the column space of A contain?", "Every output Ax");
store.reviewCard(card, Rating.Good);

store.addJournal(goal.id, "session", "Session 1: vectors and linear combinations; 4/4 problems verified");
store.addJournal(goal.id, "session", "Session 2: matrices as maps; confused matrix product with entrywise product");

const dir = await writeGoalWorkspace(store, home, goal.id);
store.close();
console.log(`Seeded "${goal.statement}"\nWorkspace: ${dir}`);
