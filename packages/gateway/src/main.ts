import { visionChain } from "./models/vision.ts";
import { loadConfig, openmenteHome } from "./config.ts";
import { phoneGrading, phoneQuestions } from "./api/phone.ts";
import { PhoneLinks } from "./phone/phone.ts";
import { createStreamer } from "./models/runtime.ts";
import { statePath } from "./state/db.ts";
import { Store } from "./state/store.ts";
import { createFields, createTranscript } from "./api/standing.ts";
import { StandingExams } from "./standing/exams.ts";
import { Verifier } from "./verify/verifier.ts";
import { SessionPreparer } from "./session/prepare.ts";
import { LessonQueue } from "./session/queue.ts";
import { planBuildsFor } from "./planner/builds.ts";
import { whyNotStudyable } from "./api/session.ts";
import { SessionScheduler } from "./session/scheduler.ts";
import { createGateway, listen, VERSION } from "./server.ts";
import { UsageLedger } from "./usage/ledger.ts";
import { ArtLibrary } from "./art/library.ts";
import { Assessments } from "./assessment/assessments.ts";
import { OpenRouterPrices } from "./usage/prices.ts";
import { setUsageRecorder } from "./usage/scope.ts";
import { budgetStatus } from "./usage/budget.ts";
import { notifyLine, Reminders } from "./session/reminders.ts";
import { shownInPractice } from "./packs/math/pack.ts";
import { goalDir } from "./workspace/write.ts";
import { readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Gateway entry point.
 *
 * Env:
 *   OPENMENTE_PORT                  port to bind on 127.0.0.1 (default 18790; 0 = pick a free port)
 *   OPENMENTE_WEB_DIR               directory with the built web UI
 *   OPENMENTE_EXIT_ON_STDIN_CLOSE   "1" = exit when stdin closes (desktop sidecar: dies with its parent)
 *
 * Prints exactly one line `OPENMENTE_READY {"port":N,"version":"…"}` on stdout once listening.
 * The desktop shell waits for that line before showing the UI.
 */

const port = Number(process.env.OPENMENTE_PORT ?? 18790);
const webDir = process.env.OPENMENTE_WEB_DIR || undefined;

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`[gateway] invalid OPENMENTE_PORT: ${process.env.OPENMENTE_PORT}`);
  process.exit(2);
}

const home = openmenteHome();
const store = new Store(statePath(home));
// Estimates as of now, by this version's rules.
store.recomputeAllMastery();
const streamer = createStreamer();
// Every model call is recorded and priced (DESIGN §13). OpenRouter prices are read live, once a day.
const openrouterPrices = new OpenRouterPrices();
const ledger = new UsageLedger(store.db, { config: () => loadConfig(home), openrouter: openrouterPrices });
setUsageRecorder(ledger.recorder);
// Started lazily on first use: Pyodide + SymPy take a second or two to load.
const verifier = new Verifier();
// Museum public-domain artworks and the learner's own images (visual-art pack).
const art = new ArtLibrary(store.db, home);
Assessments.recoverInterrupted(store);
StandingExams.recoverInterrupted(store);
const preparer = new SessionPreparer({ store, streamer, verifier, art, home });
// Lessons the learner queued (QU1): built one after another, picked up where they were left.
const lessonQueue = new LessonQueue(store, preparer, { studyable: (goalId, conceptId) => whyNotStudyable(store, goalId, conceptId) });
/** The models were changed: what was being created with the old ones is cancelled (D107); queued lessons are built again. */
const onModelsChanged = () => {
  planBuildsFor(store).cancelAll();
  preparer.cancelAll();
  lessonQueue.modelsChanged();
};
// Background preparation stops when prepare-ahead is off or this month's budget is reached.
const scheduler = new SessionScheduler(store, preparer, undefined, async () =>
  budgetStatus(store.db, await loadConfig(home), store.budgetTimezone()).backgroundAllowed,
);
const fields = createFields(store, streamer, home);
const exams = new StandingExams({ store, streamer, verifier, art });
// Answering a lesson from a phone (PH1): nothing listens on the network until a link is opened.
// OPENMENTE_PHONE_HOST replaces the local network's address (the e2e run uses this computer itself).
// Grading an answer submitted on the phone (PH4) goes through this gateway's own routes (set once it listens).
let self = "";
const phone = new PhoneLinks({
  ...phoneGrading(() => self),
  webDir,
  questions: (id) => phoneQuestions(store, id),
  // Whether a photo can be read or graded here (PH9): by a model that can see it.
  sees: async (role) => (await visionChain(await loadConfig(home), role, { openrouter: openrouterPrices })).length > 0, ...(process.env.OPENMENTE_PHONE_HOST ? { address: () => process.env.OPENMENTE_PHONE_HOST ?? null } : {}) });
const server = createGateway({ phone, streamer, store, home, fields, exams, transcript: createTranscript(store, streamer, home), verifier, preparer, scheduler, lessonQueue, onModelsChanged, ledger, openrouterPrices, art, assessments: new Assessments({ store, streamer, verifier, art }), ...(webDir ? { webDir } : {}) });
const bound = await listen(server, port);
self = `http://127.0.0.1:${bound}`;

scheduler.start();
lessonQueue.start();
// CK9: programming problems on pure-math concepts, put on worksheets before the rule was per concept, come off the
// ones not started and never saved as a PDF (a printed sheet keeps its numbering).
store.pruneWorksheets(shownInPractice, ({ goalId, code }) => {
  try {
    return !readdirSync(join(goalDir(home, store.getGoal(goalId).slug), "worksheets")).some((f) => f.endsWith(`-${code}.pdf`));
  } catch {
    return true; // no folder: nothing saved
  }
});
// Reminders go to the desktop shell as OPENMENTE_NOTIFY lines on stdout (shown as native notifications).
const reminders = new Reminders({ store, config: () => loadConfig(home), notify: (r) => process.stdout.write(notifyLine(r)) });
reminders.start();
process.stdout.write(`OPENMENTE_READY ${JSON.stringify({ port: bound, version: VERSION })}\n`);
console.error(`[gateway] listening on http://127.0.0.1:${bound}${webDir ? ` (web: ${webDir})` : ""}`);

function shutdown(reason: string): void {
  console.error(`[gateway] shutting down (${reason})`);
  phone.shutdown();
  server.close(() => {
    scheduler.stop();
    reminders.stop();
    void verifier.close();
    void ledger.flush().finally(() => {
      store.close();
      process.exit(0);
    });
  });
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

if (process.env.OPENMENTE_EXIT_ON_STDIN_CLOSE === "1") {
  process.stdin.on("end", () => shutdown("stdin closed"));
  process.stdin.on("error", () => shutdown("stdin error"));
  process.stdin.resume();
}
