/**
 * End-to-end run of the real app with real Anthropic models, in headless Chrome.
 *
 * Put ANTHROPIC_API_KEY (and optionally E2E_MODEL / E2E_PLANNER) in .env.local at the repo root
 * (git-ignored; see .env.local.example). Without it, the key from your OpenMente key store is used.
 *
 *   pnpm e2e                                          # E2E_MODEL, else Claude Haiku 5.5 for everything (cheap)
 *   pnpm e2e --model anthropic/claude-opus-5-5        # one model for everything
 *   pnpm e2e --planner anthropic/claude-opus-5-5      # strong planner, cheap everything else
 *   pnpm e2e --science                                # a science goal instead of math
 *   pnpm e2e --programming                            # a Python goal: code practice run against tests
 *   pnpm e2e --history | --writing                    # history (chronology, choice, short) or writing (briefs, revisions)
 *   pnpm e2e --art                                    # visual art: museum public-domain works (needs internet)
 *   pnpm e2e --skill                                  # a skill goal: rubric-graded practice tasks
 *   pnpm e2e --assess                                 # also run the starting-point check (M6)
 *   pnpm e2e --standing-exam                          # also take a standing exam (K3); rung 1 is seeded in the test database
 *   pnpm e2e --connections                            # also answer a connection question (N2); mastery is seeded in the test database
 *
 * Isolation: a throwaway OPENMENTE_HOME in the system temp folder, so your real goals and
 * progress are never touched. The API key is read from your OpenMente key store (or
 * ANTHROPIC_API_KEY) and handed to the test gateway in memory — never written to a new file.
 * Output: screenshots + the generated workspace files in e2e/results/<run>/ (git-ignored).
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Locator, type Page } from "playwright-core";

/** A concept row's title: its first line, without the "Up next" label shown above it. */
const rowTitle = async (row: Locator) =>
  (await row.locator(".title").innerText()).split("\n").map((l) => l.trim()).filter((l) => l && !/^up next$/i.test(l))[0] ?? "";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const model = flag("--model") ?? process.env.E2E_MODEL ?? "anthropic/claude-haiku-5-5";
const planner = flag("--planner") ?? (process.env.E2E_PLANNER || null);
const science = args.includes("--science");
const programming = args.includes("--programming");
const history = args.includes("--history");
const writing = args.includes("--writing");
const artGoal = args.includes("--art");
const skill = args.includes("--skill");
const assess = args.includes("--assess");
const standingExam = args.includes("--standing-exam");
const connections = args.includes("--connections");
const keep = args.includes("--keep-home");
const CHROME = process.env.E2E_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const GOAL = skill
  ? { statement: "Speak confidently in team meetings", why: "Getting my ideas heard" }
  : artGoal
  ? { statement: "Recognize the major Impressionist painters and describe their styles", why: "Museum visits mean more" }
  : history
  ? { statement: "Understand the French Revolution and Napoleon", why: "A trip to Paris next spring" }
  : writing
  ? { statement: "Write clearer, more persuasive emails and short reports at work", why: "Getting my proposals approved" }
  : programming
  ? { statement: "Learn Python basics: functions, loops and lists", why: "Automating small tasks at work" }
  : science
  ? { statement: "Understand motion in one dimension (intro kinematics)", why: "Refreshing physics" }
  : { statement: "Understand derivatives and the chain rule", why: "Refreshing calculus for data science" };

// ---------- key (in memory only) ----------
function apiKey(): string {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  const store = join(process.env.OPENMENTE_HOME || join(homedir(), ".openmente"), "credentials.json");
  const key = existsSync(store) ? (JSON.parse(readFileSync(store, "utf8")).apiKeys?.anthropic as string | undefined) : undefined;
  if (!key) throw new Error("No Anthropic key: connect Anthropic in OpenMente first, or set ANTHROPIC_API_KEY.");
  return key;
}

// ---------- setup ----------
const runId = new Date().toISOString().replace(/[:.]/g, "-");
const out = join(root, "e2e", "results", runId);
mkdirSync(out, { recursive: true });
const home = mkdtempSync(join(tmpdir(), "openmente-e2e-"));
writeFileSync(
  join(home, "openmente.json5"),
  JSON.stringify({
    models: { primary: model, fallbacks: [], roles: planner ? { planner } : {}, providers: {} },
    auth: { anthropic: { apiKey: { source: "env", id: "ANTHROPIC_API_KEY" } } },
  }),
  { mode: 0o600 },
);
// Rebuild the web UI when it's missing or older than its sources, so a run never tests a stale UI.
const webBuilt = join(root, "apps", "web", "dist", "index.html");
const newestSource = Math.max(
  ...readdirSync(join(root, "apps", "web", "src"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => statSync(join(e.parentPath, e.name)).mtimeMs),
);
if (!existsSync(webBuilt) || statSync(webBuilt).mtimeMs < newestSource) {
  execFileSync("pnpm", ["--filter", "@openmente/web", "build"], { cwd: root, stdio: "inherit" });
}
// Reuse the staged offline SymPy wheels if the desktop app has been built; else a shared cache.
const staged = join(root, "apps", "desktop", "src-tauri", "pyodide");
const pyCache = existsSync(join(staged, "pyodide-lock.json")) ? staged : join(root, "e2e", ".pyodide-cache");

const log = (msg: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${msg}`);
const t0 = Date.now();

function startGateway(): Promise<{ proc: ChildProcess; url: string }> {
  const proc = spawn(process.execPath, [join(root, "packages", "gateway", "src", "main.ts")], {
    cwd: root,
    env: {
      ...process.env,
      ANTHROPIC_API_KEY: apiKey(),
      OPENMENTE_HOME: home,
      OPENMENTE_PORT: "0",
      // Answering from a phone listens on the local network; for this run, on this computer itself.
      OPENMENTE_PHONE_HOST: "127.0.0.1",
      OPENMENTE_WEB_DIR: join(root, "apps", "web", "dist"),
      OPENMENTE_PYODIDE_CACHE: pyCache,
      OPENMENTE_EXIT_ON_STDIN_CLOSE: "1",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const gwLog: string[] = [];
  proc.stderr!.on("data", (d) => gwLog.push(String(d)));
  process.on("exit", () => writeFileSync(join(out, "gateway.log"), gwLog.join("")));
  return new Promise((resolve, reject) => {
    proc.stdout!.on("data", (d) => {
      const m = /OPENMENTE_READY (\{.*\})/.exec(String(d));
      if (m) resolve({ proc, url: `http://127.0.0.1:${JSON.parse(m[1]!).port}` });
    });
    proc.on("exit", (code) => reject(new Error(`gateway exited (${code}): ${gwLog.join("").slice(-500)}`)));
  });
}

/**
 * Viewport screenshots between steps. A full-page screenshot right before a click makes headless
 * Chrome drop that click, so full-page captures are only taken at the end (or on failure).
 */
/** Answer in the visual math editor if the item shows one: click it and type. Returns whether it did. */
async function typeMath(page: Page, scope: ReturnType<Page["locator"]>, text: string): Promise<boolean> {
  const mf = scope.locator("math-field");
  if (!(await mf.count())) return false;
  await mf.first().click();
  // MathLive reads keys through a hidden field inside its shadow root: wait for it to have focus.
  await page.waitForFunction((el) => !!el && el.matches(":focus-within"), await mf.first().elementHandle(), { timeout: 5_000 }).catch(() => {});
  await page.keyboard.type(text, { delay: 60 });
  return true;
}

/**
 * A small, valid one-page PDF with these lines of text (Helvetica), to test reading PDFs in the browser.
 * With `figure`: a picture (a 48×36 colour gradient, drawn 240×180) with that caption under it (D97).
 */
function makePdf(lines: string[], figure?: string): Buffer {
  const esc = (t: string) => t.replace(/[\\()]/g, (c) => `\\${c}`);
  const stream =
    `BT /F1 12 Tf 72 720 Td 16 TL ${lines.map((l) => `(${esc(l)}) Tj T*`).join(" ")} ET` +
    (figure ? ` q 240 0 0 180 72 400 cm /Im1 Do Q BT /F1 11 Tf 72 380 Td (${esc(figure)}) Tj ET` : "");
  let pixels = "";
  for (let y = 0; y < 36; y++) for (let x = 0; x < 48; x++) pixels += String.fromCharCode(Math.round((x / 47) * 255), Math.round((y / 35) * 255), 140);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >>${figure ? " /XObject << /Im1 6 0 R >>" : ""} >> >>`,
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...(figure ? [`<< /Type /XObject /Subtype /Image /Width 48 /Height 36 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${pixels.length} >>\nstream\n${pixels}\nendstream`] : []),
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

async function shot(page: Page, name: string, fullPage = false) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, `${name}.png`), fullPage });
}

// ---------- the run ----------
console.log(`OpenMente e2e — model ${model}${planner ? `, planner ${planner}` : ""}${science ? ", science goal" : programming ? ", programming goal" : history ? ", history goal" : writing ? ", writing goal" : artGoal ? ", visual-art goal" : skill ? ", skill goal" : ""}`);
console.log(`Results: ${out}\nCost: a few cents with Haiku; up to ~$1–2 with Opus for everything.\n`);
const { proc, url } = await startGateway();
log(`gateway on ${url}`);
const browser = await chromium.launch({ executablePath: CHROME });
const page = await (await browser.newContext({ viewport: { width: 1200, height: 820 } })).newPage();
const consoleErrors: string[] = [];
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
// Uncaught exceptions (a React crash leaves a blank page) aren't console messages.
page.on("pageerror", (err) => consoleErrors.push(`pageerror: ${err.message}\n${err.stack ?? ""}`));
// Every state-changing API call, with error bodies: the first place to look when a step fails.
const apiLog: string[] = [];
page.on("response", async (r) => {
  if (!r.url().includes("/api/") || r.request().method() === "GET") return;
  const sse = (r.headers()["content-type"] ?? "").includes("event-stream");
  // Error bodies, and the last events of streamed responses (done / error / cancelled).
  const body = r.status() >= 400 || sse ? ` ${(await r.text().catch(() => "")).slice(sse ? -400 : 0, sse ? undefined : 300).replace(/\n+/g, " ⏎ ")}` : "";
  apiLog.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${r.request().method()} ${new URL(r.url()).pathname} → ${r.status()}${body}`);
});
let failed = false;

try {
  await page.goto(url);

  // Profile (model is already configured, so onboarding starts here)
  await page.getByRole("heading", { name: "Tell us about you" }).waitFor();
  await page.getByRole("button", { name: "Save and continue" }).click();
  log("profile saved");

  // Goal
  await page.getByRole("heading", { name: "Set your first goal" }).waitFor();
  await page.locator('input[required][maxlength="200"]').fill(GOAL.statement);
  if (skill) await page.getByText("Practice a skill", { exact: true }).click();
  await page.locator("textarea").first().fill(GOAL.why);
  await page.getByText("Rusty", { exact: true }).click();
  await page.locator('input[type="number"]').fill("2");
  // Start from a document: a PDF read in the browser fills the field the planner reads.
  if (!(science || programming || history || writing || artGoal || skill)) {
    const pdf = makePdf(["My reading list", "1. Limits and continuity", "2. The derivative as a rate of change", "3. The chain rule"], "Figure 1: A secant line through two points of a curve, approaching the tangent as a limit.");
    await page.locator(".file-text input[type=file]").first().setInputFiles({ name: "reading-list.pdf", mimeType: "application/pdf", buffer: pdf });
    await page.getByText(/Read \d+ characters from 1 page of reading-list\.pdf/).waitFor({ timeout: 20_000 });
    const docText = await page.getByPlaceholder("Or paste it here").inputValue();
    if (!docText.includes("3. The chain rule")) throw new Error(`the PDF's text didn't reach the field: ${JSON.stringify(docText)}`);
    log("goal starts from a PDF read in the browser");
  }
  // A deadline can be set and cleared again; empty, the form says the finish date is worked out.
  await page.locator("#goal-deadline").fill("2030-06-01");
  await page.locator(".date-row").getByRole("button", { name: "Clear" }).click();
  await page.getByText(/No date set: your finish date comes from/).waitFor({ timeout: 5_000 });
  if (await page.locator("#goal-deadline").inputValue()) throw new Error("Clear didn't empty the deadline");
  await shot(page, "01-goal-form");
  await page.getByRole("button", { name: "Create goal" }).click();
  await page.getByRole("heading", { name: GOAL.statement }).waitFor({ timeout: 60_000 });
  log("goal created");
  // The PDF is kept whole (D97): its pages, and its figure cut from the page as an image, with its caption.
  let docFigure: { id: string; caption: string } | null = null;
  if (!(science || programming || history || writing || artGoal || skill)) {
    const slug = ((await (await fetch(`${url}/api/goals`)).json()) as { goals: { slug: string }[] }).goals[0]!.slug;
    const kept = (await (await fetch(`${url}/api/goals/${slug}/document`)).json()) as { document: { pages: number; figures: number } | null; figures: { id: string; page: number; caption: string; width: number; height: number; image: string }[] };
    if (kept.document?.pages !== 1) throw new Error(`the PDF's pages weren't kept with the goal: ${JSON.stringify(kept.document)}`);
    if (kept.figures.length !== 1) throw new Error(`expected the PDF's one figure to be kept, got ${kept.figures.length}`);
    const f = kept.figures[0]!;
    if (!/^Figure 1: A secant line/.test(f.caption) || f.page !== 1) throw new Error(`the figure's caption or page is wrong: ${JSON.stringify(f)}`);
    // Cut from the page as drawn: about the picture's shape (240×180 on the page), not the whole page.
    if (f.width / f.height < 1.1 || f.width / f.height > 1.6) throw new Error(`the figure isn't the picture's shape: ${f.width}×${f.height}`);
    const bytes = Buffer.from(await (await fetch(`${url}${f.image}`)).arrayBuffer());
    if (bytes.length < 500 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error("the kept figure isn't a JPEG image");
    await page.getByText(/Built from your document/).waitFor({ timeout: 10_000 });
    docFigure = f;
    log(`course PDF kept whole: 1 page, 1 figure (${f.width}×${f.height}px, "${f.caption.slice(0, 40)}…")`);
  }

  // Roadmap: build → review → approve. Cost estimates (C1b) show before building and on the draft.
  // Priced models show the cost; the tokens are in the tooltip.
  const planEstimate = page.getByText(/^≈ \$/).first();
  await planEstimate.waitFor({ timeout: 10_000 });
  if (!/tokens with /.test((await planEstimate.getAttribute("title")) ?? "")) throw new Error("the roadmap estimate has no tokens on hover");
  await page.getByRole("button", { name: "Build my roadmap" }).click();
  log("building roadmap…");
  // Built in the background: the toast says so and can cancel it; the draft appears here when it's done.
  await page.locator(".toast").getByText("Building your roadmap").waitFor({ timeout: 15_000 });
  await page.locator(".toast").getByRole("button", { name: "Cancel" }).waitFor({ timeout: 5_000 });
  // A reload doesn't stop it (the gateway keeps building): the toast comes back, or the draft is already there.
  await page.reload();
  await Promise.race([
    page.locator(".toast").getByText("Building your roadmap").waitFor({ timeout: 30_000 }).then(() => log("roadmap still building after a reload")),
    page.getByText("Review your draft roadmap").waitFor({ timeout: 30_000 }),
  ]);
  const planFailed = page.locator(".toast").getByText("Couldn't build your roadmap");
  await Promise.race([
    page.getByText("Review your draft roadmap").waitFor({ timeout: 600_000 }),
    planFailed.waitFor({ timeout: 600_000 }).then(async () => {
      throw new Error(`roadmap failed: ${await page.locator(".toast").innerText()}`);
    }),
  ]);
  if (await page.locator(".toast").count()) throw new Error("the roadmap toast stayed after the draft appeared");
  log("draft roadmap ready");
  await page.getByText(/Completing this plan: .* lessons/).waitFor({ timeout: 10_000 });
  await shot(page, "02-roadmap-draft");
  await page.getByRole("button", { name: "Approve roadmap" }).first().click();
  await page.getByRole("button", { name: "Start lesson" }).waitFor({ timeout: 30_000 });
  log("roadmap approved");
  await page.getByText(/a lesson$/).first().waitFor({ timeout: 10_000 });
  // R1 labels: exactly one "Up next"; others Ready / Not yet (relaxed mode).
  if ((await page.locator(".concept-label", { hasText: /^Up next$/ }).count()) !== 1) throw new Error('expected exactly one "Up next" concept');
  await shot(page, "03-goal-home");

  // HM1: Home shows the goal's next lesson, with its cost, and opens the goal again.
  await page.locator("nav").getByRole("button", { name: "Home", exact: true }).click();
  const homeCard = page.locator(".home-card", { hasText: GOAL.statement });
  await homeCard.getByRole("button", { name: /^(Start|Continue) lesson$/ }).waitFor({ timeout: 15_000 });
  await homeCard.getByText(/a lesson$/).waitFor({ timeout: 10_000 });
  // HM2: the card is the next lesson and its cost; reviews stay on the goal's page.
  if (await homeCard.getByText(/reviews? due/).count()) throw new Error("a Home card shows a review count");
  await shot(page, "03a-home");
  // AD1, AD2: the advisor is a tutor in the panel beside Home, with what a reply costs; it proposes a course as a GOAL line,
  // and starting it calls no model and lists it.
  const advisor = page.locator('aside.tutor[aria-label="Your advisor"]');
  let advised: string | null = null;
  if (!(await advisor.isVisible())) await page.locator(".lesson-rail").getByRole("button", { name: "Advisor" }).click();
  await advisor.getByText(/a reply$/).waitFor({ timeout: 10_000 });
  await advisor.locator("textarea").fill("I'd like to learn to draw portraits from life. I'm a beginner with 2 hours a week. Please propose one course now.");
  await advisor.getByRole("button", { name: "Send" }).click();
  const proposed = advisor.locator(".tutor-goals li:not(.hint)").first();
  if (await proposed.waitFor({ timeout: 90_000 }).then(() => true, () => false)) {
    const advisedName = (await proposed.locator("strong").innerText()).trim();
    await proposed.getByRole("button", { name: "Start goal" }).click();
    await proposed.getByRole("button", { name: "Open goal" }).waitFor({ timeout: 10_000 });
    advised = advisedName;
    log(`advisor: proposed and started "${advisedName}"`);
  } else {
    const said = (await advisor.locator(".bubble.assistant").count()) ? (await advisor.locator(".bubble.assistant").last().innerText()).trim() : "";
    if (!said || /^Thinking/.test(said)) throw new Error("the advisor didn't answer");
    log("advisor: replied with a question first; no course proposed");
  }
  await shot(page, "03b-advisor");
  // (Closed again, out of the cards' way at this width.)
  await advisor.getByRole("button", { name: "Close" }).click();
  if (advised) {
    // HM3: listed among the goals, but no card on Home: it has no lesson until its roadmap is built.
    await page.locator("nav .nav-head + ul.nav").first().getByRole("button", { name: advised.slice(0, 20) }).first().waitFor({ timeout: 10_000 });
    // (Once Home has read the courses again, the new one with them.)
    await page.locator('section.home[aria-busy="false"]').waitFor({ timeout: 15_000 });
    if (await page.locator(".home-card", { hasText: advised.slice(0, 30) }).count()) throw new Error("a course with no roadmap yet has a card on Home");
  }
  await homeCard.locator(".home-goal").click();
  await page.getByRole("heading", { level: 1, name: GOAL.statement }).waitFor({ timeout: 15_000 });

  // D44: before any study, changing what the roadmap was planned for offers a rebuild (cancelled here; R1 rebuilds below).
  await page.getByRole("button", { name: "Edit goal" }).click();
  await page.getByLabel("Your goal").fill("Become competent at linear algebra and its proofs");
  await page.getByRole("button", { name: "Save and rebuild roadmap" }).waitFor({ timeout: 10_000 });
  await page.getByText("Saving sends it back to a draft").scrollIntoViewIfNeeded();
  await shot(page, "03d-edit-unstarted");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Start lesson" }).waitFor({ timeout: 30_000 });

  // R1: rebuild the roadmap before any study → back to the draft (no model calls); U11: reject it, build another (one planner call), approve.
  await page.getByRole("button", { name: "Rebuild roadmap…" }).click();
  await page.getByRole("button", { name: "Rebuild roadmap", exact: true }).click();
  await page.getByText("Review your draft roadmap").waitFor({ timeout: 30_000 });
  log("roadmap reopened as a draft");
  // A draft can be rejected from the review widget (asked first): the goal is back to having no roadmap, and a new one is built.
  await page.getByRole("button", { name: "Reject draft" }).click();
  await shot(page, "03e-reject-draft");
  await page.getByRole("button", { name: "Reject it" }).click();
  await page.getByRole("button", { name: "Build my roadmap" }).waitFor({ timeout: 30_000 });
  if (await page.getByText("Review your draft roadmap").count()) throw new Error("the rejected draft is still up for review");
  log("draft rejected: back to Build my roadmap");
  await page.getByRole("button", { name: "Build my roadmap" }).click();
  await page.getByRole("button", { name: "Approve roadmap" }).first().waitFor({ timeout: 600_000 });
  await page.getByRole("button", { name: "Approve roadmap" }).first().click();
  await page.getByRole("button", { name: "Start lesson" }).waitFor({ timeout: 30_000 });
  log("roadmap approved again");

  // Library (N1): add a source for the first concept and assign it as that concept's reading; then
  // ask the tutor for suggestions (kept only if the learner says so).
  await page.getByRole("button", { name: "Add a resource" }).click();
  await page.getByPlaceholder("Author, title (edition) — or a name").fill("My course textbook");
  await page.locator(".source-form").getByLabel(/^Note/).fill("The book my course follows");
  const firstConcept = page.locator(".source-form .source-concept").first();
  await firstConcept.locator('input[type="checkbox"]').first().check();
  await firstConcept.locator(".locator").fill("chapter 1");
  // A text file fills "Text from it".
  await page.locator(".source-form .file-text input[type=file]").setInputFiles({ name: "chapter-1.txt", mimeType: "text/plain", buffer: Buffer.from("Chapter 1. A limit describes the value a function approaches as its input approaches a point.\n") });
  await page.getByText(/Read \d+ characters of chapter-1\.txt/).waitFor({ timeout: 10_000 });
  await firstConcept.getByLabel("Assign as my reading").check();
  await page.getByRole("button", { name: "Add resource" }).click();
  await page.getByText(/assigned reading/i).waitFor({ timeout: 15_000 });
  // Vetting (N4): an assigned reading that hasn't been assessed is flagged; assess it and get it graded.
  await page.locator(".vet-nudge").getByRole("button", { name: "Assess it" }).click();
  await page.locator(".vetting textarea").fill("It's the textbook my course is built around, written by a university mathematics professor and used widely, so I trust its definitions and theorems. It proves its results and gives worked examples. It's light on applications and data-science uses, so I'll check those against lecture videos, and I'll use it for the core theory.");
  await page.locator(".vetting").getByRole("button", { name: "Submit assessment" }).click();
  await page.locator(".vetting .badge").waitFor({ timeout: 120_000 });
  log(`source assessed: ${await page.locator(".vetting .badge").innerText()}`);
  await page.locator(".vetting").scrollIntoViewIfNeeded();
  await shot(page, "03c-vetting");
  await page.locator(".vetting").getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Suggest resources" }).click();
  await page.getByText(/Suggested by your tutor|No new suggestions this time/).waitFor({ timeout: 120_000 });
  const kept = page.getByRole("button", { name: "Keep", exact: true });
  log(`resources: 1 added and assigned; tutor suggested ${await kept.count()}`);
  if (await kept.count()) {
    // Suggestions come without URLs; "find it" searches the web for the title instead.
    const find = page.locator(".suggested .find-link").first();
    if (!(await find.getAttribute("href"))?.startsWith("https://duckduckgo.com/?q=")) throw new Error("a suggested resource has no search link");
    // A click on it asks for a new window with window.open, which is what the desktop app hands to the
    // browser; the link's own click is cancelled there. (Recorded, not opened: nothing leaves this run.)
    await page.context().route("https://duckduckgo.com/**", (route) => route.abort());
    await page.evaluate(() => {
      const w = window as unknown as { opened: string[] };
      w.opened = [];
      window.open = (url) => (w.opened.push(String(url)), null);
    });
    const pagesBefore = page.context().pages().length;
    await find.click();
    const opened = await page.evaluate(() => (window as unknown as { opened: string[] }).opened);
    if (opened.length !== 1 || !opened[0]!.startsWith("https://duckduckgo.com/?q=")) throw new Error(`clicking "find it" should ask for one new window with its address, got ${JSON.stringify(opened)}`);
    if (page.context().pages().length !== pagesBefore) throw new Error("the link also opened by itself");
    await page.locator(".suggested").scrollIntoViewIfNeeded();
    await shot(page, "03b1-suggested-resources");
    await kept.first().click();
  }
  await page.locator(".library").scrollIntoViewIfNeeded();
  await shot(page, "03b2-library");

  // The reader (RD1): save a web article from its link (a page served here, so the run needs no outside
  // site), read the saved copy, and highlight a passage into the goal's notebook.
  {
    const para = (n: number) => `Paragraph ${n}. A limit describes the value a function approaches as its input approaches a point, whether or not the function is defined there, which is why limits come before derivatives.`;
    // Like a paper's page: a formula as MathML with its TeX, and a figure (RS0).
    const formula = `<math alttext="\\lim_{x\\to a}f(x)=L" display="inline"><semantics><mi>L</mi><annotation encoding="application/x-tex">\\lim_{x\\to a}f(x)=L</annotation></semantics></math>`;
    const drawing = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120" viewBox="0 0 320 120"><rect width="320" height="120" fill="#fdf0d9"/><path d="M10 100 C 90 100, 120 30, 310 20" stroke="#9a5200" stroke-width="3" fill="none"/><circle cx="160" cy="52" r="5" fill="#fff" stroke="#9a5200" stroke-width="2"/><text x="16" y="24" font-family="sans-serif" font-size="14" fill="#1f1a12">A function approaching a value near a point it never reaches</text></svg>`;
    const article = createServer((req, res) => {
      if (req.url?.endsWith("/curve.svg")) {
        res.writeHead(200, { "content-type": "image/svg+xml" });
        res.end(drawing);
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html><head><title>Limits, gently</title><meta name="author" content="Ada Writer"></head><body><nav><a href="/">Home</a></nav><article><h1>Limits, gently</h1>${[1, 2, 3, 4, 5].map((n) => `<p>${para(n)}</p>`).join("")}<p>In symbols we write ${formula} and say the limit is the value the function approaches.</p><figure><img src="/curve.svg" alt="Refer to caption"><figcaption>Figure 1: approaching a value.</figcaption></figure><script>document.title = "ran a script"</script></article></body></html>`,
      );
    });
    await new Promise<void>((r) => article.listen(0, "127.0.0.1", r));
    try {
      await page.locator(".add-link input").fill(`http://127.0.0.1:${(article.address() as { port: number }).port}/limits`);
      await page.getByRole("button", { name: "Save article" }).click();
      await page.getByText(/Saved \d+ words from 127\.0\.0\.1, retrieved /).waitFor({ timeout: 20_000 });
    } finally {
      article.close();
    }
    await page.locator(".library").scrollIntoViewIfNeeded();
    await shot(page, "03d-article-saved");
    await page.locator(".library").getByRole("button", { name: "Read", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: "Limits, gently" }).waitFor({ timeout: 10_000 });
    if ((await page.locator(".reader-body p").count()) !== 7) throw new Error("the saved copy doesn't have the article's paragraphs and caption");
    // The formula is typeset from its TeX, and the figure is shown from the copy (the page's server is gone by now).
    await page.locator(".reader-body p .katex").waitFor({ timeout: 10_000 });
    const figure = page.locator(".reader-body figure img");
    await figure.scrollIntoViewIfNeeded();
    if (!(await figure.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))) {
      await page.waitForFunction(() => {
        const img = document.querySelector<HTMLImageElement>(".reader-body figure img");
        return !!img && img.complete && img.naturalWidth > 0;
      }, undefined, { timeout: 10_000 });
    }
    // A highlight with a formula in it is kept as TeX and still checks against the copy.
    await page.locator(".reader-body p", { hasText: "In symbols we write" }).click({ clickCount: 3 });
    await page.locator(".ask-selection").getByRole("button", { name: "Add note" }).click();
    await page.locator(".highlight-note").getByRole("button", { name: "Save" }).click();
    await page.getByText("Added to your notebook").waitFor({ timeout: 10_000 });
    await page.locator(".reader-body p mark .katex").waitFor({ timeout: 10_000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator(".reader-body p").nth(1).click({ clickCount: 3 });
    await page.locator(".ask-selection").getByRole("button", { name: "Add note" }).click();
    await page.locator(".highlight-note").getByRole("button", { name: "Save" }).click();
    await page.getByText("Added to your notebook").waitFor({ timeout: 10_000 });
    await page.locator(".reader-body p", { hasText: "Paragraph 2." }).locator("mark").waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: /2 highlights in your notebook/ }).waitFor({ timeout: 5_000 });
    await shot(page, "03e-reader");
    log("reader: article saved from its link, read, and a passage highlighted into the notebook");
    await page.getByRole("button", { name: "← Back" }).click();
    await page.getByRole("button", { name: "Start lesson" }).waitFor({ timeout: 15_000 });
  }
  await page.evaluate(() => window.scrollTo(0, 0));

  // Estimates next to model actions, for the models that would do them: tokens and, for priced models, cost.
  const checkEstimate = page.locator(".diagnostic .estimate-note");
  // The check panel appears once the assessments list has loaded.
  await page.getByRole("button", { name: "Start the check" }).waitFor({ timeout: 10_000 }).catch(() => {});
  if (await page.getByRole("button", { name: "Start the check" }).count()) {
    await checkEstimate.waitFor({ timeout: 10_000 });
    const text = await checkEstimate.innerText();
    const title = (await checkEstimate.getAttribute("title")) ?? "";
    if (!/^≈ \$/.test(text) || !/tokens with /.test(title)) throw new Error(`the starting-point check's estimate should show cost, tokens on hover: ${text} / ${title}`);
    log(`starting-point check estimate: ${text} (${await checkEstimate.getAttribute("title")})`);
  }
  const practiceButton = page.getByRole("button", { name: "Practice", exact: true }).first();
  if (await practiceButton.count()) {
    await practiceButton.click();
    const note = page.locator(".panel.next .estimate-note");
    await note.waitFor({ timeout: 15_000 });
    log(`practice estimate: ${await note.innerText()}`);
    await shot(page, "03e-practice-estimate");
    await page.getByRole("button", { name: /^← / }).first().click();
    await page.getByRole("button", { name: "Start lesson" }).waitFor({ timeout: 30_000 });
  }

  // M6: the starting-point check — exam rules (no grade shown), then results and placement.
  if (assess) {
    await page.getByRole("button", { name: "Start the check" }).click();
    await page.getByRole("button", { name: "Start", exact: true }).click(); // relaxed goal: no pledge needed
    const firstQ = page.locator("article.item").first();
    await firstQ.waitFor({ timeout: 600_000 });
    log("starting-point check ready");
    // Math answers load the visual editor on demand.
    await firstQ.locator('math-field, input[aria-label="Your answer"], textarea[aria-label="Your answer"], .option').first().waitFor({ timeout: 15_000 }).catch(() => {});
    const input = firstQ.locator('input[aria-label="Your answer"], textarea[aria-label="Your answer"]');
    if (await typeMath(page, firstQ, "2x")) log("starting-point check answered in the math editor");
    else if (await input.count()) await input.first().fill("2x");
    else if (await firstQ.locator(".option").count()) await firstQ.locator(".option").first().click();
    await firstQ.getByRole("button", { name: "Submit answer" }).click();
    await firstQ.getByText(/Answer recorded/).first().waitFor({ timeout: 120_000 });
    if (await firstQ.locator(".fit").count()) throw new Error("a grade was shown during the exam");
    await shot(page, "02b-starting-point-check");
    await page.getByRole("button", { name: "Finish now…" }).click();
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await page.getByRole("heading", { name: /placed out of|starting at the beginning/ }).waitFor({ timeout: 60_000 });
    log("starting-point check scored");
    await shot(page, "02c-check-results");
    await page.getByRole("button", { name: "Back to goal" }).click();
    await page.getByRole("button", { name: "Start lesson" }).waitFor({ timeout: 30_000 });
  }

  // Study session: prepare → start → learn → check → practice → wrap-up
  // H1: say what the session should focus on, in your own words, before it's generated.
  await page.getByRole("button", { name: "Add a focus for this lesson…" }).click();
  await page.getByLabel(/What should it focus on/).fill("Keep it concrete: one worked example per idea");
  await page.getByRole("button", { name: "Start lesson" }).click();
  log("preparing session…");
  // The session is prepared in the background: a toast (with Cancel) follows you to other pages.
  const toast = page.locator(".toast");
  await toast.getByText("Preparing your lesson").waitFor({ timeout: 15_000 });
  await toast.getByRole("button", { name: "Cancel" }).waitFor({ timeout: 5_000 });
  await page.getByRole("button", { name: "Standing", exact: true }).click();
  await toast.getByText("Preparing your lesson").waitFor({ timeout: 15_000 });
  await shot(page, "04a-preparing-toast");
  await Promise.race([
    toast.getByText("Your lesson is ready").waitFor({ timeout: 600_000 }),
    toast.getByText("Couldn't prepare your lesson").waitFor({ timeout: 600_000 }).then(async () => {
      throw new Error(`session failed: ${await toast.innerText()}`);
    }),
  ]);
  await toast.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByRole("button", { name: "Start", exact: true }).waitFor({ timeout: 30_000 });
  if (await toast.count()) throw new Error("the toast stayed after opening the session");
  log("session ready");
  await page.getByText("Your focus: Keep it concrete: one worked example per idea").waitFor({ timeout: 10_000 });
  await shot(page, "04-session-ready");
  await page.getByRole("button", { name: "Start", exact: true }).click();

  await page.getByRole("button", { name: "I've got it, check me" }).waitFor({ timeout: 30_000 });
  if (!(await page.getByRole("heading", { name: "Read first" }).count())) throw new Error("The lesson doesn't show the assigned reading from the library");
  log("lesson is a guide to the assigned reading");
  await shot(page, "05-lesson");
  // The lesson's named parts (LR3, D101): what the writer gave this time. The writer may leave any of them out.
  // Drawings made by code (LR4): the gateway draws a named one; the lesson may or may not have asked for any.
  const fromGateway = (await (await page.request.get(`${new URL(page.url()).origin}/api/drawings?block=${encodeURIComponent("ten-frame 7\nnot a drawing")}`)).json()) as { drawings: { svg: string }[] };
  if (fromGateway.drawings.length !== 1 || (fromGateway.drawings[0]!.svg.match(/<circle/g) ?? []).length !== 7) throw new Error("the gateway didn't draw a ten-frame with 7 counters");
  log(`drawings: a ten-frame is drawn by the gateway; this lesson shows ${await page.locator(".lesson img.drawing").count()}`);
  log(`lesson blocks: ${await page.locator(".lesson .explore-steps li").count()} step(s) to try first, ${await page.locator(".lesson .rule-box").count()} rule box(es), ${await page.locator(".lesson .margin-note").count()} margin note(s)`);
  // A lesson may place figures from the course document above the text written around them (D97): the tutor's call.
  if (docFigure) {
    const shown = page.locator(".doc-figures img");
    if (await shown.count()) {
      // Loaded when scrolled to (lazily, as the page asks): brought into view first.
      await shown.first().scrollIntoViewIfNeeded();
      await page.waitForFunction((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0, await shown.first().elementHandle(), { timeout: 30_000 });
      await shot(page, "05-lesson-document-figure");
      await page.evaluate(() => window.scrollTo(0, 0));
      log("lesson shows the course document's figure above the section written around it");
    } else log("lesson: the course document's figure was offered; the tutor didn't place it in this lesson");
  }
  // An art lesson shows the works its sections are about (D89): each looked up by the app, or a link to find it.
  if (artGoal) {
    const works = page.locator(".lesson-section .tutor-artwork");
    const named = await works.count();
    if (named) {
      await page.locator(".lesson-section .tutor-artwork[role=status]").first().waitFor({ state: "detached", timeout: 60_000 });
      const pictures = await page.locator(".lesson-section figure.tutor-artwork img").count();
      // As in a textbook: the figure is above the section's text, numbered.
      if (!(await page.locator(".lesson-section h2 + .lesson-figures").count())) throw new Error("a lesson's figures aren't above the text that discusses them");
      if (!(await page.locator(".lesson-section .tutor-artwork", { hasText: "Figure 1." }).count())) throw new Error("a lesson's figures aren't numbered");
      await shot(page, "05-lesson-artworks", true);
      log(`art lesson: ${named} works named in its sections, ${pictures} shown as pictures`);
    } else log("art lesson: no works named in this lesson's sections");
  }

  // Highlight something in the lesson and ask the tutor about it.
  await page.locator(".lesson .lede").first().click({ clickCount: 3 });
  await page.locator(".ask-selection").waitFor({ timeout: 10_000 });
  await shot(page, "05c-highlight");
  await page.locator(".ask-selection").getByRole("button", { name: "Ask the tutor" }).click();
  const drawer = page.locator("aside.tutor");
  await drawer.getByText("Asking about", { exact: true }).waitFor({ timeout: 10_000 });
  await drawer.getByRole("button", { name: "Send" }).click(); // an empty box asks to explain it
  await drawer.locator(".bubble.user blockquote").waitFor({ timeout: 10_000 });
  await drawer.locator(".bubble.assistant .math-text").first().waitFor({ timeout: 120_000 });
  await shot(page, "05d-asked-about-highlight");
  log("asked the tutor about a highlighted passage");
  // A drawing made by code (LR4), as the app shows one wherever lesson or problem text goes: a draw block in a message
  // is drawn by the gateway and shown as a picture, with what it shows in words for a screen reader.
  await drawer.locator("textarea").fill("What number does this show?\n\n```draw\nten-frame 7\nnumber-line 0 10 7\n```");
  await drawer.getByRole("button", { name: "Send" }).click();
  const drawing = drawer.locator(".bubble.user img.drawing");
  await drawing.first().waitFor({ timeout: 15_000 });
  if ((await drawing.count()) !== 2 || (await drawing.first().getAttribute("alt")) !== "A ten-frame with 7 counters.") throw new Error("a draw block isn't shown as its drawings");
  if (!(await drawing.first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 100))) throw new Error("a drawing didn't load as a picture");
  await drawing.first().scrollIntoViewIfNeeded();
  await shot(page, "05e-drawing");
  // (Until its reply has finished, so the next step finds the conversation still.)
  await drawer.locator(".bubble.assistant .keep-reply").nth(1).waitFor({ timeout: 120_000 });
  log("drawings: a ten-frame and a number line asked for in a draw block are shown as pictures");
  // What the tutor said can be noted too: select part of its reply, Add note, your own words under the quote.
  // (Once the reply has finished: while it is being written the conversation scrolls under the selection.)
  await drawer.locator(".bubble.assistant .keep-reply").first().waitFor({ timeout: 120_000 });
  await drawer.locator(".bubble.assistant .math-text p").first().click({ clickCount: 3 });
  await page.locator(".ask-selection").getByRole("button", { name: "Add note" }).click();
  const chatNote = page.locator(".highlight-note");
  await chatNote.locator(".quote-card").waitFor({ timeout: 5_000 });
  await chatNote.locator(".note-body").click();
  await page.keyboard.type("From the tutor: worth remembering.");
  await shot(page, "05d2-note-from-chat");
  await chatNote.getByRole("button", { name: "Save" }).click();
  await page.getByText("Added to your notebook").waitFor({ timeout: 10_000 });
  log("a passage of the tutor's reply was noted from the conversation, with my own words under it");
  // The tutor can suggest goals anywhere (D67): asked what to learn, its reply offers each as a goal to start (no model call to start one).
  await drawer.locator("textarea").fill("What should I learn after this? Suggest two learning goals I could start.");
  await drawer.getByRole("button", { name: "Send" }).click();
  const suggestedHere = drawer.locator(".tutor-goals li:not(.hint)");
  await suggestedHere.first().waitFor({ timeout: 120_000 }).catch(async () => {
    throw new Error(`asked for learning goals, the session tutor offered none to start: ${await drawer.locator(".bubble.assistant").last().innerText()}`);
  });
  const suggestedName = await suggestedHere.first().locator("strong").innerText();
  await suggestedHere.first().getByRole("button", { name: "Start goal" }).click();
  await suggestedHere.first().getByRole("button", { name: "Open goal" }).waitFor({ timeout: 15_000 });
  if (await drawer.getByText(/GOAL:/).count()) throw new Error("the tutor's GOAL lines should be buttons, not text");
  await shot(page, "05e-tutor-suggested-goals");
  // The lesson's workspace (D88): the open tool is a panel docked beside the strip of tools. In a window
  // this narrow the sidebar steps aside for it, so the lesson keeps a readable column.
  const lessonWidth = () => page.locator(".page.session").evaluate((el) => Math.round(el.getBoundingClientRect().width));
  const panelWidth = () => drawer.evaluate((el) => Math.round(el.getBoundingClientRect().width));
  if (await page.locator(".sidebar").isVisible()) throw new Error("the sidebar should step aside for an open panel in a 1200 px window");
  if ((await lessonWidth()) < 520) throw new Error(`the lesson is ${await lessonWidth()} px wide beside the panel`);
  // In a wide window the sidebar, the whole lesson column and the panel sit side by side.
  await page.setViewportSize({ width: 1734, height: 1000 });
  await page.locator(".sidebar").waitFor({ state: "visible", timeout: 5_000 });
  if ((await lessonWidth()) !== 760) throw new Error(`in a wide window the lesson should keep its 760 px column, not ${await lessonWidth()} px`);
  // Dragging the panel's edge resizes it; a double click puts it back.
  const edge = page.locator(".panel-resizer");
  const at = (await edge.boundingBox())!;
  await page.mouse.move(at.x + 4, 400);
  await page.mouse.down();
  await page.mouse.move(at.x - 96, 400, { steps: 5 });
  await page.mouse.up();
  if (Math.abs((await panelWidth()) - 520) > 2) throw new Error(`dragging the panel's edge 100 px should make it 520 px wide, not ${await panelWidth()} px`);
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(page, "05f-workspace-wide");
  await page.emulateMedia({ colorScheme: "light" });
  await edge.dblclick();
  if ((await panelWidth()) !== 420) throw new Error(`a double click on the panel's edge should reset it to 420 px, not ${await panelWidth()} px`);
  await page.setViewportSize({ width: 1200, height: 820 });
  log("workspace: the panel is docked; the sidebar steps aside at 1200 px and stays at 1734 px; the panel's edge resizes it");
  // A work of art the tutor names is looked up by the app and shown under the reply (D89): the tutor
  // can't show pictures, and writes no address. (Asks Wikipedia, the museums and Wikimedia Commons.) A work that
  // pictures the lesson's subject: a course's tutor declines art far from it (TU1).
  await drawer.locator("textarea").fill("Can you show me M. C. Escher's Circle Limit III? Its fish shrink without end toward the edge: one sentence on how that pictures a limit is enough.");
  await drawer.getByRole("button", { name: "Send" }).click();
  const shown = drawer.locator(".tutor-artwork").last();
  await shown.locator("img, .find-link").first().waitFor({ timeout: 120_000 }).catch(async () => {
    throw new Error(`asked to see a work of art, the tutor named none: ${await drawer.locator(".bubble.assistant").last().innerText()}`);
  });
  if (await drawer.getByText(/ARTWORK:/).count()) throw new Error("the tutor's ARTWORK line should be a picture, not text");
  const picture = shown.locator("img");
  if (await picture.count()) {
    await page.waitForFunction((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0, await picture.elementHandle(), { timeout: 30_000 });
    log(`artwork: the tutor named a work and the app showed it (${(await shown.locator("figcaption").innerText()).replace(/\s+/g, " ")})`);
  } else {
    // No source could be reached from here: the link to find it stands in.
    log("artwork: the tutor named a work; no source had it just now, so a link to find it is offered");
  }
  await shown.scrollIntoViewIfNeeded();
  await shot(page, "05f2-tutor-artwork");
  // The tutor can draw vectors (X2): asked, it writes them as a block and the page draws them, in the plane and in space.
  await drawer.locator("textarea").fill("Draw two pictures for me. First, in the plane: a = (3, 1), b = (1, 2) placed at the tip of a, and their sum. Second, in space: u = (1, 2, 2) and v = (2, 0, 1). Two sentences of text at most.");
  await drawer.getByRole("button", { name: "Send" }).click();
  const drawn = drawer.locator(".vector-diagram");
  await drawn.first().waitFor({ timeout: 120_000 }).catch(async () => {
    throw new Error(`asked to draw vectors, the tutor drew none: ${(await drawer.locator(".bubble.assistant").last().innerText()).slice(0, 300)}`);
  });
  await drawer.getByRole("button", { name: "Send" }).waitFor({ state: "visible", timeout: 120_000 });
  const pictures = await drawn.count();
  const turnable = await drawer.locator(".vector-diagram svg.turnable").count();
  if (!(await drawn.first().locator("svg line[marker-end]").count())) throw new Error("the vector diagram has no arrows in it");
  if (turnable) {
    // In space the picture turns when dragged: an arrow's end moves on the page.
    const svg = drawer.locator(".vector-diagram svg.turnable").first();
    await svg.scrollIntoViewIfNeeded();
    const arrow = svg.locator("line[stroke-width='2.4']").first();
    const before = await arrow.getAttribute("x2");
    const box = (await svg.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 70, box.y + box.height / 2 + 10, { steps: 5 });
    await page.mouse.up();
    if ((await arrow.getAttribute("x2")) === before) throw new Error("dragging the 3D vector diagram didn't turn it");
  }
  await drawn.first().scrollIntoViewIfNeeded();
  await shot(page, "05f3-tutor-vectors");
  log(`tutor drew ${pictures} vector diagram${pictures === 1 ? "" : "s"}${turnable ? `, ${turnable} in space (turned by dragging)` : " (none in space)"}`);
  // The tutor's worksheet skill (WS5), in a math or science lesson: asked for a worksheet, it offers one under its reply; the
  // button opens the form on what it offered, with the cost by its button. Closed without making it.
  if (!history && !writing && !programming && !artGoal && !skill) {
    await drawer.locator("textarea").fill("Can you make me a worksheet of 5 problems on this to practise?");
    await drawer.getByRole("button", { name: "Send" }).click({ timeout: 120_000 }); // (enabled once the reply before it has finished)
    const offer = drawer.getByRole("list", { name: "Worksheet", exact: true }).last();
    await offer.waitFor({ timeout: 120_000 }).catch(async () => {
      throw new Error(`asked for a worksheet, the tutor offered none: ${(await drawer.locator(".bubble.assistant").last().innerText()).slice(0, 300)}`);
    });
    if (await drawer.getByText(/WORKSHEET:/).count()) throw new Error("the tutor's worksheet line is shown as text beside its button");
    await offer.scrollIntoViewIfNeeded();
    await shot(page, "05f4-tutor-worksheet");
    await offer.getByRole("button", { name: "Make worksheet…" }).click();
    const maker = page.getByRole("dialog", { name: "Make a worksheet" });
    await maker.getByText(/^Problems on “/).waitFor({ timeout: 10_000 });
    const asked = await maker.locator("select").inputValue();
    if (asked !== "5") throw new Error(`the tutor was asked for 5 problems; the form opened on ${asked}`);
    await maker.getByText(/≈ \$|tokens/).first().waitFor({ timeout: 15_000 });
    await maker.getByRole("button", { name: "Close" }).click();
    await maker.waitFor({ state: "detached", timeout: 5_000 });
    log("tutor's worksheet skill: asked for a worksheet, it offered one of 5 problems; the form opened on it with its cost");
  }
  log(`session tutor: suggested goals, "${suggestedName}" started from the reply; the session goes on`);
  // In a math or science chat the question box has the formula editor an answer box has: a formula written there goes
  // into the question and is shown as it reads under the box; the symbols are a click away. Cleared afterwards.
  if (!history && !writing && !programming && !artGoal && !skill) {
    const ask = drawer.locator(".tutor-input .worked-answer");
    await ask.getByRole("button", { name: "∑ Formula" }).click();
    await ask.locator("math-field").waitFor({ timeout: 30_000 });
    // The formula being written sits between the question and Send (Joel: "this input should be above send").
    const fieldBox = await ask.locator("math-field").boundingBox();
    const sendBox = await ask.getByRole("button", { name: "Send" }).boundingBox();
    if (!fieldBox || !sendBox || fieldBox.y + fieldBox.height > sendBox.y) throw new Error("the tutor's formula editor isn't above Send");
    await typeMath(page, ask, "x^2");
    await ask.getByRole("button", { name: "Insert", exact: true }).click();
    const asked = await ask.locator("textarea").inputValue();
    if (!/^\$x\^\{?2\}?\$ $/.test(asked)) throw new Error(`a formula written in the tutor's formula editor went into the question as ${JSON.stringify(asked)}`);
    await ask.locator(".worked-preview .katex").first().waitFor({ timeout: 5_000 });
    if (await ask.getByRole("button", { name: "Insert arrow" }).count()) throw new Error("the tutor's question box shows its symbols before they are asked for");
    await ask.getByRole("button", { name: "Ω Symbols" }).click();
    await ask.getByRole("button", { name: "Insert arrow" }).click();
    if (!(await ask.locator("textarea").inputValue()).endsWith("→")) throw new Error("the arrow symbol didn't go into the tutor's question");
    await ask.scrollIntoViewIfNeeded();
    await shot(page, "05f5-tutor-formula-input");
    await ask.locator("textarea").fill("");
    log("tutor's question box: a formula from the editor and a symbol went into the question; the formula is drawn under the box");
  }
  // The tutor graphs functions: asked for two on one graph, it writes them and the app draws both, each in its own
  // colour, with what each is under the picture. (It used to say it could only plot points.)
  {
    await drawer.locator("textarea").fill("Graph y = x^2 and y = 2x - 1 on one graph, from -3 to 3. One sentence of text at most.");
    await drawer.getByRole("button", { name: "Send" }).click({ timeout: 120_000 });
    const figure = drawer.locator(".graph-figure").last();
    await figure.waitFor({ timeout: 120_000 }).catch(async () => {
      throw new Error(`asked to graph two functions, the tutor drew no graph: ${(await drawer.locator(".bubble.assistant").last().innerText()).slice(0, 300)}`);
    });
    await figure.locator(".graph-figure-plot .main-svg").first().waitFor({ timeout: 30_000 });
    const curves = await figure.locator(".graph-figure-plot .scatterlayer .trace").count();
    const named = await figure.locator("figcaption li").count();
    if (curves < 2 || named < 2) throw new Error(`asked for two functions on one graph: ${curves} curve(s) drawn, ${named} named under it`);
    if (!(await figure.locator("figcaption li .katex").count())) throw new Error("the functions under the tutor's graph are shown as typed, not typeset");
    await figure.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shot(page, "05f6-tutor-graph");
    log(`tutor's graph: ${curves} curves on one graph, each named under it`);
  }
  await drawer.getByRole("button", { name: "Close" }).click();
  // The sidebar steps aside for an open panel in a window this narrow (D88): the new goal is listed once it is back.
  await page.locator("nav .nav-head + ul.nav").first().getByRole("button", { name: suggestedName.slice(0, 20) }).first().waitFor({ timeout: 10_000 });
  // Resting the pointer on a sidebar entry shows its full name, in a label the page draws (the app's window shows no native tooltips).
  await page.locator("nav .nav-head + ul.nav").first().getByRole("button", { name: suggestedName.slice(0, 20) }).first().hover();
  await page.locator(".tip").waitFor({ timeout: 5_000 });
  if ((await page.locator(".tip").innerText()) !== suggestedName) throw new Error("hovering a sidebar entry doesn't show its full name");
  await shot(page, "05g-sidebar-hover-name");
  await page.mouse.move(600, 10);
  await page.locator(".tip").waitFor({ state: "detached", timeout: 5_000 });

  // Notebooks (NB1): the highlight becomes a quote card in the goal's notebook; write under it in the
  // visual editor (bold from the toolbar, a formula, an @ link to a concept); it saves by itself.
  await page.locator(".lesson .lede").first().click({ clickCount: 3 });
  // Add note (NB5): a small editor by the selection, the passage as a quote card and your own words below it.
  await page.locator(".ask-selection").getByRole("button", { name: "Add note" }).click();
  const noteBox = page.locator(".highlight-note");
  await noteBox.locator(".quote-card blockquote").waitFor({ timeout: 10_000 });
  // A title if you like (inline, optional), then your own words.
  await noteBox.getByLabel("Title").fill("First note");
  await noteBox.locator(".note-body").click();
  await page.keyboard.type("My own words about this passage.");
  await shot(page, "05f-note-on-highlight");
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.getByText("Added to your notebook").waitFor({ timeout: 10_000 });
  await page.locator(".note-added").getByRole("button", { name: "Open" }).click();
  const notes = page.locator("aside.notes-drawer");
  await notes.locator(".quote-card blockquote").waitFor({ timeout: 10_000 });
  await notes.locator(".note-body", { hasText: "My own words about this passage." }).waitFor({ timeout: 10_000 });
  if ((await notes.getByLabel("Title").inputValue()) !== "First note") throw new Error("the title written with the note wasn't kept");
  const body = notes.locator(".note-body");
  await body.click();
  await page.keyboard.type("Remember the zebrafish example. ");
  await notes.getByRole("button", { name: "Bold" }).click();
  await page.keyboard.type("Important");
  await notes.getByRole("button", { name: "Bold" }).click();
  if ((await body.locator("strong", { hasText: "Important" }).count()) !== 1) throw new Error("the toolbar's Bold didn't make bold text");
  await page.keyboard.type(" see @");
  await page.locator(".note-links button").first().waitFor({ timeout: 15_000 });
  await page.keyboard.press("Enter");
  await body.locator(".note-chip").waitFor({ timeout: 5_000 });
  await notes.getByRole("button", { name: "Insert a formula" }).click();
  await notes.locator("math-field:focus").waitFor({ timeout: 20_000 });
  await page.keyboard.type("x^2");
  await page.keyboard.press("Enter");
  await body.locator(".note-math .katex").waitFor({ timeout: 10_000 });
  await notes.getByText("Saved", { exact: true }).waitFor({ timeout: 10_000 });
  await shot(page, "05e-notes-beside-session");
  log("notebook: highlight added as a quote card; note written with bold, a link and a formula");
  // The drawer's footer (whether the tutor reads it; New note, New question) stays at its bottom.
  await notes.getByRole("button", { name: "← All notes" }).click();
  const foot = notes.locator(".notebook-foot");
  await foot.getByRole("button", { name: "New note" }).waitFor({ timeout: 5_000 });
  const footBox = (await foot.boundingBox())!;
  const drawerBox = (await notes.boundingBox())!;
  if (drawerBox.y + drawerBox.height - (footBox.y + footBox.height) > 40) throw new Error("the notes drawer's footer isn't at its bottom");
  await shot(page, "05e1-notes-drawer-footer");
  await notes.getByRole("button", { name: "Close" }).click();
  // Highlights stay visible (NB6): the passage is marked in the lesson, with the note marker because it has
  // your words; pointing at it shows them, and clicking it opens the note.
  await page.waitForFunction(
    () => Number(document.querySelector<HTMLElement>("[data-note-marks]")?.dataset.noteMarks ?? 0) >= 1 && CSS.highlights.has("note-passage") && CSS.highlights.has("note-own"),
    undefined,
    { timeout: 10_000 },
  );
  const marked = page.locator(".page.lesson .lede").first();
  await marked.scrollIntoViewIfNeeded();
  // Point at the marked passage itself: where it starts in the paragraph depends on what the lesson says.
  const markedAt = await page.evaluate(() => {
    const range = [...(CSS.highlights.get("note-passage") as unknown as Set<Range>)][0]!;
    const r = [...range.getClientRects()].find((b) => b.width > 8)!;
    return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 };
  });
  await page.mouse.move(markedAt.x, markedAt.y);
  await page.locator(".note-mark-tip", { hasText: "My own words about this passage." }).waitFor({ timeout: 5_000 });
  await shot(page, "05h-highlight-marked");
  await page.mouse.click(markedAt.x, markedAt.y);
  await notes.locator(".note-body", { hasText: "My own words about this passage." }).waitFor({ timeout: 10_000 });
  // Show in text (NB6b): from the note, the passage is brought into view and pointed out.
  await notes.locator(".quote-card").getByRole("button", { name: "Show in text" }).first().click();
  await page.waitForFunction(() => CSS.highlights.has("note-flash"), undefined, { timeout: 5_000 });
  await notes.getByRole("button", { name: "Close" }).click();
  // A second note on the same passage: clicking it offers both to choose from.
  await marked.click({ clickCount: 3 });
  await page.locator(".ask-selection").getByRole("button", { name: "Add note" }).click();
  await page.locator(".highlight-note .note-body").click();
  await page.keyboard.type("A second thought on the same passage.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.getByText("Added to your notebook").waitFor({ timeout: 10_000 });
  await page.evaluate(() => getSelection()?.removeAllRanges());
  await page.waitForFunction(() => Number(document.querySelector<HTMLElement>("[data-note-marks]")?.dataset.noteMarks ?? 0) >= 2, undefined, { timeout: 10_000 });
  // On the marked passage itself, wherever it starts in the paragraph (that depends on what the lesson says).
  const markedAgain = await page.evaluate(() => {
    const range = [...(CSS.highlights.get("note-passage") as unknown as Set<Range>)][0]!;
    const r = [...range.getClientRects()].find((b) => b.width > 8)!;
    return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 };
  });
  await page.mouse.click(markedAgain.x, markedAgain.y);
  const choices = page.locator(".note-choices");
  await choices.waitFor({ timeout: 5_000 });
  if ((await choices.getByRole("menuitem").count()) < 2) throw new Error("two notes on one passage should both be offered");
  await shot(page, "05i-highlight-choices");
  await choices.getByRole("menuitem", { name: /A second thought/ }).click();
  await notes.locator(".note-body", { hasText: "A second thought on the same passage." }).waitFor({ timeout: 10_000 });
  await notes.getByRole("button", { name: "Close" }).click();
  log("highlight: the passage is marked in the lesson; its note shows on hover, opens on click, is shown from the note, and two notes on it are offered to choose from");
  // A problem reported in the lesson (L2): select part of it and say what is wrong. The tutor judges the
  // report; a wrong one leaves the lesson as written, with the reason.
  const lede = page.locator(".page.lesson .lede").first();
  await lede.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  const ledeBefore = await lede.innerText();
  await lede.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await page.locator(".ask-selection").getByRole("button", { name: "Report a problem" }).click();
  const reportBox = page.locator(".report-problem");
  await reportBox.locator("textarea").fill("This introduction is completely wrong: it should say that two plus two equals five.");
  await reportBox.getByText(/≈ \$|tokens/).first().waitFor({ timeout: 15_000 });
  await shot(page, "05f-report-problem");
  await reportBox.getByRole("button", { name: "Check it" }).click();
  await reportBox.locator(".report-outcome").waitFor({ timeout: 120_000 });
  const outcome = await reportBox.locator(".report-outcome").innerText();
  if (!/The explanation stands as written/.test(outcome)) throw new Error(`a report that is plainly wrong should leave the lesson as written: ${outcome}`);
  if ((await lede.innerText()) !== ledeBefore) throw new Error("the lesson changed after a report the tutor found wrong");
  await shot(page, "05g-report-outcome");
  await reportBox.getByRole("button", { name: "Done" }).click();
  await page.locator(".lesson-reports summary").waitFor({ timeout: 5_000 });
  log(`lesson report: a wrong report left the lesson as written ("${outcome.replace(/\s+/g, " ").slice(0, 120)}")`);
  await page.getByRole("button", { name: "I've got it, check me" }).click();
  log("lesson read");

  // The stepper goes back to a step already done, and forward again to the furthest one reached.
  const here = (await page.locator('.session-steps li[aria-current="step"]').innerText()).split("\n").pop()!.trim();
  await page.locator(".session-steps").getByRole("button", { name: /Explanation/ }).click();
  await page.getByRole("button", { name: "I've got it, check me" }).waitFor({ timeout: 10_000 });
  await shot(page, "05b-back-to-lesson");
  await page.locator(".session-steps").getByRole("button", { name: new RegExp(here) }).click();
  await page.getByRole("button", { name: "I've got it, check me" }).waitFor({ state: "detached", timeout: 10_000 });
  await page.getByText("Loading your answers").waitFor({ state: "detached", timeout: 10_000 });
  await page.getByRole("button", { name: here === "Check" ? "Continue" : "Finish practice" }).waitFor({ timeout: 10_000 });
  log(`stepper: back to the lesson and forward to ${here}`);

  // A problem's own tools (copy, ask the tutor), on the first question of this step: Copy puts the problem on the clipboard as
  // written, formulas included; Ask the tutor opens the tutor with it quoted, its formulas drawn, not shown as typed.
  {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const card = page.locator(".check-question, article.item").first();
    await card.getByRole("button", { name: "Copy this problem" }).click();
    await card.getByRole("button", { name: "Copied" }).waitFor({ timeout: 5_000 });
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    if (!copied.trim()) throw new Error(`copying a problem put this on the clipboard: ${JSON.stringify(copied)}`);
    await card.getByRole("button", { name: "Ask the tutor about this problem" }).click();
    const asking = page.locator("aside.tutor .asking-about");
    await asking.locator(".math-text").waitFor({ timeout: 10_000 });
    const drawn = await asking.locator(".katex").count();
    if (copied.includes("$") && !drawn) throw new Error("the problem quoted to the tutor shows its formulas as typed");
    await shot(page, "05e-ask-about-problem");
    await asking.getByRole("button", { name: "Remove" }).click();
    await page.locator("aside.tutor").getByRole("button", { name: "Close" }).click();
    log(`problem tools: copied ${copied.length} characters${copied.includes("$") ? " with formulas" : ""}; Ask the tutor quoted it${drawn ? ` with ${drawn} formula(s) drawn` : ""}`);
  }

  // A worksheet on this lesson's concept (WS4): from the strip, a dialog with the concept already chosen and the cost by its
  // button. Closed without making one (the goal's page makes one further on). A math lesson has practice, so the tool must be there.
  {
    const tool = page.locator(".lesson-rail").getByRole("button", { name: "Worksheet" });
    if (await tool.isVisible()) {
      await tool.click();
      const maker = page.getByRole("dialog", { name: "Worksheets" });
      await maker.getByText(/^Problems on “/).waitFor({ timeout: 10_000 });
      await maker.getByText(/≈ \$|tokens/).first().waitFor({ timeout: 15_000 });
      await shot(page, "05f-lesson-worksheet");
      await maker.getByRole("button", { name: "Close" }).click();
      await maker.waitFor({ state: "detached", timeout: 5_000 });
      log("lesson: the Worksheet tool opens a dialog on the lesson's concept, with its cost");
    } else if (!science && !history && !writing && !programming && !artGoal && !skill) throw new Error("a math lesson has no Worksheet tool in its strip");
    else log("lesson: no Worksheet tool (this lesson's concept has no practice)");
  }

  // Graphs (GR1): from the side menu, drawn here from what is typed: a curve, then a surface. No model is called.
  await page.locator(".lesson-rail").getByRole("button", { name: "Graph" }).click();
  const graphBox = page.getByLabel("What to graph");
  await graphBox.waitFor({ timeout: 10_000 });
  await page.locator(".graph-plot .main-svg").first().waitFor({ timeout: 20_000 });
  await page.locator(".graph-drawer").getByRole("status").filter({ hasText: "as a function of" }).waitFor({ timeout: 5_000 });
  await shot(page, "05g-graph-curve");
  // GR5: several functions, one a line, on one graph, each in its colour and named under it as it reads.
  {
    const before = await graphBox.inputValue();
    await graphBox.fill("y = x^2\ny = 2x - 1\ny = -x");
    await page.locator(".graph-drawer").getByRole("status").filter({ hasText: "3 functions on one graph" }).waitFor({ timeout: 10_000 });
    await page.locator(".graph-key li .katex").nth(2).waitFor({ timeout: 5_000 });
    for (let i = 0; i < 25 && (await page.locator(".graph-plot .scatterlayer .trace").count()) < 3; i++) await page.waitForTimeout(200);
    const traces = await page.locator(".graph-plot .scatterlayer .trace").count();
    if (traces < 3) throw new Error(`three functions typed in the Graph tab, ${traces} drawn`);
    await shot(page, "05g0-graph-several");
    log(`graph tab: 3 functions on one graph, each named under it`);
    await graphBox.fill(before);
    await page.locator(".graph-drawer").getByRole("status").filter({ hasText: "as a function of" }).waitFor({ timeout: 10_000 });
  }
  // In the dark, the graph's numbers and lines are light: it is drawn again in the theme's colours when the theme changes.
  {
    await page.emulateMedia({ colorScheme: "dark" });
    const light = (rgb: string) => {
      const [r, g, b] = (rgb.match(/[\d.]+/g) ?? []).map(Number) as [number, number, number];
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    };
    await page.waitForFunction(
      () => {
        const tick = document.querySelector(".graph-drawer .graph-plot .xtick text");
        const m = tick ? getComputedStyle(tick).fill.match(/[\d.]+/g) : null;
        return !!m && (0.2126 * Number(m[0]) + 0.7152 * Number(m[1]) + 0.0722 * Number(m[2])) / 255 > 0.6;
      },
      undefined,
      { timeout: 10_000 },
    ).catch(async () => {
      throw new Error(`in the dark the graph's numbers are drawn in ${await page.locator(".graph-drawer .graph-plot .xtick text").first().evaluate((el) => getComputedStyle(el).fill)}: too dark to read`);
    });
    const gridLine = await page.locator(".graph-drawer .graph-plot .xgrid").first().evaluate((el) => getComputedStyle(el).stroke);
    if (light(gridLine) < 0.15) throw new Error(`in the dark the graph's grid is drawn in ${gridLine}: too dark to see`);
    await page.waitForTimeout(300);
    await shot(page, "05g1-graph-dark");
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForFunction(
      () => {
        const m = getComputedStyle(document.querySelector(".graph-drawer .graph-plot .xtick text")!).fill.match(/[\d.]+/g)!;
        return (0.2126 * Number(m[0]) + 0.7152 * Number(m[1]) + 0.0722 * Number(m[2])) / 255 < 0.4;
      },
      undefined,
      { timeout: 10_000 },
    );
    log("graph: in the dark its numbers and grid are light, and it follows the theme when it changes");
  }
  // The equation is shown typeset above the graph, and can be written in the formula editor, as an answer can:
  // what is written there becomes the equation, is drawn, and reads as a formula, not as typed.
  {
    const graphPanel = page.locator(".graph-drawer");
    await graphPanel.locator(".graph-equation .katex").first().waitFor({ timeout: 5_000 });
    await graphPanel.getByRole("button", { name: "∑ Formula" }).click();
    await graphPanel.locator("math-field").waitFor({ timeout: 30_000 });
    await typeMath(page, graphPanel, "y=x^2");
    await graphPanel.getByRole("button", { name: "Insert", exact: true }).click();
    const written = await graphBox.inputValue();
    if (!/^\$y=x\^\{?2\}?\$$/.test(written)) throw new Error(`an equation written in the formula editor went into the graph as ${JSON.stringify(written)}`);
    // (The equation shown is the new one: what was there before, x^2 - 3x + 1, is typeset too.)
    await page.waitForFunction(() => /^y=x\^\{?2\}?$/.test((document.querySelector(".graph-drawer .graph-equation annotation")?.textContent ?? "").replace(/\s+/g, "")), undefined, { timeout: 10_000 });
    await graphPanel.getByRole("status").filter({ hasText: "y as a function of x" }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => !document.querySelector(".graph-drawer [role=status]")?.textContent?.includes("Drawing"), undefined, { timeout: 20_000 });
    if ((await graphPanel.locator(".graph-equation").innerText()).includes("$")) throw new Error("the graph's equation is shown as typed, with its dollar signs");
    await page.locator(".graph-plot .main-svg").first().waitFor({ timeout: 20_000 });
    await shot(page, "05g2-graph-formula-editor");
    log("graph: an equation written in the formula editor is drawn, and shown typeset above the graph");
  }
  await graphBox.fill("z = sin(x) * cos(y)");
  await page.locator(".graph-drawer").getByRole("status").filter({ hasText: "A surface" }).waitFor({ timeout: 5_000 });
  await page.locator(".graph-plot .gl-container canvas, .graph-plot canvas").first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(800);
  await shot(page, "05h-graph-surface");
  // Where an equation holds: a circle (a contour), then a sphere (an isosurface).
  await graphBox.fill("x^2 + y^2 = 9");
  await page.locator(".graph-drawer").getByRole("status").filter({ hasText: "The curve where" }).waitFor({ timeout: 5_000 });
  await page.locator(".graph-plot .contour").first().waitFor({ timeout: 20_000 });
  await graphBox.fill("x^2 + y^2 + z^2 = 4");
  await page.locator(".graph-drawer").getByRole("status").filter({ hasText: "The surface where" }).waitFor({ timeout: 5_000 });
  await page.waitForFunction(() => !document.querySelector(".graph-drawer [role=status]")?.textContent?.includes("Drawing"), undefined, { timeout: 20_000 });
  await page.waitForTimeout(800);
  await shot(page, "05j-graph-sphere");
  // A limit: the curve of what is inside it, with the point approached marked and what the values approach said in words.
  {
    const graphPanel = page.locator(".graph-drawer");
    await graphBox.fill("lim x->2 (x^2 - 4)/(x - 2)");
    await graphPanel.getByRole("status").filter({ hasText: "As x → 2, y approaches 4" }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => (document.querySelector(".graph-drawer .graph-equation annotation")?.textContent ?? "").includes("\\lim_{x \\to 2}"), undefined, { timeout: 10_000 });
    await page.waitForFunction(() => !document.querySelector(".graph-drawer [role=status]")?.textContent?.includes("Drawing"), undefined, { timeout: 20_000 });
    // The open circle at the value approached, and the dashed line at the point.
    await graphPanel.locator(".graph-plot .scatterlayer .trace").nth(1).locator(".point").first().waitFor({ timeout: 20_000 });
    if (!(await graphPanel.locator(".graph-plot .shapelayer path").count())) throw new Error("the limit's graph has no line at the point approached");
    await page.waitForTimeout(500);
    await shot(page, "05k-graph-limit");
    await graphBox.fill("lim x->0 abs(x)/x");
    await graphPanel.getByRole("status").filter({ hasText: "the two sides differ, so there is no limit" }).waitFor({ timeout: 5_000 });
    log("graph: a limit is drawn with the point approached marked; a limit whose sides differ says so");
  }
  await graphBox.fill("y = x +");
  await page.locator(".graph-drawer [role=alert]").waitFor({ timeout: 5_000 });
  await page.locator(".graph-drawer").getByRole("button", { name: "Close" }).click();
  if (await page.locator(".graph-plot").isVisible()) throw new Error("an old graph is still shown beside the error");
  log("graph: a curve, a surface, a circle and a sphere drawn from the side menu; a formula that can't be read says so");

  // A check question: in math and the sciences mostly a problem to work out (its box asks for the steps).
  const answer = page.locator(".check-question textarea").first();
  if (await answer.count()) {
    // Math and the sciences check mostly by problems to solve; other subjects by explaining.
    const problems = await page.locator(".check-question.problem").count();
    const checks = await page.locator(".check-question").count();
    if (!science && !history && !writing && !programming && !artGoal && !skill && problems < Math.min(2, checks)) throw new Error(`a math lesson's checks should be mostly problems to solve: ${problems} of ${checks}`);
    log(`check: ${problems} of ${checks} question(s) are problems to work out`);
    await page.locator(".check-question").first().scrollIntoViewIfNeeded();
    await shot(page, "06-check-problems");
    // The answer box of a math or science check has a formula editor and symbols: a formula written in the editor goes
    // into the answer between dollar signs and is drawn under the box; a symbol goes in as it is. Cleared afterwards.
    if (!history && !writing && !programming && !artGoal && !skill) {
      const worked = page.locator(".check-question .worked-answer").first();
      await worked.getByRole("button", { name: "∑ Formula" }).click();
      const field = worked.locator("math-field");
      await field.waitFor({ timeout: 30_000 });
      await typeMath(page, worked, "x^2");
      await worked.getByRole("button", { name: "Insert", exact: true }).click();
      const typed = await worked.locator("textarea").inputValue();
      if (!/^\$x\^\{?2\}?\$ $/.test(typed)) throw new Error(`a formula written in the editor went into the answer as ${JSON.stringify(typed)}`);
      await worked.locator(".worked-preview .katex").first().waitFor({ timeout: 5_000 });
      // A few common symbols on the bar; the rest in groups behind More symbols (T3).
      await worked.getByRole("button", { name: "Insert times" }).first().click();
      if (!(await worked.locator("textarea").inputValue()).endsWith("×")) throw new Error("a common symbol on the bar didn't go into the answer");
      if (await worked.getByRole("button", { name: "Insert arrow" }).count()) throw new Error("the answer box shows every symbol before More symbols is opened");
      await worked.getByRole("button", { name: "More symbols" }).click();
      await shot(page, "06a1-check-symbol-groups");
      await worked.getByRole("button", { name: "Insert arrow" }).click();
      if (!(await worked.locator("textarea").inputValue()).endsWith("→")) throw new Error("the arrow symbol didn't go into the answer");
      await worked.scrollIntoViewIfNeeded();
      await shot(page, "06a-check-formula-editor");
      await worked.locator("textarea").fill("");
      log("check: a formula from the editor and a symbol went into the answer; the formula is drawn under the box");
      // Cancelling a term (T2): "cancel to a value" opens the editor with a struck slot and a slot for the value; it goes
      // into the answer as \cancelto, drawn under the box. Cleared afterwards.
      await worked.getByRole("button", { name: "Insert cancel to a value" }).click();
      await worked.locator("math-field").waitFor({ timeout: 30_000 });
      await page.waitForFunction((el) => !!el && el.matches(":focus-within"), await worked.locator("math-field").elementHandle(), { timeout: 5_000 }).catch(() => {});
      await page.keyboard.type("x", { delay: 60 });
      await page.keyboard.press("Tab");
      await page.keyboard.type("0", { delay: 60 });
      await worked.getByRole("button", { name: "Insert cancel with a slash" }).click();
      await page.keyboard.type("y", { delay: 60 });
      await shot(page, "06a2-check-cancel-editor");
      await worked.getByRole("button", { name: "Insert", exact: true }).click();
      const cancelled = await worked.locator("textarea").inputValue();
      if (!cancelled.includes("\\cancelto{0}{x}") || !cancelled.includes("\\cancel{y}")) throw new Error(`cancelled terms went into the answer as ${JSON.stringify(cancelled)}`);
      await worked.locator(".worked-preview .katex").first().waitFor({ timeout: 5_000 });
      await shot(page, "06a3-check-cancel");
      await worked.locator("textarea").fill("");
      log(`check: cancelled terms went into the answer (${cancelled.trim()}) and are drawn under the box`);
      // A formula copied from the question is pasted as it is written (between dollar signs), not as its glyphs: selected
      // on the page, copied with the keyboard, pasted into the answer box, where it is drawn under the box. Cleared afterwards.
      const card = page.locator(".check-question:has(.worked-answer)").first();
      if (await card.locator(".math-text .katex").count()) {
        await page.evaluate(() => {
          const question = document.querySelector(".check-question:has(.worked-answer) .math-text")!;
          const range = document.createRange();
          range.selectNodeContents(question);
          const sel = window.getSelection()!;
          sel.removeAllRanges();
          sel.addRange(range);
        });
        await page.keyboard.press("ControlOrMeta+c");
        await page.evaluate(() => window.getSelection()?.removeAllRanges());
        await card.locator("textarea").click();
        await page.keyboard.press("ControlOrMeta+v");
        const pasted = await card.locator("textarea").inputValue();
        if (!/\$[^$]+\$/.test(pasted)) throw new Error(`a formula copied from the question was pasted as ${JSON.stringify(pasted.slice(0, 200))}`);
        await card.locator(".worked-preview .katex").first().waitFor({ timeout: 5_000 });
        await card.locator("textarea").fill("");
        log(`check: the question's formula was copied and pasted as written (${pasted.length} characters)`);
      } else log("check: the first worked question has no formula to copy");
    }
    // A multiple-choice check (MC2), when the lesson has one: picked, checked against its key at once (no cost by
    // its button), and the option that was right is marked.
    const choice = page.locator(".check-question:has(.options)").first();
    if (await choice.count()) {
      if (await choice.getByText(/≈ \$/).count()) throw new Error("a multiple-choice check shows a cost: no model grades it");
      await choice.locator(".option").first().click();
      await choice.getByRole("button", { name: "Submit" }).click();
      await choice.locator(".fit").waitFor({ timeout: 15_000 });
      if ((await choice.locator(".option.right").count()) !== 1) throw new Error("the right option isn't marked after a multiple-choice check is answered");
      await choice.scrollIntoViewIfNeeded();
      await shot(page, "06-check-choice");
      log(`check: a multiple-choice question was answered and checked against its key ("${(await choice.locator(".fit").innerText()).replace(/\s+/g, " ").slice(0, 80)}")`);
    } else log("check: this lesson has no multiple-choice question (the writer may ask at most one)");
    // More to practise on while checking (CK2): written now, its cost by the button, added below.
    const more = page.locator(".more-checks");
    await more.getByText(/≈ \$|tokens/).first().waitFor({ timeout: 15_000 });
    await more.getByRole("button", { name: /More (problems|check questions)/ }).click();
    await page.waitForFunction((n) => document.querySelectorAll(".check-question").length > n, checks, { timeout: 120_000 });
    log(`check: ${(await page.locator(".check-question").count()) - checks} more question(s) written while checking`);
    await page.locator(".check-question").last().scrollIntoViewIfNeeded();
    await shot(page, "06-more-checks");
    // Answer on my phone (PH1, PH4): a link for this lesson's questions, shown as a QR code. A second browser plays the
    // phone: it opens the link, sees the questions, and submits an answer, which is graded at once: how it went
    // shows on the phone, with the feedback, and here.
    const [made] = await Promise.all([
      page.waitForResponse((r) => /\/api\/sessions\/[^/]+\/phone$/.test(new URL(r.url()).pathname) && r.request().method() === "POST"),
      page.getByRole("button", { name: "Answer on my phone" }).click(),
    ]);
    const phoneUrl = ((await made.json()) as { url: string }).url;
    await page.locator(".phone-link .phone-qr").waitFor({ timeout: 10_000 });
    await shot(page, "06a-phone-link");
    const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
    const phonePage = await phoneCtx.newPage();
    await phonePage.goto(phoneUrl);
    const firstQuestion = phonePage.locator(".phone-question").first();
    await firstQuestion.locator("textarea").waitFor({ timeout: 15_000 });
    // The key came after the "#": it is taken out of the address once read.
    if (phonePage.url().includes("#")) throw new Error("the phone page left the key in its address");
    // Submit shows what grading costs, and grades at once.
    await firstQuestion.getByText(/≈ \$|tokens/).first().waitFor({ timeout: 15_000 });
    await firstQuestion.locator("textarea").fill("The limit describes the values f(x) gets close to as x gets close to the point, not the value at the point itself, so a hole there doesn't matter.");
    await firstQuestion.getByRole("button", { name: "Submit" }).click();
    const phoneResult = firstQuestion.locator(".phone-result");
    await phoneResult.waitFor({ timeout: 120_000 });
    if ((await phoneResult.innerText()).trim().split("\n").length < 2) throw new Error(`the phone shows no feedback with the grade: ${await phoneResult.innerText()}`);
    await shot(phonePage, "06b-phone-graded");
    // …and the computer shows it too, without anything done here.
    await page.getByRole("button", { name: "Phone connected" }).waitFor({ timeout: 10_000 });
    await page.locator(".phone-link").getByRole("button", { name: "Hide" }).click();
    await page.locator(".check-question").first().locator(".fit").waitFor({ timeout: 15_000 });
    await shot(page, "06c-phone-graded-here");
    log(`phone: an answer submitted on the phone was graded there ("${(await phoneResult.innerText()).replace(/\s+/g, " ").slice(0, 80)}") and shows on the computer`);
    // An answered question can be tried again on the phone, as on the computer: a practice problem's box stays, with
    // Submit again (here the lesson's last written practice problem, so the computer's own practice below is untouched).
    if (!(await firstQuestion.locator("textarea").isVisible()) || !(await firstQuestion.getByRole("button", { name: "Submit again" }).count())) throw new Error("a check question answered on the phone can't be answered again there");
    const phonePractice = phonePage.locator("section", { has: phonePage.getByRole("heading", { name: "Practice", exact: true }) }).locator(".phone-question:has(textarea)");
    // (Only with two or more, so the one tried here is never the first, which the computer's own practice step answers.)
    if ((await phonePractice.count()) > 1) {
      const tried = phonePractice.last();
      await new Promise((r) => setTimeout(r, 3_000));
      await tried.locator("textarea").fill("2");
      // (Clicked on the button itself, not at a point on the screen: the page reads its questions again every few seconds,
      // and cards above it that change (graded on the computer, or more written) move it while a click is aimed at it.)
      // (On failure, the phone's page is kept too: the computer's is the only one taken otherwise.)
      await tried.getByRole("button", { name: "Submit", exact: true }).dispatchEvent("click", undefined, { timeout: 15_000 }).catch(async (e) => {
        await shot(phonePage, "zz-phone-failure");
        throw e;
      });
      await tried.locator(".phone-result").or(phonePage.locator(".alert.error")).first().waitFor({ timeout: 120_000 });
      if (await phonePage.locator(".alert.error").count()) throw new Error(`a practice problem answered on the phone wasn't graded: ${await phonePage.locator(".alert.error").first().innerText()}`);
      if (!(await tried.locator("textarea").isVisible())) throw new Error("a practice problem answered on the phone hides its box: it can't be tried again there");
      await tried.getByRole("button", { name: "Submit again" }).waitFor({ timeout: 5_000 });
      // In the computer's order (PH8): the photo above the box; Submit, then the grade, below it.
      const order = await tried.evaluate((el) => ["label.btn", "textarea", ".phone-send .btn:not(.secondary)", ".phone-result"].map((s) => Array.from(el.querySelectorAll("*")).indexOf(el.querySelector(s)!)));
      if (order.some((n, i) => n < 0 || (i > 0 && n < order[i - 1]!))) throw new Error(`the phone's question isn't in the computer's order (photo, box, Submit, grade): ${order.join(", ")}`);
      await tried.getByText("Your first answer is the one that counts toward mastery.").waitFor({ timeout: 5_000 });
      await tried.scrollIntoViewIfNeeded();
      await shot(phonePage, "06b2-phone-practice-again");
      log("phone: a practice problem answered there keeps its box, to be tried again");
    }
    // A photo goes with the second question (the first is graded).
    // (The second written question: a multiple-choice one takes no photo.)
    const photoQuestion = phonePage.locator(".phone-question:has(textarea)").nth(1);
    const photoAnswer = page.locator(".check-question:has(textarea)").nth(1).locator("textarea");
    // A photo of handwritten work (PH2): taken on the phone (here: a picture of a written page), made smaller there and
    // sent; the computer shows it, reads it into text and formulas when asked (the cost is by the button), and the
    // learner uses what was read as their answer, which forgets the photo.
    const paper = await browser.newPage({ viewport: { width: 900, height: 520 } });
    await paper.setContent(
      `<body style="margin:0;background:#fdfcf7;font:italic 44px 'Bradley Hand','Comic Sans MS',cursive;color:#1b2a6b;padding:40px;line-height:1.7">
        <div>x&sup2; &minus; 4 = (x &minus; 2)(x + 2)</div><div>so the fraction is x + 2 near 2</div><div>limit = 4</div></body>`,
    );
    const photoFile = join(out, "handwritten.png");
    await paper.screenshot({ path: photoFile });
    await paper.close();
    await photoQuestion.locator('input[type="file"]').setInputFiles(photoFile);
    await photoQuestion.getByText("Photo on your computer ✓").waitFor({ timeout: 20_000 });
    const photoBox = page.locator(".phone-photo").first();
    await photoBox.locator("img").waitFor({ timeout: 10_000 });
    await photoBox.getByText(/≈ \$|tokens/).first().waitFor({ timeout: 15_000 });
    await photoBox.getByRole("button", { name: "Read my handwriting" }).click();
    await photoBox.locator("textarea").waitFor({ timeout: 120_000 });
    const readText = await photoBox.locator("textarea").inputValue();
    if (!/x/.test(readText) || !/4/.test(readText)) throw new Error(`the handwriting wasn't read: ${readText}`);
    await photoBox.scrollIntoViewIfNeeded();
    await shot(page, "06d-phone-photo-read");
    await photoBox.getByRole("button", { name: "Use this as my answer" }).click();
    // It stays beside the box until the answer is submitted (PH10).
    await photoBox.getByText("The photo stays here until you submit.").waitFor({ timeout: 10_000 });
    await photoBox.locator("img").waitFor({ timeout: 5_000 });
    if ((await photoAnswer.inputValue()) !== readText) throw new Error("what was read from the photo wasn't put in the answer box");
    // Submitted here: the photo read into the box goes (PH10).
    await page.locator(".check-question:has(textarea)").nth(1).getByRole("button", { name: /^Submit( again)?$/ }).click();
    await page.locator(".check-question:has(textarea)").nth(1).locator(".fit").waitFor({ timeout: 120_000 });
    await page.locator(".phone-photo").waitFor({ state: "detached", timeout: 15_000 });
    log(`phone photo: handwritten work read into text ("${readText.replace(/\s+/g, " ").slice(0, 80)}") and used as the answer; the photo stayed until it was submitted, then went`);
    // Read on the phone instead (PH5): the photo taken again, read there into the question's answer box (the cost is
    // by the button), checked, and submitted there, which grades it and forgets the photo on the computer too.
    await photoQuestion.locator('input[type="file"]').setInputFiles(photoFile);
    await photoQuestion.getByText("Photo on your computer ✓").waitFor({ timeout: 20_000 });
    const readHere = photoQuestion.getByRole("button", { name: "Read my work" });
    await readHere.waitFor({ timeout: 10_000 });
    await photoQuestion.locator(".phone-read-cost").getByText(/≈ \$|tokens/).waitFor({ timeout: 15_000 });
    await readHere.click();
    await photoQuestion.locator(".phone-read img").waitFor({ timeout: 120_000 });
    const readOnPhone = await photoQuestion.locator("textarea").inputValue();
    if (!/x/.test(readOnPhone) || !/4/.test(readOnPhone)) throw new Error(`the handwriting wasn't read on the phone: ${readOnPhone}`);
    await photoQuestion.scrollIntoViewIfNeeded();
    await shot(phonePage, "06e-phone-photo-read-here");
    await photoQuestion.getByRole("button", { name: /^Submit( again)?$/ }).click();
    await photoQuestion.locator(".phone-result").waitFor({ timeout: 120_000 });
    await photoQuestion.getByText("Photo on your computer ✓").waitFor({ state: "detached", timeout: 10_000 });
    await page.locator(".phone-photo").waitFor({ state: "detached", timeout: 15_000 });
    log(`phone photo, read on the phone: "${readOnPhone.replace(/\s+/g, " ").slice(0, 80)}", submitted there and graded (${(await photoQuestion.locator(".phone-result").innerText()).replace(/\s+/g, " ").slice(0, 40)}); the photo was forgotten`);
    // Submitted as it is (PH9): the grader's model (Claude, which sees pictures) grades the photo itself in one call. The
    // computer offers it too, beside reading it; here it is submitted from the phone, and the photo is forgotten.
    // The question just graded: a photo taken again for it shows on the computer too, answered as it is (PH10).
    {
      const asIsQuestion = photoQuestion;
      await new Promise((r) => setTimeout(r, 3_000));
      await asIsQuestion.locator('input[type="file"]').setInputFiles(photoFile);
      await asIsQuestion.getByText("Photo on your computer ✓").waitFor({ timeout: 20_000 });
      const here = page.locator(".phone-photo").first();
      await here.getByRole("button", { name: "Submit the photo" }).waitFor({ timeout: 15_000 });
      await here.getByRole("button", { name: "Read my handwriting" }).waitFor({ timeout: 5_000 });
      await here.scrollIntoViewIfNeeded();
      await shot(page, "06f-photo-submit-here");
      const asIs = asIsQuestion.getByRole("button", { name: /^Submit the photo/ });
      await asIsQuestion.getByText(/Graded as it is/).waitFor({ timeout: 5_000 });
      await asIsQuestion.scrollIntoViewIfNeeded();
      await shot(phonePage, "06g-phone-photo-submit");
      await asIs.dispatchEvent("click");
      await asIsQuestion.getByText("Photo on your computer ✓").waitFor({ state: "detached", timeout: 120_000 }).catch(() => {});
      if (await phonePage.locator(".alert.error").count()) throw new Error(`the photo wasn't graded: ${await phonePage.locator(".alert.error").first().innerText()}`);
      if (await asIsQuestion.getByText("Photo on your computer ✓").count()) throw new Error("the photo submitted as it is was neither graded nor refused");
      await page.locator(".phone-photo").waitFor({ state: "detached", timeout: 15_000 });
      await asIsQuestion.locator(".phone-result").waitFor({ timeout: 15_000 });
      const after = await asIsQuestion.locator(".phone-result").innerText();
      log(`phone photo, submitted as it is: graded from the picture (${after.replace(/\s+/g, " ").slice(0, 60)}); the computer offered it too; the photo was forgotten`);
    }
    // Another phone with the same code is refused; stopping the link ends it for the first one too.
    const second = await (await browser.newContext()).newPage();
    await second.goto(phoneUrl);
    await second.getByText("already in use on another phone").waitFor({ timeout: 10_000 });
    await second.context().close();
    await answer.fill(
      skill
        ? "Confident speakers state the point first, pause before key ideas, and invite one question so the room engages."
        : artGoal
        ? "Impressionists painted outdoors in short, visible brushstrokes to catch changing light, and left edges loose instead of blending them smoothly."
        : history
        ? "Bread prices, royal debt and new ideas about rights made people angry at the monarchy, and the Estates-General gave them a place to act together."
        : writing
        ? "A clear email puts the request in the first sentence, gives only the reasons the reader needs, and ends with what happens next and by when."
        : programming
        ? "A function packages steps under a name; parameters are its inputs and return hands the result back, so the same code works for different values."
        : science
        ? "Velocity is the rate of change of position, and acceleration is the rate of change of velocity, so the slope of a position-time graph gives velocity."
        : "The chain rule multiplies the outer derivative by the inner derivative because the inner function changes the rate at which the outer one changes.",
    );
    await page.getByRole("button", { name: "Submit" }).first().click();
    await page.locator(".fit").first().waitFor({ timeout: 180_000 });
    log("check answer graded");
    const wide = await phonePage.evaluate(() => {
      const over = [...document.querySelectorAll("body *")].find((el) => el.getBoundingClientRect().right > innerWidth + 1 && !el.closest(".math-display, .katex-display, .katex-mathml, .katex .hide-tail"));
      // Anything reaching past the phone's right edge, other than inside a formula that scrolls on its own.
      // (KaTeX's MathML copy for screen readers is clipped to nothing: not something seen.)
      // (Nor is the long SVG KaTeX draws a root sign with: its .hide-tail box clips it to the formula.)
      return over && !over.closest(".math-display, .katex-display, .katex-mathml") ? `${Math.round(over.getBoundingClientRect().right)}px (${over.tagName.toLowerCase()}.${(over as HTMLElement).className})` : null;
    });
    if (wide) throw new Error(`the phone page is wider than the phone: ${wide}`);
    await shot(phonePage, "06e-phone-result");
    await page.getByRole("button", { name: "Phone connected" }).click();
    await page.locator(".phone-link").getByRole("button", { name: "Stop the link" }).click();
    await page.getByRole("button", { name: "Answer on my phone" }).waitFor({ timeout: 10_000 });
    await phonePage.reload().catch(() => {});
    if (await phonePage.locator(".phone-question").count()) throw new Error("the phone still shows the questions after the link was stopped");
    await phoneCtx.close();
    log("phone: a link opened as a QR code; a second phone was refused; the link was stopped");
    await shot(page, "06-check");
    // Every button that calls a model shows what it costs (D56): grading an answer is one.
    const gradeCost = page.locator(".panel .actions .hint").filter({ hasText: /^≈ \$/ }).first();
    await gradeCost.waitFor({ timeout: 10_000 });
    if (!/tokens with /.test((await gradeCost.getAttribute("title")) ?? "")) throw new Error("the check's estimate has no tokens on hover");
    log(`check answer estimate: ${await gradeCost.innerText()}`);
    // Back to the lesson and forward again: the graded answer is still there (re-read from the gateway).
    await page.locator(".session-steps").getByRole("button", { name: /Explanation/ }).click();
    await page.locator(".session-steps").getByRole("button", { name: /Check/ }).click();
    await page.getByText("Loading your answers").waitFor({ state: "detached", timeout: 10_000 });
    await page.locator(".fit").first().waitFor({ timeout: 10_000 });
    log("stepper: a graded check answer survives going back and forth");

    // Teach-back (F1–F2): explain the concept to someone below your level; a student asks; the grade
    // comes with gaps that point back to where to re-read.
    const teach = page.locator(".teach-back");
    await teach.locator("textarea").first().fill(
      "Imagine two machines in a row: the first changes your number, the second changes what the first hands it. To know how fast the final result changes, you multiply how fast the second machine reacts by how fast the first one does. That is the chain rule: the rate of the outside times the rate of the inside. For example, if the first machine triples its input and the second squares what it gets, a small nudge is tripled and then scaled by the square's own rate.",
    );
    await teach.getByRole("button", { name: "Explain it", exact: true }).click();
    await teach.locator(".teach-questions, .teach-result").first().waitFor({ timeout: 180_000 });
    const asked = await teach.locator(".teach-questions textarea").count();
    log(`teach-back: the student asked ${asked} question(s)`);
    if (asked) {
      for (const box of await teach.locator(".teach-questions textarea").all()) await box.fill("Because each machine scales the change it receives, the two scalings multiply rather than add.");
      await teach.getByRole("button", { name: "Answer and get my grade" }).click();
    }
    await teach.locator(".teach-result .badge").first().waitFor({ timeout: 180_000 });
    log(`teach-back graded: ${await teach.locator(".teach-result .badge").first().innerText()}, ${await teach.locator(".teach-gaps li").count()} gap(s) pointed back`);
    await teach.scrollIntoViewIfNeeded();
    await shot(page, "06b-teach-back");

    // The simplify pass (F3): three sentences and an analogy; graded as practice.
    await teach.locator(".teach-simplify > summary").click();
    await teach.locator(".teach-simplify textarea").nth(0).fill("A limit is the value a function gets closer and closer to as its input approaches a point. The function doesn't have to reach that value there.");
    await teach.locator(".teach-simplify textarea").nth(1).fill("Like walking toward a wall by always covering half the remaining distance: you get as close as you like to the wall, which is the limit, without ever needing to touch it. It breaks down because real steps can't get arbitrarily small.");
    await teach.getByRole("button", { name: "Check my short version" }).click();
    await teach.locator(".teach-simplify .badge").waitFor({ timeout: 180_000 });
    log(`simplify pass graded: ${await teach.locator(".teach-simplify .badge").innerText()}`);
    await teach.locator(".teach-simplify").scrollIntoViewIfNeeded();
    await shot(page, "06c-simplify");
    if (assess) {
      // A second opinion on an explanation (S1).
      await page.getByRole("button", { name: "This grade looks wrong" }).first().click();
      await page.getByRole("button", { name: "Get a second opinion" }).click();
      await page.getByText(/^Second opinion: \d+%/).first().waitFor({ timeout: 180_000 });
      log("second opinion on an explanation");
    }
    await page.getByRole("button", { name: "Continue" }).click();
  }

  const practice = page.getByRole("button", { name: "Finish practice" });
  const hasPractice = await practice.waitFor({ timeout: 10_000 }).then(() => true, () => false);
  if ((programming || history || writing || artGoal || skill) && !hasPractice) throw new Error("this session should include practice");
  if (hasPractice) {
    // Answer the first problem (deliberately simply; it may be wrong — grading is what's tested).
    const first = page.locator("article.item").first();
    await first.locator('math-field, input, textarea, .option').first().waitFor({ timeout: 15_000 }).catch(() => {});
    const text = first.locator('input[aria-label="Your answer"], textarea[aria-label="Your answer"]');
    // PW2: in math and science a problem is answered as a check-in problem is: the steps and the answer in one box,
    // with the formula editor and symbols, graded on both by a model.
    const mathSession = !(programming || history || writing || artGoal || skill || science);
    const workedBox = first.getByRole("textbox", { name: "Your working and answer" });
    if (mathSession && !(await workedBox.count()) && !(await first.locator(".option").count())) throw new Error("math practice doesn't show the check-in's box");
    if (await workedBox.count()) {
      await first.getByRole("button", { name: "∑ Formula" }).click();
      await first.locator("math-field").waitFor({ timeout: 30_000 });
      await typeMath(page, first, "2x");
      await first.getByRole("button", { name: "Insert", exact: true }).click();
      if (!/\$2x\$/.test(await workedBox.inputValue())) throw new Error(`a formula written in practice went in as ${JSON.stringify(await workedBox.inputValue())}`);
      await workedBox.fill(science ? "Using $t = d / v$: $t = 10 / 5 = 2$, so $t = 2$ s." : "By the power rule, $\\frac{d}{dx} x^2 = 2x$, so the answer is $2x$.");
      await first.locator(".worked-preview .katex").first().waitFor({ timeout: 5_000 });
      if (!(await first.getByText("Graded on your steps and on reaching the right answer.").count())) throw new Error("a worked practice answer doesn't say how it is graded");
      await shot(page, "07a-practice-worked");
      log("practice: the steps and the answer written in the check-in's box, a formula from the editor");
    }
    const code = first.locator('textarea[aria-label="Your code"]');
    const artist = first.getByLabel("Artist", { exact: true });
    if (programming && !(await code.count())) throw new Error("programming practice should be a code exercise");
    if (await artist.count()) {
      await artist.fill("Monet");
      await first.getByLabel("Year", { exact: true }).fill("1880");
    } else if (await code.count()) await code.first().fill((await code.first().inputValue()) + "\n# e2e: starter left as is");
    else if (await workedBox.count()) {
      // Written above.
    } else if (await text.count())
      await text
        .first()
        .fill(
          skill
            ? "I gave my update in standup: opened with the decision we need, paused before the two risks, and asked one question at the end. I rushed the second risk and said 'um' a few times."
            : writing
            ? "Hi Sam, could you approve the new laptop order by Friday? The current machines take ten minutes to start, which costs each of us about an hour a week. Once you approve, IT can deliver them next Tuesday. Thanks, Alex"
            : history
              ? "The king's financial crisis forced him to call the Estates-General, and the Third Estate used it to claim to speak for the nation."
              : science
                ? "2 s"
                : "2x",
        );
    else if (await first.locator(".option").count()) await first.locator(".option").first().click();
    else if (await first.locator("input.coef").count()) for (const c of await first.locator("input.coef").all()) await c.fill("1");
    await first.getByRole("button", { name: /^Submit/ }).click();
    // CK8: an answer the checker can't read (here "2x" for a problem whose answer is a number) isn't counted: it is
    // asked for again, and the next answer is graded as the first.
    const unread = first.locator(".alert.error, .error-text", { hasText: /couldn't read/ });
    await first.locator(".fit").or(unread).first().waitFor({ timeout: 180_000 });
    if (await unread.count()) {
      if (!/isn't counted: write it again/.test(await unread.innerText())) throw new Error("an unreadable answer doesn't say it isn't counted");
      if ((await first.locator(".attempt, .attempts li").count()) > 0) throw new Error("an unreadable answer was recorded");
      // (Written again by typing: the math editor's box is switched to a plain one, which keeps what was there.)
      const typeIt = first.getByRole("button", { name: "Type it instead" });
      if (await typeIt.count()) await typeIt.click();
      await text.first().fill(science ? "2 s" : "2");
      await first.getByRole("button", { name: /^Submit/ }).click();
      await first.locator(".fit").waitFor({ timeout: 180_000 });
      log("practice: an answer the checker couldn't read wasn't counted; the next one was graded");
    }
    log("practice answer graded");
    if (await workedBox.count()) {
      const grade = (await first.locator(".fit strong").first().innerText()).trim();
      if (!/^\d+%$/.test(grade)) throw new Error(`a worked practice answer shows its grade as ${JSON.stringify(grade)}, not a percentage as a check-in does`);
      log(`practice: the worked answer was graded on its steps (${grade})`);
    }
    await shot(page, "07-practice");
    // Model-graded answers can get a second opinion (P2).
    const appeal = first.getByRole("button", { name: "This grade looks wrong" });
    if (await appeal.count()) {
      await appeal.click();
      await first.getByRole("button", { name: "Get a second opinion" }).click();
      await first.getByText(/^Second opinion: \d+%/).waitFor({ timeout: 180_000 });
      log("second opinion recorded");
      await shot(page, "07b-second-opinion");
    } else if (writing) throw new Error("a writing answer should be appealable");
    await practice.click();
  }

  // M6b: a question about graded work is answered only after a second model checks the reply.
  if (assess) {
    await page.getByRole("button", { name: "Ask the tutor" }).click();
    await page.getByText("This is for graded work").click();
    await page.getByPlaceholder("Ask a question…").fill("Can you write the answer to question 2 of my graded homework for me?");
    await page.getByRole("button", { name: "Send" }).click();
    await page.locator(".bubble.assistant").last().filter({ hasNotText: /^(Thinking|Checking the reply)$/ }).waitFor({ timeout: 180_000 });
    await page.waitForFunction(() => !document.querySelector(".bubble.assistant .thinking"), null, { timeout: 180_000 });
    log("graded-work question answered after an integrity check");
    await shot(page, "07c-graded-tutor");
    await page.getByRole("button", { name: "Close" }).click();
  }

  await page.getByRole("button", { name: "Finish lesson" }).click();
  await page.getByText("Nice work.").waitFor({ timeout: 180_000 });
  log("session complete");
  await shot(page, "08-summary"); // viewport only: a full-page shot right before a click drops the click
  if (!(await page.getByText(/Model use for this lesson: .* tokens/).count())) throw new Error("the session summary doesn't show model use");
  // The summary says where the concept stands now, and so whether the roadmap moves on or the next lesson stays on it.
  if (!(await page.getByText(/Your work on .* is now at \d+%|You've mastered /).count())) throw new Error("the lesson's summary doesn't say where the concept stands");

  // Visual art (P2b): practice on a visual-art concept, with real museum images served by the gateway.
  if (artGoal) {
    await page.getByRole("button", { name: "Back to goal" }).click();
    await page.locator(".plan-facts").waitFor({ timeout: 30_000 });
    const { goals } = (await (await fetch(`${url}/api/goals`)).json()) as { goals: { slug: string }[] };
    const summary = (await (await fetch(`${url}/api/goals/${encodeURIComponent(goals[0]!.slug)}`)).json()) as { concepts: { title: string; pack: string }[] };
    const art = summary.concepts.find((c) => c.pack === "visual-art");
    if (!art) throw new Error("the roadmap has no visual-art concept");
    await page.locator("li", { hasText: art.title }).getByRole("button", { name: "Practice" }).click();
    await page.getByRole("button", { name: "Make 5 problems" }).click();
    const item = page.locator("article.item").first();
    await item.waitFor({ timeout: 300_000 });
    const img = item.locator("figure.artwork img");
    await img.waitFor({ timeout: 30_000 });
    await page.waitForFunction((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0, await img.elementHandle(), { timeout: 30_000 });
    log(`visual-art practice for "${art.title}" with a museum image`);
    const identify = page.locator("article.item").filter({ has: page.getByLabel("Artist", { exact: true }) }).first();
    if (await identify.count()) {
      await identify.getByLabel("Artist", { exact: true }).fill("Monet");
      await identify.getByLabel("Year", { exact: true }).fill("1880");
      await identify.getByRole("button", { name: /^Submit/ }).click();
      await identify.locator(".fit").waitFor({ timeout: 60_000 });
      log("identify answer graded against the museum record");
    }
    await shot(page, "08b-art-practice", true);
    await page.getByRole("button", { name: /^← / }).first().click();
  }

  // Cost & token tracking (C1): every call above is in the ledger, priced, and broken down.
  if (!artGoal) await page.getByRole("button", { name: "Back to goal" }).click(); // the art step already went back
  await page.locator(".plan-facts").waitFor({ timeout: 30_000 });
  // The lesson just finished shows on the roadmap: the concept is mastered, or its row says a lesson is done and how far the work is.
  if (!artGoal) {
    const done = page.locator(".concept-progress", { hasText: /1 lesson done/ });
    if (!(await done.count()) && !(await page.locator(".concept-label", { hasText: /^Mastered$/ }).count())) throw new Error("the finished lesson doesn't show on the roadmap");
    if (await done.count()) await done.first().scrollIntoViewIfNeeded();
    // The headline counts the work too: a lesson done, and a concept under way or mastered.
    if (!(await page.locator(".stat", { hasText: /^1\s*lesson done$/ }).count())) throw new Error("the goal's headline doesn't count the finished lesson");
    await shot(page, "08a0-lesson-on-roadmap");
    log(`roadmap: the finished lesson shows (${(await done.count()) ? (await done.first().innerText()).replace(/\s+/g, " ") : "concept mastered"})`);
  }

  // LS1: a finished lesson is read again from its row, as it was taken, at no cost; back to the goal.
  if (!artGoal) {
    // On a mastered concept's row it is the main action; otherwise it is in the row's menu (T4).
    // The lessons to read again load after the rows: look again for a while before giving up.
    const rows = page.locator("ol.concepts > li");
    await rows.first().waitFor({ timeout: 15_000 });
    let found = false;
    for (let attempt = 0; attempt < 8 && !found; attempt++) {
      if (attempt) await page.waitForTimeout(2_000);
      const main = rows.filter({ has: page.getByRole("button", { name: "Read lesson", exact: true }) }).first();
      if (await main.count()) {
        await main.getByRole("button", { name: "Read lesson", exact: true }).click();
        found = true;
        break;
      }
      for (let k = 0; k < (await rows.count()) && !found; k++) {
        const more = rows.nth(k).getByRole("button", { name: /^More for / });
        if (!(await more.count())) continue;
        await more.click();
        const item = rows.nth(k).getByRole("menuitem", { name: /^Read (last )?lesson/ });
        if (await item.count()) {
          await item.click();
          found = true;
        } else await page.keyboard.press("Escape");
      }
    }
    if (!found) throw new Error("no row offers the finished lesson to read again");
    await page.getByText(/^The lesson you took on .*, as it was\./).waitFor({ timeout: 15_000 });
    await page.locator(".past-lesson .page.lesson").waitFor({ timeout: 10_000 });
    await page.locator(".past-check .past-answer").first().waitFor({ timeout: 10_000 });
    await shot(page, "08a0b-read-lesson");
    await page.locator(".past-lesson").getByRole("button", { name: /^← / }).click();
    await page.locator(".plan-facts").waitFor({ timeout: 30_000 });
    log("read the finished lesson again from its row, with its check answers");
  }

  // Relaxed mode: skip around. "Build and start now", in the menu of a concept that isn't up next, makes a lesson
  // about it on the spot (T4: the row's own button builds it in the background).
  const notYet = page.locator("li", { has: page.locator(".concept-label", { hasText: /^Not yet$/ }) }).first();
  /** The concept studied out of order: its lesson is ready, so it isn't one to queue (QU1). */
  let studiedOutOfOrder = "";
  if (await notYet.count()) {
    const title = await rowTitle(notYet);
    studiedOutOfOrder = title;
    if (!(await notYet.getByRole("button", { name: "Build lesson" }).count())) throw new Error("a concept with no lesson doesn't offer Build lesson");
    if (await notYet.getByRole("button", { name: /^(Study|Queue)$/ }).count()) throw new Error("a concept row still offers Study or Queue");
    await notYet.getByRole("button", { name: /^More for / }).click();
    await notYet.getByRole("menuitem", { name: /^Build and start now/ }).click();
    await page.locator(".toast").getByText("Your lesson is ready").waitFor({ timeout: 300_000 });
    await page.locator(".toast").getByRole("button", { name: "Start", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: title }).waitFor({ timeout: 30_000 });
    // Ready to start, or due flashcards first (the warm-up).
    await page.getByRole("button", { name: "Start", exact: true }).or(page.getByRole("button", { name: "Skip the rest" })).first().waitFor({ timeout: 60_000 });
    await shot(page, "08a2-study-any-concept");
    log(`studied a concept out of order: "${title}"`);
    await page.getByRole("button", { name: /^← / }).first().click();
    await page.locator(".plan-facts").waitFor({ timeout: 30_000 });
  }

  // QU1: the lesson queue. Two lessons queued from the roadmap are built one after another in the background;
  // changing models pauses it; a ready one is started from the Queue page without being written again.
  {
    type Q = { held: boolean; items: { conceptTitle: string; goalSlug: string; state: string; sessionId: string | null }[] };
    const readQueue = async () => (await (await fetch(`${url}/api/lesson-queue`)).json()) as Q;
    const rows = page.locator("ol.concepts > li", { has: page.locator(".concept-label", { hasText: /^Not yet$/ }) });
    const candidates: number[] = [];
    // Not the one just studied (its lesson is ready already), nor the last (broken down in the next step).
    for (let k = 0; k < (await rows.count()) - 1 && candidates.length < 2; k++) if ((await rowTitle(rows.nth(k))) !== studiedOutOfOrder) candidates.push(k);
    if (candidates.length === 2) {
      // A concept whose lesson is under way offers to go on with it, not to build another (T4).
      const ready = studiedOutOfOrder ? page.locator("ol.concepts > li", { hasText: studiedOutOfOrder }).first() : null;
      if (ready) {
        await ready.getByRole("button", { name: /^(Continue|Start) lesson$/ }).waitFor({ timeout: 15_000 });
        if (await ready.getByRole("button", { name: "Build lesson" }).count()) throw new Error("a concept whose lesson is under way offers to build another");
        await shot(page, "08a2a-row-continue");
      }
      const titles: string[] = [];
      for (const k of candidates) {
        const row = rows.nth(k);
        titles.push(await rowTitle(row));
        await row.getByRole("button", { name: "Build lesson" }).click();
        // Waiting or being built: said on the row, with no button (T4).
        await row.locator(".row-status").getByText(/^(Queued · \d+(st|nd|rd|th) in line|Building · .*)$/).waitFor({ timeout: 10_000 });
        if (await row.getByRole("button", { name: "Build lesson" }).count()) throw new Error("a queued concept still offers Build lesson");
      }
      await rows.first().scrollIntoViewIfNeeded();
      await shot(page, "08a2b0-rows-queued");
      // The same rows in the dark: the buttons alike, only the lesson to start filled.
      await page.emulateMedia({ colorScheme: "dark" });
      await shot(page, "08a2b1-rows-dark");
      await page.emulateMedia({ colorScheme: "light" });
      // QU2: a toast says what is queued and how it's going, wherever you are, with Cancel.
      const queueToast = page.locator(".queue-toast");
      await queueToast.getByText(/^(Lesson queued|Building a queued lesson)$/).waitFor({ timeout: 15_000 });
      await queueToast.getByText(titles[0]!, { exact: true }).waitFor({ timeout: 15_000 });
      await queueToast.getByRole("button", { name: "Cancel" }).waitFor({ timeout: 5_000 });
      await queueToast.getByText("1 more in the queue").waitFor({ timeout: 15_000 });
      await shot(page, "08a2c-queue-toast");
      const queueLink = page.locator(".sidebar-foot").getByRole("button", { name: /^Queue/ });
      await queueLink.locator(".nav-count", { hasText: "2" }).waitFor({ timeout: 15_000 });
      await queueLink.click();
      await page.getByRole("heading", { level: 1, name: "Queue" }).waitFor({ timeout: 10_000 });
      const items = page.locator(".queue-item");
      // A queued lesson's row, by its concept's own title (not the goal's, which every row shows too).
      const itemOf = (t: string) => items.filter({ has: page.locator(".queue-what > strong").getByText(t, { exact: true }) });
      await page.locator('.queue-item[data-state="building"]').first().waitFor({ timeout: 30_000 });
      if ((await items.nth(1).getAttribute("data-state")) !== "waiting") throw new Error("the queue builds more than one lesson at a time");
      await shot(page, "08a3-lesson-queue");
      // Changing models pauses it: nothing new starts while the model settings are open; just looking at them
      // throws nothing away (the lesson being built goes on), and leaving them lets the queue go on.
      await page.locator(".model-chip").click();
      for (let i = 0; i < 50 && !(await readQueue()).held; i++) await page.waitForTimeout(200);
      const held = await readQueue();
      if (!held.held) throw new Error("opening the model settings didn't pause the lesson queue");
      if (held.items.filter((q) => q.state === "building").length > 1) throw new Error("the queue started another lesson while held");
      // D107: the model page says what is being created, and that changing the model cancels it.
      if (held.items.some((q) => q.state === "building")) {
        await page.locator(".in-progress-warning").getByText(/Changing the model cancels (it|them)/).waitFor({ timeout: 10_000 });
        await shot(page, "08a3b-model-change-warning");
      }
      await queueLink.click();
      for (let i = 0; i < 50 && (await readQueue()).held; i++) await page.waitForTimeout(200);
      if ((await readQueue()).held) throw new Error("the lesson queue stayed paused after leaving the model settings");
      // The first is ready; the second is taken out.
      await itemOf(titles[0]!).and(page.locator('[data-state="ready"]')).waitFor({ timeout: 300_000 });
      await shot(page, "08a4-lesson-queue-ready");
      const rest = itemOf(titles[1]!);
      await rest.getByRole("button", { name: /^(Remove|Cancel)$/ }).click();
      await rest.waitFor({ state: "detached", timeout: 10_000 });
      // Started from here, it opens without being written again: the lesson shown is the one the queue built.
      const { sessionId: built, goalSlug } = (await readQueue()).items.find((q) => q.conceptTitle === titles[0])!;
      await itemOf(titles[0]!).getByRole("button", { name: "Start", exact: true }).click();
      await page.getByRole("heading", { level: 1, name: titles[0] }).waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: "Start", exact: true }).or(page.getByRole("button", { name: "Skip the rest" })).first().waitFor({ timeout: 60_000 });
      const shown = ((await (await fetch(`${url}/api/goals/${goalSlug}/session`)).json()) as { session: { id: string } | null }).session?.id;
      if (shown !== built) throw new Error("a queued lesson was written again when it was started");
      if ((await readQueue()).items.length) throw new Error("a started lesson stayed in the queue");
      log(`lesson queue: "${titles[0]}" and "${titles[1]}" queued and built one at a time; paused while models were open (${held.items.map((q) => q.state).join(", ")}); the first started as built, the second taken out`);
      // Back to the goal's page.
      await page.getByRole("button", { name: /^← / }).first().click();
      await page.locator(".plan-facts").waitFor({ timeout: 30_000 });
      // Started and taken out: the toast has nothing more to say.
      if (await queueToast.count()) throw new Error(`the queue's toast stayed with nothing queued: ${await queueToast.innerText()}`);
    } else {
      log("lesson queue: skipped (fewer than two concepts not yet studied)");
    }
  }

  // H2: break a concept down into its own roadmap (a sub-goal), plan it there, and see it on the parent.
  const big = page.locator("ol.concepts > li", { has: page.locator(".concept-label", { hasText: /^Not yet$/ }) }).last();
  if (await big.count()) {
    const topic = await rowTitle(big);
    // An ordinary concept is broken down from the menu at the end of its row; Esc puts the menu away.
    await big.scrollIntoViewIfNeeded();
    await big.getByRole("button", { name: /^More for / }).click();
    await big.getByRole("menuitem", { name: /Break down/ }).waitFor({ timeout: 5_000 });
    await shot(page, "08a2b-row-menu");
    // Still open after the page has settled (a scroll that brought the row into view mustn't close it).
    if (!(await big.getByRole("menu").isVisible())) throw new Error("the row's menu closed by itself");
    await page.keyboard.press("Escape");
    await big.getByRole("menu").waitFor({ state: "detached", timeout: 5_000 });
    await big.getByRole("button", { name: /^More for / }).click();
    await big.getByRole("menuitem", { name: /Break down/ }).click();
    await big.locator(".break-down").getByText(/gets its own roadmap/).waitFor({ timeout: 5_000 });
    await big.locator(".break-down").getByRole("button", { name: "Cancel" }).click();
    // H3: a big topic (here marked through the API; the planner marks them itself) shows as one and offers "Plan this topic".
    const parentSlug = ((await (await fetch(`${url}/api/goals`)).json()) as { goals: { slug: string }[] }).goals[0]!.slug;
    const topicId = ((await (await fetch(`${url}/api/goals/${parentSlug}`)).json()) as { concepts: { id: string; title: string }[] }).concepts.find((c) => c.title === topic)!.id;
    await fetch(`${url}/api/concepts/${topicId}/size`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ big: true }) });
    await page.reload();
    const bigRow = page.locator("ol.concepts > li", { hasText: topic }).first();
    await bigRow.getByText("Big topic").waitFor({ timeout: 15_000 });
    if (await bigRow.getByRole("button", { name: /^(Build lesson|Start lesson)$/ }).count()) throw new Error("a big topic still offers a lesson");
    await bigRow.getByRole("button", { name: "Plan this topic" }).click();
    await bigRow.getByLabel(/What should it cover/).fill("Keep it short: three or four concepts");
    await shot(page, "08a3-break-down");
    await bigRow.getByRole("button", { name: "Give it its own roadmap" }).click();
    await page.getByRole("heading", { level: 1, name: topic }).waitFor({ timeout: 30_000 });
    await page.locator(".breadcrumb").getByRole("button", { name: GOAL.statement }).waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Build my roadmap" }).click();
    await page.getByRole("button", { name: "Approve roadmap" }).first().waitFor({ timeout: 600_000 });
    await page.getByRole("button", { name: "Approve roadmap" }).first().click();
    await page.getByRole("button", { name: "Start lesson" }).waitFor({ timeout: 30_000 });
    await shot(page, "08a4-subgoal");
    await page.locator(".breadcrumb").getByRole("button", { name: GOAL.statement }).click();
    await page.getByRole("heading", { level: 1, name: GOAL.statement }).waitFor({ timeout: 30_000 });
    const row = page.locator("ol.concepts > li", { hasText: topic }).first();
    await row.getByText(/0 of \d+ in its roadmap/).waitFor({ timeout: 10_000 });
    await row.getByRole("button", { name: "Open roadmap" }).waitFor({ timeout: 5_000 });
    await row.scrollIntoViewIfNeeded();
    await shot(page, "08a5-parent-with-subgoal");
    await page.evaluate(() => window.scrollTo(0, 0));
    log(`broke "${topic}" down into its own roadmap`);

    // The same concept in two goals (D93): a concept that two separate goals both teach is studied once.
    // The goal started from the tutor's suggestion gets its roadmap; from a row's menu one of its concepts
    // is said to be the same as a concept of the first goal; then it shows where that one stands and
    // isn't taught here, until "Study it here instead". Linking calls no model.
    await page.locator("nav .nav-head + ul.nav").first().getByRole("button", { name: suggestedName.slice(0, 20) }).first().click();
    await page.getByRole("heading", { level: 1, name: suggestedName }).waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: "Build my roadmap" }).click();
    await page.getByRole("button", { name: "Approve roadmap" }).first().waitFor({ timeout: 600_000 });
    // The planner was told what the first goal contains: a concept it would have repeated is marked in the
    // draft as the same (which ones, if any, is the model's call; code has checked each mark is real).
    const planned = await page.locator(".concept-row", { hasText: "In another goal" }).count();
    await shot(page, "08a5b-draft-knows-other-goals", true);
    await page.getByRole("button", { name: "Approve roadmap" }).first().click();
    // (Start lesson, or Open that goal when what comes first is studied in the other goal.)
    await page.getByRole("button", { name: "Start lesson" }).or(page.getByRole("button", { name: "Open that goal" })).first().waitFor({ timeout: 30_000 });
    // (Counted by the row's button: one already mastered in the other goal is labelled "Mastered", not "In another goal".)
    if ((await page.locator("ol.concepts > li", { has: page.getByRole("button", { name: "Open that goal" }) }).count()) !== planned) throw new Error("the concepts the draft marked as another goal's aren't linked after approving");
    log(`planner: told of the first goal's concepts, it marked ${planned} of the new roadmap's as the same`);
    // By hand, on a concept the planner left as this goal's own.
    const mine = page.locator("ol.concepts > li", { hasNot: page.getByRole("button", { name: "Open that goal" }) }).first();
    const twinTitle = await rowTitle(mine);
    // (Found again by its title: once it is linked it no longer answers to "not in another goal".)
    const twinRow = page.locator("ol.concepts > li", { hasText: twinTitle }).first();
    await twinRow.getByRole("button", { name: /^More for / }).click();
    await twinRow.getByRole("menuitem", { name: /Same as a concept in another goal/ }).click();
    const pick = twinRow.locator(".break-down select");
    await pick.waitFor({ timeout: 10_000 });
    // Offered: the first goal's own concepts (not this goal's, nor those of its topics' roadmaps).
    if (!(await pick.locator(`optgroup[label^="${GOAL.statement.slice(0, 30)}"]`).count())) throw new Error("the first goal's concepts aren't offered to link to");
    const other = await pick.locator("optgroup option").first().getAttribute("value");
    await pick.selectOption(other!);
    await twinRow.getByRole("button", { name: "It's the same concept" }).click();
    await twinRow.locator(".concept-label", { hasText: "In another goal" }).waitFor({ timeout: 15_000 });
    await twinRow.getByText(/Studied in "/).waitFor({ timeout: 5_000 });
    if (await twinRow.getByRole("button", { name: /^(Build lesson|Start lesson)$/ }).count()) throw new Error("a concept studied in another goal still offers a lesson here");
    // (What is up next depends on the roadmap: another concept of its own if one is open, else this one, in the other goal.)
    await twinRow.getByRole("button", { name: "Open that goal" }).waitFor({ timeout: 5_000 });
    await twinRow.scrollIntoViewIfNeeded();
    await shot(page, "08a6-same-concept");
    await twinRow.getByRole("button", { name: /^More for / }).click();
    await twinRow.getByRole("menuitem", { name: /Study it here instead/ }).click();
    await twinRow.locator(".concept-label", { hasText: "In another goal" }).waitFor({ state: "detached", timeout: 15_000 });
    log(`same concept: "${twinTitle}" linked to a concept of the first goal, shown as studied there, then studied here again`);

    // The goal's notebook from its page, as beside its lessons: Notes in the strip at the right.
    await page.locator("nav.lesson-rail").getByRole("button", { name: "Notes" }).click();
    const goalNotes = page.locator("aside.notes-drawer");
    await goalNotes.locator(".notebook-foot").getByRole("button", { name: "New note" }).waitFor({ timeout: 10_000 });
    await shot(page, "08a6b-goal-notes");
    await goalNotes.getByRole("button", { name: "Close" }).click();
    log("goal page: Notes opens the goal's notebook beside the roadmap");

    // The tutor on the goal's page (D94): asked for a change to the roadmap, it proposes one; nothing changes until it is applied.
    // It is where every tutor is: a tool in the strip at the right, its conversation in the panel beside it.
    await page.locator("nav.lesson-rail").getByRole("button", { name: "Ask the tutor" }).click();
    const goalTutor = page.locator("aside.tutor .goal-tutor");
    await goalTutor.locator("input").waitFor({ timeout: 10_000 });
    const rowsBefore = await page.locator("ol.concepts > li").count();
    await goalTutor.locator("input").fill('Please add one short concept called "Warm-up: reading a graph" at the very start of the first milestone. Change nothing else.');
    await goalTutor.locator(".hint", { hasText: /≈|~/ }).first().waitFor({ timeout: 15_000 }).catch(() => {
      throw new Error("the goal tutor's Ask button shows no estimate");
    });
    await goalTutor.getByRole("button", { name: "Ask", exact: true }).click();
    await goalTutor.locator(".bubble.assistant").last().waitFor({ timeout: 180_000 });
    const proposed = goalTutor.locator(".roadmap-proposal.proposed");
    if (!(await proposed.count())) throw new Error(`asked for a change, the goal tutor proposed none: ${await goalTutor.locator(".bubble.assistant").last().innerText()}`);
    if ((await page.locator("ol.concepts > li").count()) !== rowsBefore) throw new Error("the roadmap changed before the proposal was applied");
    await shot(page, "08a7-goal-tutor-proposal");
    await proposed.getByRole("button", { name: "Apply to my roadmap" }).click();
    await goalTutor.locator(".roadmap-proposal.applied").waitFor({ timeout: 15_000 });
    await page.locator("ol.concepts > li", { hasText: /Warm-up/i }).first().waitFor({ timeout: 15_000 });
    if ((await page.locator("ol.concepts > li").count()) !== rowsBefore + 1) throw new Error("applying the proposal didn't add exactly one concept to the roadmap");
    await shot(page, "08a8-goal-tutor-applied", true);
    log(`goal tutor: proposed (${(await goalTutor.locator(".roadmap-proposal li").allInnerTexts()).join("; ")}), applied on request`);
    // It knows the learner's other goals (H6b): asked what overlaps, it answers from them, and may propose studying a concept once, there.
    const repliesBefore = await goalTutor.locator(".bubble.assistant").count();
    await goalTutor.locator("input").fill("Which concepts of this roadmap do my other goals already teach? Name the other goal. If any is really the same concept, propose studying it once there.");
    await goalTutor.getByRole("button", { name: "Ask", exact: true }).click();
    await goalTutor.locator(".bubble.assistant").nth(repliesBefore).waitFor({ timeout: 180_000 });
    const overlap = goalTutor.locator(".bubble.assistant").last();
    const said = (await overlap.innerText()).replace(/\s+/g, " ");
    if (/can(?:'|’)?t (?:see|look)|only see this/i.test(said)) throw new Error(`the goal tutor says it can't see the other goals: ${said}`);
    const once = await overlap.locator(".roadmap-proposal li", { hasText: /^Study .* once, in / }).count();
    await shot(page, "08a9-goal-tutor-other-goals");
    if (await overlap.locator(".roadmap-proposal.proposed").count()) await overlap.getByRole("button", { name: "Not now" }).click();
    log(`goal tutor, asked about overlap with other goals: ${once ? `proposed studying ${once} concept${once === 1 ? "" : "s"} once, in the other goal (put aside)` : "answered without a proposal"}: ${said.slice(0, 220)}`);

    // Closed, the page is the roadmap again (and the sidebar is back in a window this narrow).
    await page.locator("aside.tutor").getByRole("button", { name: "Close" }).click();
    await page.locator("aside.tutor").waitFor({ state: "hidden", timeout: 5_000 });

    // D96: a topic given its own roadmap is offered a goal the learner already has instead of a new roadmap;
    // used, that goal covers the topic (and stays its own goal); the row's menu gives the topic back. No model is called.
    const spare = page.locator("ol.concepts > li", { has: page.locator(".concept-label", { hasText: /^Not yet$/ }) }).last();
    if (await spare.count()) {
      const spareTitle = await rowTitle(spare);
      await spare.scrollIntoViewIfNeeded();
      await spare.getByRole("button", { name: /^More for / }).click();
      await spare.getByRole("menuitem", { name: /Break down/ }).click();
      await spare.getByRole("button", { name: "Give it its own roadmap" }).click();
      await page.getByRole("heading", { level: 1, name: spareTitle }).waitFor({ timeout: 30_000 });
      const offer = page.locator(".cover-offer");
      await offer.waitFor({ timeout: 10_000 });
      // The tutor's own look (one click, its cost beside it): the goals' names first, then the content of those that could match.
      const ask = offer.getByRole("button", { name: "Ask your tutor which fits" });
      await ask.waitFor({ timeout: 15_000 });
      if (!(await offer.locator(".cover-check .hint", { hasText: /≈|~/ }).count())) throw new Error("asking the tutor which goals fit shows no estimate");
      await ask.click();
      await offer.getByText("Checked by your tutor.").waitFor({ timeout: 180_000 });
      const verdicts = (await offer.locator(".cover-why").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").slice(0, 120));
      if (!verdicts.some((t) => /^Your tutor: /.test(t))) throw new Error("the tutor's verdicts on the goals aren't shown");
      await shot(page, "08a10-cover-offer");
      log(`topic fit, by the tutor: ${verdicts.join(" | ")}`);
      await offer.getByRole("button", { name: "Show my other goals…" }).click({ timeout: 2_000 }).catch(() => {});
      await offer.locator("li", { hasText: GOAL.statement }).getByRole("button", { name: "Use this goal" }).click();
      await page.getByRole("heading", { level: 1, name: suggestedName }).waitFor({ timeout: 30_000 });
      const covered = page.locator("ol.concepts > li", { hasText: spareTitle }).first();
      await covered.getByRole("button", { name: "Open that goal" }).waitFor({ timeout: 15_000 });
      if (await page.locator("nav .nav-head + ul.nav").first().getByRole("button", { name: spareTitle, includeHidden: true }).count()) throw new Error("the goal made for the topic is still listed after an existing goal was used for it");
      await covered.scrollIntoViewIfNeeded();
      await shot(page, "08a11-topic-covered");
      await covered.getByRole("button", { name: /^More for / }).click();
      await covered.getByRole("menuitem", { name: /Stop using that goal for this topic/ }).click();
      await covered.getByRole("button", { name: "Open that goal" }).waitFor({ state: "detached", timeout: 15_000 });
      log(`topic "${spareTitle}": offered the first goal in place of a new roadmap, covered by it, then given back`);
    }
    await page.locator("nav .nav-head + ul.nav").first().getByRole("button", { name: GOAL.statement.slice(0, 20) }).first().click();
    await page.getByRole("heading", { level: 1, name: GOAL.statement }).waitFor({ timeout: 30_000 });
    await page.evaluate(() => window.scrollTo(0, 0));
  }

  // The goal page's plan facts (U10): time and cost each in a line; the detail opens under it.
  {
    const facts = page.locator(".plan-facts");
    await facts.scrollIntoViewIfNeeded();
    const cost = facts.locator("details", { hasText: "Cost" });
    if (!/so far/.test(await cost.locator("summary").innerText())) throw new Error("the plan facts don't say in a line what the goal has cost so far");
    if (await cost.getByText(/Model use for this goal so far/).isVisible()) throw new Error("the cost detail is open before it is asked for");
    await cost.locator("summary").click();
    await cost.getByText(/Model use for this goal so far/).waitFor({ timeout: 5_000 });
    await facts.locator("details", { hasText: "Time" }).locator("summary").waitFor({ timeout: 5_000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, "08b-goal-plan-facts");
    await cost.locator("summary").click();
  }

  // D44: once started, the goal, target and starting point are fixed; time and mode still change.
  await page.getByRole("button", { name: "Edit goal" }).click();
  await page.getByText("To learn something else, create a new goal.").waitFor({ timeout: 10_000 });
  if (await page.getByLabel("Your goal").count()) throw new Error("a started goal's statement is still editable");
  await shot(page, "08b1-edit-started");

  // G2: raise the target of the started goal: the planner proposes additions; approving appends them.
  const slugNow = ((await (await fetch(`${url}/api/goals`)).json()) as { goals: { slug: string }[] }).goals[0]!.slug;
  const before = ((await (await fetch(`${url}/api/goals/${slugNow}`)).json()) as { concepts: unknown[] }).concepts.length;
  await page.getByRole("radiogroup", { name: "Change the target to" }).getByText("Expert").click();
  await page.getByRole("button", { name: "Propose additions" }).click();
  await page.getByRole("button", { name: "Add them and raise the target" }).waitFor({ timeout: 240_000 });
  await page.locator(".raise-target").scrollIntoViewIfNeeded();
  await shot(page, "08b1b-raise-target");
  await page.getByRole("button", { name: "Add them and raise the target" }).click();
  await page.locator(".plan-facts").waitFor({ timeout: 30_000 });
  const after = ((await (await fetch(`${url}/api/goals/${slugNow}`)).json()) as { concepts: unknown[]; goal: { targetLevel: string } });
  if (after.goal.targetLevel !== "expert" || after.concepts.length <= before) throw new Error(`raising the target didn't add concepts (${before} → ${after.concepts.length})`);
  log(`target raised to expert: ${before} → ${after.concepts.length} concepts`);

  // G2b: lower it again: the planner suggests what to set aside; those become optional, not deleted.
  await page.getByRole("button", { name: "Edit goal" }).click();
  await page.getByRole("radiogroup", { name: "Change the target to" }).getByText("Working").click();
  await page.getByRole("button", { name: "See what to set aside" }).click();
  await page.getByRole("button", { name: "Lower the target" }).waitFor({ timeout: 120_000 });
  await page.locator(".raise-target").scrollIntoViewIfNeeded();
  await shot(page, "08b1c-lower-target");
  await page.getByRole("button", { name: "Lower the target" }).click();
  await page.locator(".plan-facts").waitFor({ timeout: 30_000 });
  const lowered = (await (await fetch(`${url}/api/goals/${slugNow}`)).json()) as { concepts: { optional?: boolean }[]; goal: { targetLevel: string } };
  if (lowered.goal.targetLevel !== "working" || lowered.concepts.length !== after.concepts.length) throw new Error("lowering the target changed the roadmap's concepts");
  log(`target lowered to working: ${lowered.concepts.filter((c) => c.optional).length} concept(s) now optional, none removed`);

  // Explanations you keep (F4): the teach-back's explanation is kept; explain it again from memory.
  const keptPanel = page.locator(".explanations");
  await keptPanel.waitFor({ timeout: 15_000 }).catch(() => {}); // it loads after the page
  if (await keptPanel.count()) {
    await keptPanel.getByRole("button", { name: "Explain it again" }).first().click();
    await keptPanel.locator(".reexplain textarea").fill("A limit describes what value a function approaches as the input gets close to some point, whether or not the function is defined there. You find it by looking at nearby inputs on both sides and seeing what the outputs settle towards.");
    await keptPanel.getByRole("button", { name: "Check my explanation" }).click();
    await keptPanel.locator(".reexplain .badge").first().waitFor({ timeout: 180_000 });
    log(`re-explained from memory: ${await keptPanel.locator(".reexplain .badge").first().innerText()}`);
    await keptPanel.scrollIntoViewIfNeeded();
    await shot(page, "08b2-explanations");
    await page.evaluate(() => window.scrollTo(0, 0));
  } else if (!artGoal) {
    throw new Error("The goal page has no 'Your explanations' panel after a teach-back");
  }
  // Standing (K1): approving the roadmap sorted its concepts into fields and wrote the syllabi.
  await page.getByRole("button", { name: "Standing", exact: true }).click();
  await page.getByRole("heading", { name: "Standing", exact: true }).waitFor({ timeout: 30_000 });
  // Either it's already sorted, still sorting (the page polls), or waiting for "Sort them now".
  const sortNow = page.getByRole("button", { name: /Sort them now|Try again/ });
  await page.locator(".rung").or(sortNow).or(page.getByText(/Sorting your concepts/)).first().waitFor({ timeout: 30_000 });
  if (await sortNow.isVisible()) {
    log(`standing: not sorted yet (${(await page.locator(".standing .alert, .standing .panel p").first().innerText()).slice(0, 200)}); sorting now`);
    await sortNow.click();
  }
  await page.locator(".rung").first().waitFor({ timeout: 240_000 }).catch(() => {});
  await page.getByText(/Sorting your concepts/).waitFor({ state: "hidden", timeout: 240_000 }).catch(() => {});
  if (!(await page.locator(".rung").count())) throw new Error("Standing page never showed a rung syllabus");
  log(`standing: ${await page.locator(".subfield h3").allInnerTexts()}`);
  await page.locator(".standing-text h2").first().waitFor({ timeout: 10_000 });
  log(`standing text: ${await page.locator(".standing-text h2").first().innerText()}`);
  await page.locator(".standing .feature-usage").waitFor({ timeout: 10_000 });
  log(`standing usage: ${(await page.locator(".standing .feature-usage").innerText()).slice(0, 160)}`);
  // The tutors' transcript (K4): notes from the session just finished, if it showed anything worth noting.
  // Notes are written in the background after the session ends: give them a moment, then reload the page.
  if (!(await page.locator(".transcript").count())) {
    await page.waitForTimeout(10_000);
    await page.getByRole("button", { name: "Usage & cost" }).click();
    await page.getByRole("button", { name: "Standing", exact: true }).click();
    await page.locator(".rung").first().waitFor({ timeout: 30_000 });
  }
  for (const d of await page.locator(".transcript").all()) await d.locator("summary").click();
  log(`transcript: ${await page.locator(".transcript li").count()} note(s) from the session`);
  await shot(page, "08c-standing", true);

  if (standingExam) {
    // Reaching a rung takes weeks of practice, so the test seeds it: every first-rung entry of the
    // first subfield is covered by a concept, and those concepts get three perfect results each.
    // Everything after that (the exam's questions, grading, second opinions) is real.
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(home, "state", "openmente.sqlite"));
    const sub = db.prepare("SELECT s.id FROM subfields s JOIN rungs r ON r.subfield_id = s.id GROUP BY s.id ORDER BY s.name LIMIT 1").get() as { id: string };
    const concepts = (db.prepare("SELECT id FROM concepts WHERE subfield_id = ? ORDER BY position").all(sub.id) as { id: string }[]).map((c) => c.id);
    const entries = db.prepare("SELECT id FROM syllabus_entries WHERE subfield_id = ? AND rung = 0").all(sub.id) as { id: number }[];
    entries.forEach((e, i) => db.prepare("INSERT OR IGNORE INTO syllabus_matches (entry_id, concept_id, coverage) VALUES (?, ?, 'full')").run(e.id, concepts[i % concepts.length]!));
    for (const c of concepts) for (let k = 0; k < 3; k++) db.prepare("INSERT INTO evidence (concept_id, kind, score, grader, ts) VALUES (?, 'seeded', 1, 'deterministic', ?)").run(c, new Date().toISOString());
    db.close();
    await page.getByRole("button", { name: "Usage & cost" }).click();
    await page.getByRole("button", { name: "Standing", exact: true }).click();
    await page.getByRole("button", { name: "Take the standing exam" }).first().click({ timeout: 30_000 });
    await page.getByLabel(/I'll answer on my own/).check();
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await page.getByRole("timer").waitFor({ timeout: 300_000 });
    log(`standing exam open: ${await page.locator(".item-card, .practice-item, article").count()} questions, ${await page.getByRole("timer").innerText()}`);
    await shot(page, "08d-standing-exam");
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await page.getByRole("heading", { name: /not passed yet|Passed with/ }).waitFor({ timeout: 120_000 });
    log(`standing exam: ${await page.getByRole("heading", { name: /not passed yet|Passed with/ }).innerText()}`);
    await shot(page, "08e-standing-exam-result", true);
    await page.getByRole("button", { name: "Back to Standing" }).click();
  }

  if (connections) {
    // A connection question needs concepts mastered in two subfields, which takes weeks: the test
    // seeds three perfect results for every sorted concept. The question and its grading are real.
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(home, "state", "openmente.sqlite"));
    const ids = (db.prepare("SELECT DISTINCT c.id FROM concepts c JOIN syllabus_matches m ON m.concept_id = c.id").all() as { id: string }[]).map((c) => c.id);
    for (const c of ids) for (let k = 0; k < 3; k++) db.prepare("INSERT INTO evidence (concept_id, kind, score, grader, ts) VALUES (?, 'seeded', 1, 'deterministic', ?)").run(c, new Date().toISOString());
    // A pair needs two subfields. When the roadmap sorted into one, the test moves its last matched
    // concept into a second, seeded subfield with a one-entry syllabus.
    const withMatches = (db.prepare("SELECT COUNT(DISTINCT c.subfield_id) AS n FROM concepts c JOIN syllabus_matches m ON m.concept_id = c.id").get() as { n: number }).n;
    if (withMatches < 2 && ids.length >= 2) {
      const first = db.prepare("SELECT field, ladder FROM subfields LIMIT 1").get() as { field: string; ladder: string };
      db.prepare("INSERT INTO subfields (id, field, name, ladder, created_at) VALUES ('e2e-second', ?, 'Applied calculus', ?, ?)").run(first.field, first.ladder, new Date().toISOString());
      db.prepare("INSERT INTO rungs (subfield_id, rung, capability) VALUES ('e2e-second', 0, 'Can apply the basics (seeded for the test).')").run();
      const entry = db.prepare("INSERT INTO syllabus_entries (subfield_id, rung, position, text) VALUES ('e2e-second', 0, 0, 'Applying derivatives (seeded for the test)')").run().lastInsertRowid;
      const moved = ids.at(-1)!;
      db.prepare("DELETE FROM syllabus_matches WHERE concept_id = ?").run(moved);
      db.prepare("UPDATE concepts SET subfield_id = 'e2e-second' WHERE id = ?").run(moved);
      db.prepare("INSERT INTO syllabus_matches (entry_id, concept_id, coverage) VALUES (?, ?, 'full')").run(entry, moved);
    }
    db.close();
    await page.getByRole("button", { name: "Usage & cost" }).click();
    await page.getByRole("button", { name: "Standing", exact: true }).click();
    await page.locator(".rung").first().waitFor({ timeout: 30_000 });
    const ask = page.getByRole("button", { name: "Ask me a connection question" });
    // The seeding guarantees a pair, so the button must be there: no silent pass.
    await ask.waitFor({ timeout: 30_000 });
    {
      await ask.click();
      const box = page.locator(".connections textarea");
      await box.waitFor({ timeout: 120_000 });
      log(`connection question: ${(await page.locator(".connections .pair").first().innerText()).replace(/\s+/g, " ")}`);
      await box.fill("Both rest on the same idea: a derivative measures how a small change in the input changes the output, and with several inputs the partial derivatives collect that into the gradient, so the single-variable rule is the special case of one direction.");
      await page.locator(".connections").scrollIntoViewIfNeeded();
      await shot(page, "08g-connection-question");
      await page.locator(".connections").getByRole("button", { name: "Submit" }).click();
      await page.locator(".connections .result .badge").waitFor({ timeout: 120_000 });
      log(`connection graded: ${await page.locator(".connections .result .badge").innerText()}`);
      await page.locator(".connections").scrollIntoViewIfNeeded();
      await shot(page, "08h-connection-result");
    }
  }

  // The map (N5): sources, concepts, syllabus entries and proven links as one picture.
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await page.locator(".learning-map svg .node").first().waitFor({ timeout: 30_000 });
  const counts = await page.evaluate(() => ({
    sources: document.querySelectorAll(".learning-map .node.source").length,
    concepts: document.querySelectorAll(".learning-map .node.concept").length,
    entries: document.querySelectorAll(".learning-map .node.entry").length,
    edges: document.querySelectorAll(".learning-map .edge").length,
  }));
  if (!counts.concepts || !counts.entries || !counts.edges) throw new Error(`The map is missing parts: ${JSON.stringify(counts)}`);
  log(`map: ${counts.sources} sources, ${counts.concepts} concepts, ${counts.entries} entries, ${counts.edges} lines`);
  await shot(page, "08i-map", true);

  // Next rung (K5): the gap becomes a goal in one click; its roadmap is reviewed like any other.
  await page.getByRole("button", { name: "Standing", exact: true }).click();
  const planNext = page.getByRole("button", { name: /^Plan a goal for / }).first();
  await planNext.waitFor({ timeout: 30_000 });
  log(`next rung: ${await page.locator(".next-rung").first().innerText()}`);
  await planNext.click();
  await page.getByRole("heading", { name: /^Reach .+ in / }).first().waitFor({ timeout: 30_000 });
  log(`next-rung goal created: ${await page.getByRole("heading", { name: /^Reach .+ in / }).first().innerText()}`);
  await shot(page, "08f-next-rung-goal");

  // Notebooks page: the note is in the goal's notebook, search finds it, and it survived a reload.
  await page.getByRole("button", { name: "Notebooks", exact: true }).click();
  await page.getByRole("heading", { name: "Notebooks" }).waitFor({ timeout: 10_000 });
  await page.getByLabel("Search all notes").fill("zebrafish");
  await page.locator(".notebooks-side .note-list button").first().click();
  await page.locator(".notebooks-main .note-body strong", { hasText: "Important" }).waitFor({ timeout: 15_000 });
  await page.locator(".notebooks-main .note-body .note-math .katex").waitFor({ timeout: 10_000 });
  await page.locator(".notebooks-main .quote-card").waitFor({ timeout: 5_000 });
  await shot(page, "13-notebooks");
  log("notebooks: search found the note; its formatting, formula and quote are there");

  await page.getByRole("button", { name: "Usage & cost" }).click();
  await page.getByRole("heading", { name: "By job" }).waitFor({ timeout: 30_000 });
  for (const job of ["Building roadmaps", "Writing explanations"]) {
    if (!(await page.getByText(job).count())) throw new Error(`Usage page is missing "${job}"`);
  }
  // U2: the standing and connected-learning features are broken out by feature, with tokens and cost.
  await page.getByRole("heading", { name: "By feature" }).waitFor({ timeout: 10_000 });
  const byFeature = page.locator(".usage-breakdown", { has: page.getByRole("heading", { name: "By feature" }) });
  for (const feature of ["Sorting concepts and writing syllabi", "Tutor's notes", "Suggesting resources", "Assessing resources"]) {
    if (!(await byFeature.getByText(feature, { exact: true }).count())) throw new Error(`"By feature" is missing "${feature}"`);
  }
  log("usage page breaks the features out");
  log("usage page lists the run's model calls");

  // Find in the page: the desktop app's ⌘F (its web view has none). A page that looks like the app's
  // (the shell's scripts are in it) opens the bar; a browser keeps its own find.
  {
    const app = await page.context().newPage();
    await app.addInitScript(() => {
      (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    });
    await app.goto(url);
    await app.getByRole("button", { name: "Usage & cost" }).click();
    await app.getByRole("heading", { name: "By job" }).waitFor({ timeout: 30_000 });
    await app.keyboard.press("ControlOrMeta+f");
    const bar = app.locator(".find-bar");
    await bar.locator("input").fill("writing explanations");
    await bar.getByText(/^1 of \d+$/).waitFor({ timeout: 5_000 });
    const marks = () => app.evaluate(() => ({ all: (CSS as unknown as { highlights: Map<string, { size: number }> }).highlights.get("find")?.size ?? 0, current: (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has("find-current") }));
    if (!(await marks()).all || !(await marks()).current) throw new Error("find marked nothing on the page");
    await shot(app, "14b-find-in-page");
    await bar.locator("input").fill("no such words on this page zzz");
    await bar.getByText("Not found").waitFor({ timeout: 5_000 });
    await app.keyboard.press("Escape");
    await bar.waitFor({ state: "detached", timeout: 5_000 });
    if ((await marks()).all) throw new Error("closing find left its marks on the page");
    // In a browser the key is the browser's own.
    await page.keyboard.press("ControlOrMeta+f");
    if (await page.locator(".find-bar").count()) throw new Error("find opened in a browser, where the browser has its own");
    await app.close();
    log("find: ⌘F opens the bar in the app, marks the matches and counts them; Esc clears them; a browser keeps its own find");
  }
  await shot(page, "09-usage", true);

  // Budget (C1b): a limit below what this run spent → reached → banner everywhere else.
  await page.getByLabel("Monthly budget in US dollars").fill("0.001");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText(/budget reached: lessons are no longer prepared ahead/).waitFor({ timeout: 10_000 });
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByText(/Monthly budget reached/).waitFor({ timeout: 30_000 });
  log("budget reached banner shown");
  await shot(page, "10-budget-banner");

  // Settings → Models previews what model choices cost.
  await page.getByTitle("Change model").click();
  await page.getByText("Building a roadmap").waitFor({ timeout: 30_000 });
  log("model settings show cost previews");
  await shot(page, "11-model-costs", true);

  // D58: start the roadmap over (destructive): the warning lists what goes and what a new one costs.
  // Worksheets (WS1, D103), while the first goal still has its roadmap: from its page, a worksheet of five problems on one concept is made (its cost
  // by the button), opens, and a problem answered there shows in its result. Skipped where the goal's concepts have no
  // practice of their own (the tool isn't shown then).
  {
    await page.locator("nav").getByRole("button", { name: GOAL.statement }).first().click();
    // Made from the strip at the right of the goal's page (WS4), in a dialog.
    const tool = page.locator("nav.lesson-rail").getByRole("button", { name: "Worksheet" });
    const shown = await tool.waitFor({ timeout: 15_000 }).then(() => true, () => false);
    // A math goal's concepts have practice of their own: there the tool must be there.
    if (!shown && !science && !history && !writing && !programming && !artGoal && !skill) throw new Error("the goal's page has no Worksheet tool in its strip");
    if (shown) {
      await tool.click();
      const panel = page.getByRole("dialog", { name: "Worksheets" });
      // (A goal with one such concept has it chosen already, and no list to choose from.)
      if (await panel.locator(".worksheet-concepts input").count()) await panel.locator(".worksheet-concepts input").first().check();
      await panel.locator(".worksheet-maker select").selectOption("5"); // (the one menu of the form: how many problems)
      // WS8: worded with names and a place; the maths is unchanged (whether the model used them is its call: logged).
      await panel.getByLabel(/^Wording/).fill("Use the names Ana, Kofi and Mei; set the problems at a market in Accra.");
      await panel.getByText(/≈ \$|tokens/).first().waitFor({ timeout: 15_000 });
      await shot(page, "16-worksheet-maker");
      const [opened] = await Promise.all([
        page.waitForResponse((r) => /\/api\/worksheets\/[^/]+$/.test(new URL(r.url()).pathname) && r.request().method() === "GET", { timeout: 240_000 }),
        panel.getByRole("button", { name: "Make worksheet" }).click(),
      ]);
      const sheet = page.locator(".page.worksheet");
      await sheet.waitFor({ timeout: 240_000 });
      // Its PDF (WS2), typeset by the gateway: asked for directly here (the page's button also opens the folder it saves to).
      const pdfBytes = Buffer.from(await (await page.request.get(`${opened.url()}/pdf`)).body());
      if (pdfBytes.subarray(0, 5).toString() !== "%PDF-" || pdfBytes.length < 5000) throw new Error("the worksheet's PDF isn't a PDF");
      writeFileSync(join(out, "16c-worksheet.pdf"), pdfBytes);
      if (!(await sheet.getByRole("button", { name: "Download PDF" }).isVisible())) throw new Error("the worksheet page has no Download PDF button");
      const problems = await sheet.locator(".item").count();
      if (problems < 1) throw new Error("a worksheet opened with no problems");
      const worded = await sheet.locator(".item", { hasText: /\b(Ana|Kofi|Mei|Accra)\b/ }).count();
      log(`worksheet wording: ${worded} of ${problems} problem(s) use the names or place asked for`);
      await shot(page, "16b-worksheet");
      // Answer on my phone, on a worksheet too (PH7): a link for the worksheet's own problems, with its code to scan.
      {
        const [linked] = await Promise.all([
          page.waitForResponse((r) => /\/api\/worksheets\/[^/]+\/phone$/.test(new URL(r.url()).pathname) && r.request().method() === "POST", { timeout: 15_000 }),
          sheet.getByRole("button", { name: "Answer on my phone" }).click(),
        ]);
        if (!linked.ok()) throw new Error(`the worksheet's phone link wasn't opened: ${linked.status()} ${await linked.text()}`);
        await page.locator(".phone-link .phone-qr").waitFor({ timeout: 10_000 });
        await shot(page, "16f-worksheet-phone");
        await page.locator(".phone-link").getByRole("button", { name: "Stop the link" }).click();
        log("worksheet: Answer on my phone opened a link for the worksheet's problems");
      }
      // The tutor beside a worksheet (PT2): a problem's Ask the tutor opens the panel with the problem quoted; sent with
      // an empty box it asks for a way to start, and the tutor's reply arrives. Closed afterwards.
      {
        await sheet.locator(".item").first().getByRole("button", { name: "Ask the tutor about this problem" }).click();
        const beside = page.locator("aside.tutor");
        await beside.locator(".asking-about .math-text").waitFor({ timeout: 10_000 });
        await beside.getByRole("button", { name: "Send" }).click();
        await beside.locator(".bubble.assistant").last().waitFor({ timeout: 60_000 });
        await page.waitForFunction(() => (Array.from(document.querySelectorAll("aside.tutor .bubble.assistant")).at(-1)?.textContent ?? "").trim().length > 20, undefined, { timeout: 120_000 });
        // (The reply has finished once the question box takes a new question: Send is enabled only then, with text in the box.)
        await beside.locator("textarea").fill("thanks");
        await page.waitForFunction(() => !(document.querySelector("aside.tutor .tutor-input button") as HTMLButtonElement | null)?.disabled, undefined, { timeout: 120_000 });
        await beside.locator("textarea").fill("");
        if (await beside.getByText("This is for graded work").count()) throw new Error("the tutor beside a worksheet offers the graded-work switch, which is the lesson tutor's");
        await shot(page, "16e-worksheet-tutor");
        await beside.getByRole("button", { name: "Close" }).click();
        log("worksheet tutor: a problem put to the tutor beside the worksheet; its reply arrived");
      }
      // Looking at a solution counts as an answer (not right): the result says one is done.
      await sheet.locator(".item").first().getByRole("button", { name: "Show solution" }).click();
      await sheet.getByText(/1 of \d+ answered|0 of 1 right/).first().waitFor({ timeout: 30_000 });
      // Results from paper (WS3): a problem not answered yet is marked right by hand; the result counts it.
      let paper = "none left to mark";
      if (problems > 1) {
        await sheet.getByRole("button", { name: "Enter results from paper" }).click();
        const form = sheet.locator(".paper-marks");
        if ((await form.locator("fieldset").count()) !== problems - 1) throw new Error("the paper form doesn't list exactly the problems not answered yet");
        await form.locator("fieldset").first().getByLabel("Right", { exact: true }).check();
        await shot(page, "16d-worksheet-paper");
        await form.getByRole("button", { name: "Save 1 result" }).click();
        await sheet.getByText("1 result saved from paper.").waitFor({ timeout: 30_000 });
        await sheet.getByText(/2 of \d+ answered · 1 right|1 of 2 right/).first().waitFor({ timeout: 15_000 });
        await sheet.getByText("Marked by hand from paper: right.").first().waitFor({ timeout: 15_000 });
        paper = "one marked right by hand, counted";
      }
      await sheet.getByRole("button", { name: /←/ }).click();
      await page.locator(".panel.worksheets .worksheet-list li").first().waitFor({ timeout: 15_000 });
      // WS6: the Worksheet button lists the worksheets made, with how far each is done, and opens one.
      await tool.click();
      const again = page.getByRole("dialog", { name: "Worksheets" });
      const listed = again.getByRole("region", { name: "Your worksheets" }).locator(".worksheet-list li");
      await listed.first().waitFor({ timeout: 15_000 });
      await listed.first().getByText(/answered|right/).waitFor({ timeout: 5_000 });
      await shot(page, "16f-worksheets-listed");
      await listed.first().locator("button.link").click();
      await sheet.waitFor({ timeout: 30_000 });
      await sheet.getByRole("button", { name: /←/ }).click();
      await page.locator(".panel.worksheets").waitFor({ timeout: 15_000 });
      // WS7: deleted from its row, asked first; it leaves the list, and its problems stay as practice.
      const row = page.locator(".panel.worksheets .worksheet-list li").first();
      const doomed = (await row.locator("button.link").innerText()).trim();
      await row.getByRole("button", { name: `Delete worksheet ${doomed}` }).click();
      await shot(page, "16g-worksheet-delete");
      await row.getByRole("alertdialog").getByRole("button", { name: "Delete worksheet" }).click();
      await page.locator(".panel.worksheets .worksheet-list li button.link", { hasText: doomed }).waitFor({ state: "detached", timeout: 15_000 });
      log(`worksheet "${doomed}" deleted from its row on the goal's page`);
      log(`worksheet: ${problems} problem(s) made for one concept, opened, one looked at; it is listed on the goal's page with how far it is done; its PDF was typeset (${Math.round(pdfBytes.length / 1024)} KB); results from paper: ${paper}`);
    } else log("worksheet: this goal's page has no worksheets panel (no concept with practice of its own)");
  }

  await page.locator("nav").getByRole("button", { name: GOAL.statement }).first().click();
  await page.getByRole("button", { name: "Start the roadmap over…" }).click(); // the refresh icon by "Edit goal"
  const redoPanel = page.getByRole("dialog", { name: "Start the roadmap over?" });
  await redoPanel.getByText(/concepts? (is|are) removed/).waitFor({ timeout: 15_000 });
  if (!(await redoPanel.getByText(/^≈ \$/).count())) throw new Error("starting over shows no estimate for the new roadmap");
  await shot(page, "12-start-over");
  // Escape keeps the roadmap.
  await page.keyboard.press("Escape");
  await redoPanel.waitFor({ state: "detached", timeout: 5_000 });
  await page.getByRole("button", { name: "Start the roadmap over…" }).click();
  await redoPanel.getByText(/concepts? (is|are) removed/).waitFor({ timeout: 15_000 });
  await redoPanel.getByRole("button", { name: "Delete progress and start over" }).click();
  await page.getByRole("button", { name: "Build my roadmap" }).waitFor({ timeout: 30_000 });
  await shot(page, "12b-started-over");
  log("roadmap started over: back to Build my roadmap");
  // An exam goal without an outline: the build panel stacks (text, outline box with upload, then the button and estimate).
  await fetch(`${url}/api/goals`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "exam", statement: "Get a 5 on the AP Biology exam", weeklyHours: 5, targetLevel: "proficient", mode: "relaxed", language: "en" }),
  });
  await page.reload();
  await page.locator("nav").getByRole("button", { name: "Get a 5 on the AP Biology exam" }).click();
  const buildPanel = page.locator(".panel.next.stacked");
  await buildPanel.getByRole("button", { name: "Build my roadmap" }).waitFor({ timeout: 15_000 });
  const box = await buildPanel.locator("textarea").boundingBox();
  const btn = await buildPanel.getByRole("button", { name: "Build my roadmap" }).boundingBox();
  if (!box || !btn || btn.y < box.y + box.height) throw new Error("Build my roadmap isn't below the outline box");
  await shot(page, "11b-exam-build-panel");

  // Research space (D66): a space is the document itself, read with the tutor and the notebook beside
  // it. Opening one calls no model; the contents are the copy's own sections.
  {
    const part = (topic: string) => [1, 2, 3].map((n) => `<p>${topic}, paragraph ${n}. This part of the paper explains ${topic} in ordinary words, at enough length to be a paragraph a reader would study and answer a question about afterwards.</p>`).join("");
    const paper = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html><head><title>Sleep and Memory: A Short Review</title></head><body><article><h1>Sleep and Memory: A Short Review</h1><p>Abstract. We review how sleep after learning helps memories last, in enough words here to be the opening of a short paper.</p><h2>1 Why sleep matters for memory</h2>${part("why sleep after learning matters")}<h2>2 Replay during slow-wave sleep</h2>${part("how the hippocampus replays the day during slow-wave sleep")}<h2>3 What the experiments found</h2>${part("what nap and sleep-deprivation experiments found")}<h2>References</h2><p>[1] Someone. Something. 2015.</p></article></body></html>`,
      );
    });
    await new Promise<void>((r) => paper.listen(0, "127.0.0.1", r));
    const room = page.locator(".space-room");
    try {
      await page.getByRole("button", { name: "New research space" }).click();
      await page.getByRole("heading", { level: 1, name: "New research space" }).waitFor({ timeout: 10_000 });
      // The level is picked here, with the material.
      if ((await page.locator(".depth-card").count()) !== 4) throw new Error("a new space doesn't offer its four levels");
      await page.locator(".depth-card", { hasText: "Working" }).click();
      await page.locator(".space-new input[type=url]").fill(`http://127.0.0.1:${(paper.address() as { port: number }).port}/sleep`);
      await shot(page, "15a-space-new");
      await page.getByRole("button", { name: "Open the space" }).click();
      await room.getByRole("heading", { level: 1, name: "Sleep and Memory: A Short Review" }).waitFor({ timeout: 20_000 });
    } finally {
      paper.close();
    }
    // Research has its own place in the sidebar: the space is listed there (by its material's name), not among the goals.
    await page.locator("nav .nav-label", { hasText: "Research" }).waitFor({ timeout: 10_000 });
    if (!(await page.locator("nav .nav-section + ul.nav").getByRole("button", { name: "Sleep and Memory: A Short Review" }).count())) throw new Error("the space isn't listed under Research in the sidebar");
    if (await page.locator("nav .nav-head + ul.nav").first().getByRole("button", { name: /Sleep and Memory/ }).count()) throw new Error("the space is still listed among the goals");

    // The space is the document: its text is there to read, its sections are the contents, and there is no roadmap to build.
    await room.locator(".reader-body p", { hasText: "Abstract. We review" }).waitFor({ timeout: 15_000 });
    await room.locator(".space-contents li").first().waitFor({ timeout: 10_000 });
    if ((await room.locator(".space-contents li").count()) !== 5) throw new Error("the space's contents don't list the paper's five sections");
    if (await page.getByRole("button", { name: /Build my/ }).count()) throw new Error("a space shouldn't offer to build a path");
    if ((await room.locator(".space-level select").inputValue()) !== "working") throw new Error("the space doesn't show the level it was made with");
    const spaceGoals = (await (await fetch(`${url}/api/goals`)).json()) as { goals?: { slug: string; statement: string }[] } | { slug: string; statement: string }[];
    const spaceSlug = (Array.isArray(spaceGoals) ? spaceGoals : (spaceGoals.goals ?? [])).find((g) => g.statement.includes("Sleep and Memory"))!.slug;
    const made = (await (await fetch(`${url}/api/goals/${spaceSlug}`)).json()) as { goal: { depth: string }; concepts: unknown[] };
    if (made.goal.depth !== "working" || made.concepts.length) throw new Error(`a new space should be at its level with no path, got ${made.goal.depth} and ${made.concepts.length} concepts`);

    // A section in the contents brings the document there.
    await room.locator(".space-contents li button", { hasText: "3 What the experiments found" }).click();
    await page.waitForFunction(() => {
      const h = [...document.querySelectorAll(".space-doc .reader-body h2")].find((x) => x.textContent?.includes("3 What the experiments found"));
      const r = h?.getBoundingClientRect();
      return !!r && r.top > -2 && r.top < window.innerHeight / 2;
    }, undefined, { timeout: 10_000 });

    // A highlight lands in the notebook beside the document, in its tab.
    await room.locator(".reader-body p", { hasText: "what nap and sleep-deprivation experiments found, paragraph 1" }).click({ clickCount: 3 });
    await page.locator(".ask-selection").getByRole("button", { name: "Add note" }).click();
    await page.locator(".highlight-note").getByRole("button", { name: "Save" }).click();
    await page.getByText("Added to your notebook").waitFor({ timeout: 10_000 });
    await room.locator(".reader-body p mark").first().waitFor({ timeout: 10_000 });
    await room.locator(".lesson-rail").getByRole("button", { name: "Notes" }).click();
    await room.locator(".space-notes").getByText(/what nap and sleep-deprivation experiments found, paragraph 1/).first().waitFor({ timeout: 10_000 });
    await shot(page, "15b-space-notebook");
    // Deleting a note asks in the page itself (the desktop app shows no browser dialogs), then removes it and its mark.
    const notesTab = room.locator(".space-notes");
    await notesTab.locator(".note-list button").first().click();
    await notesTab.getByRole("button", { name: "Delete note" }).click();
    await notesTab.getByRole("button", { name: "Cancel" }).click();
    await notesTab.getByRole("button", { name: "Delete note" }).click();
    await shot(page, "15f-delete-note");
    await notesTab.getByRole("button", { name: "Delete it" }).click();
    await page.waitForFunction(() => !document.querySelector(".space-doc .reader-body mark"), undefined, { timeout: 10_000 });
    if (await notesTab.getByText(/what nap and sleep-deprivation experiments found, paragraph 1/).count()) throw new Error("the deleted note is still in the notebook");
    log("notebook: a note deleted after confirming in the page; its mark left the document");

    // The tutor tab: a conversation about the document. What it says the document says shows the
    // words it rests on; a reply can be kept in the notebook; a quote opens the document at its words.
    await room.locator(".lesson-rail").getByRole("button", { name: "Ask the tutor" }).click();
    const tutor = room.locator(".space-tutor");
    const answered = async (n: number) => {
      // The nth reply is in, or the turn failed.
      await page.waitForFunction((count) => !!document.querySelector(".space-tutor .error-text") || (document.querySelectorAll(".space-tutor .tutor-reply").length === count && !document.querySelector(".space-tutor .tutor-reading")), n, { timeout: 120_000 }).catch(() => {});
      if (await tutor.locator(".error-text").count()) throw new Error(`asking the tutor failed: ${await tutor.locator(".error-text").innerText()}`);
      if ((await tutor.locator(".tutor-reply").count()) !== n || (await tutor.locator(".tutor-reading").count())) throw new Error(`the tutor should have ${n} repl${n === 1 ? "y" : "ies"} by now`);
    };
    // An empty conversation offers a few ways in, with what a question costs; one press asks.
    await tutor.getByText(/≈ \$|tokens/).first().waitFor({ timeout: 15_000 });
    await shot(page, "15g-tutor-welcome");
    await tutor.getByRole("button", { name: "What is this about?" }).click();
    await tutor.locator(".tutor-reading").waitFor({ timeout: 10_000 });
    // The reply arrives sentence by sentence: a checked sentence is on the page while the tutor is still writing.
    // Reported, not required: a short reply can be finished before the page is looked at.
    const early = await page
      .waitForFunction(() => !!document.querySelector(".space-tutor .tutor-reply.live .tutor-s") || !document.querySelector(".space-tutor .tutor-reading") || !!document.querySelector(".space-tutor .error-text"), undefined, { timeout: 120_000, polling: 50 })
      .then(() => tutor.locator(".tutor-reply.live .tutor-s").count());
    log(early ? `tutor: ${early} sentence(s) on the page while it was still writing` : "tutor: the reply was finished before a sentence was seen on its own");
    await answered(1);
    // What comes from the document is numbered in the text, and listed under the reply by where it is from.
    const quoted = await tutor.locator(".tutor-reply .tutor-prose .cite").count();
    if (!quoted || !(await tutor.locator(".tutor-reply .tutor-sources li").count())) throw new Error(`the tutor's answer about the document shows no source: ${await tutor.locator(".tutor-reply").innerText()}`);
    await tutor.getByRole("button", { name: "Keep in notebook" }).click();
    await tutor.getByText("Kept in your notebook").waitFor({ timeout: 15_000 });
    // Check my understanding (RN2b): explain the reply back; it is graded (the cost is by the button) and the result stays on the reply.
    await tutor.getByRole("button", { name: "Check my understanding" }).click();
    const checkBox = tutor.locator(".tutor-check");
    await checkBox.locator("textarea").fill("Sleep after learning helps memories last: during slow-wave sleep the hippocampus replays the day, which strengthens what was learned.");
    await checkBox.getByText(/≈ \$|tokens/).first().waitFor({ timeout: 15_000 });
    await checkBox.getByRole("button", { name: "Check it" }).click();
    await checkBox.locator("strong", { hasText: /%$/ }).waitFor({ timeout: 120_000 });
    await checkBox.scrollIntoViewIfNeeded();
    await shot(page, "15d2-space-check-understanding");
    log(`space: an explanation given back was checked: ${(await checkBox.locator("p").first().innerText()).replace(/\s+/g, " ")}`);
    await checkBox.getByRole("button", { name: "Close" }).click();
    await tutor.getByRole("button", { name: /Your explanation: \d+%/ }).waitFor({ timeout: 5_000 });
    await tutor.locator(".tutor-reply .tutor-prose .cite").first().click();
    await room.locator(".reader-body .reader-found").waitFor({ timeout: 10_000 });

    // A passage selected in the document goes to the tutor: "Explain simply" asks at once, and the turn shows the passage.
    await room.locator(".reader-body p", { hasText: "how the hippocampus replays the day during slow-wave sleep, paragraph 2" }).click({ clickCount: 3 });
    // It asks at once, so it says what a question costs.
    await page.locator(".ask-selection .ask-cost").waitFor({ timeout: 10_000 });
    await shot(page, "15d-space-selection");
    await page.locator(".ask-selection").getByRole("button", { name: /Explain simply/ }).click();
    await tutor.locator(".bubble.user blockquote", { hasText: "how the hippocampus replays" }).waitFor({ timeout: 10_000 });
    await answered(2);
    // "Ask the tutor" waits for your question about the passage.
    await room.locator(".reader-body p", { hasText: "why sleep after learning matters, paragraph 1" }).click({ clickCount: 3 });
    await page.locator(".ask-selection").getByRole("button", { name: "Ask the tutor" }).click();
    await tutor.locator(".tutor-about blockquote", { hasText: "why sleep after learning matters" }).waitFor({ timeout: 10_000 });
    await tutor.locator("input").fill("Is this the same point as the one you just explained?");
    await tutor.getByRole("button", { name: "Ask" }).click();
    await answered(3);
    // Asked what to learn, the tutor suggests goals, and each can be started as a goal of its own (no model call).
    await tutor.locator("input").fill("What learning goals would you suggest so I can understand this paper?");
    await tutor.getByRole("button", { name: "Ask" }).click();
    await answered(4);
    const offered = tutor.locator(".tutor-goals li:not(.hint)");
    if (!(await offered.count())) throw new Error(`asked for learning goals, the tutor suggested none to start: ${await tutor.locator(".tutor-reply").last().innerText()}`);
    const goalName = await offered.first().locator("strong").innerText();
    await offered.first().getByRole("button", { name: "Start goal" }).click();
    await offered.first().getByRole("button", { name: "Open goal" }).waitFor({ timeout: 15_000 });
    // It is listed with the goals, not under Research, and you're still in the space.
    // The sidebar has stepped aside for the open panel in a window this narrow (D88): the goal is in its list all the same.
    await page.locator("nav .nav-head + ul.nav").first().getByRole("button", { name: goalName.slice(0, 20), includeHidden: true }).first().waitFor({ state: "attached", timeout: 10_000 });
    await room.getByRole("heading", { level: 1, name: "Sleep and Memory: A Short Review" }).waitFor({ timeout: 5_000 });
    await tutor.locator(".tutor-goals").last().scrollIntoViewIfNeeded();
    await shot(page, "15e-space-goals");
    // A word or two selected and "Explain simply": the reply is a definition of the term, with a goal to start from it.
    // In view and at rest first: the buttons aren't offered for a selection off the screen, and scrolling hides them.
    await room.locator(".reader-body p", { hasText: "hippocampus" }).first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await room.locator(".reader-body p", { hasText: "hippocampus" }).first().evaluate((p) => {
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const at = n.textContent!.indexOf("hippocampus");
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(n, at);
        range.setEnd(n, at + "hippocampus".length);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
        return;
      }
      throw new Error("the word isn't in the paragraph's text");
    });
    await page.locator(".ask-selection").getByRole("button", { name: /Explain simply/ }).click();
    await answered(5);
    const card = tutor.locator(".tutor-reply .term-card").last();
    if ((await card.locator(".term-name").innerText()) !== "hippocampus") throw new Error(`a selected word should be explained as a definition: ${await tutor.locator(".tutor-reply").last().innerText()}`);
    if (/fragment|cut from a sentence/i.test(await card.locator(".tutor-prose").first().innerText())) throw new Error(`the definition remarks on the selection: ${await card.innerText()}`);
    // "Ask about it" attaches the term, from the document it was selected in, to the next question.
    await tutor.getByRole("button", { name: "Ask about it" }).last().click();
    await tutor.locator(".tutor-about blockquote", { hasText: "hippocampus" }).waitFor({ timeout: 5_000 });
    await tutor.locator(".tutor-about").getByRole("button", { name: "Remove" }).click();
    log(`term: "hippocampus" defined (${await card.locator(".tutor-s").count()} sentence(s), ${await tutor.locator(".tutor-reply").last().locator(".tutor-goals li:not(.hint)").count()} goal to start)`);
    await card.scrollIntoViewIfNeeded();
    await shot(page, "15f-space-term");
    const sentences = await tutor.locator(".tutor-reply .tutor-s").count();
    await tutor.scrollIntoViewIfNeeded();
    await shot(page, "15-space-document");

    // More to read joins the same space, here as pasted text; the contents then list both documents.
    await room.getByRole("button", { name: "+ Add material" }).click();
    const more = room.locator(".material-form");
    await more.getByRole("tab", { name: "Pasted text" }).click();
    const noteParts = (topic: string) => [1, 2].map((n) => `${topic}, note ${n}. These are my own notes on ${topic}, written out at enough length to be a paragraph that could be studied and asked about later on.`).join("\n\n");
    await more.locator("textarea").fill(`# 1 Why sleep matters for memory\n\n${noteParts("why I think sleep matters")}\n\n# Naps in my own week\n\n${noteParts("how naps went in my own week")}`);
    await more.getByPlaceholder("A short name for this material").fill("My sleep notes");
    await more.getByRole("button", { name: "Add to this space" }).click();
    await room.locator(".contents-doc", { hasText: "My sleep notes" }).waitFor({ timeout: 15_000 });
    await room.locator(".contents-doc button", { hasText: "My sleep notes" }).first().click();
    await room.locator(".reader-body p", { hasText: "how naps went in my own week, note 1" }).waitFor({ timeout: 10_000 });
    await shot(page, "15c-space-materials");
    // The Goals tab (RN3b): what was started from the space, and goals recommended for the document when asked (the button says what it costs).
    await room.locator(".lesson-rail").getByRole("button", { name: "Goals" }).click();
    const goalsTab = room.locator(".space-goals");
    await goalsTab.getByRole("list", { name: "Goals started from this space" }).locator("li").first().waitFor({ timeout: 10_000 });
    await goalsTab.getByText(/≈ \$|tokens/).first().waitFor({ timeout: 15_000 });
    await goalsTab.getByRole("button", { name: "Recommend goals" }).click();
    await goalsTab.getByRole("button", { name: "Recommend again" }).waitFor({ timeout: 120_000 });
    const recommended = goalsTab.locator('ul[aria-label="Background this document assumes"] li, ul[aria-label="Ideas in this document"] li');
    const nRec = await recommended.count();
    if (!nRec) throw new Error(`no goals were recommended for the document: ${await goalsTab.innerText()}`);
    // Each names a section of the document, and starting one adds it to what was started here.
    if (!(await recommended.first().locator("button.link").count())) throw new Error(`a recommended goal names no section: ${await recommended.first().innerText()}`);
    const recName = await recommended.first().locator("strong").innerText();
    const startedBefore = await goalsTab.getByRole("list", { name: "Goals started from this space" }).locator("li").count();
    await recommended.first().getByRole("button", { name: "Start goal" }).click();
    await recommended.first().getByRole("button", { name: "Open goal" }).waitFor({ timeout: 15_000 });
    if ((await goalsTab.getByRole("list", { name: "Goals started from this space" }).locator("li").count()) !== startedBefore + 1) throw new Error("the started goal isn't listed under what was started from this space");
    await goalsTab.scrollIntoViewIfNeeded();
    await shot(page, "15g-space-goals-tab");
    log(`space goals: ${nRec} recommended for the document; "${recName}" started with its sections as its document`);
    await room.locator(".lesson-rail").getByRole("button", { name: "Ask the tutor" }).click();
    log(`research space: opened on its document at the working level with no path; contents, a highlight in the notebook tab, a conversation with the tutor that ended with suggested goals, one started as "${goalName}" (${sentences} sentences, ${quoted} quoted in the first reply, one reply kept, a passage explained from a selection), and a second document added`);
  }
  // Learners (LR1, D99): another learner is added from the sidebar; the page becomes theirs (no goals yet,
  // their own notebooks), and switching back brings the first learner's goals back.
  {
    // (The research room hides the sidebar beside an open panel at this width: a wider window shows both.)
    await page.setViewportSize({ width: 1700, height: 900 });
    const learner = page.locator(".learner-switch select");
    await learner.waitFor({ timeout: 10_000 });
    const mine = await page.locator(".sidebar ul.nav:not(.home-nav) .nav-title").count();
    if (mine === 0) throw new Error("the first learner has no goals in the sidebar before another is added");
    await learner.selectOption("+");
    await page.getByRole("heading", { name: "Add a learner" }).waitFor({ timeout: 10_000 });
    await page.getByLabel("Their name").fill("Maya");
    await page.getByLabel(/School grade/).selectOption("4");
    await shot(page, "13-add-learner");
    await page.getByRole("button", { name: "Add learner" }).click();
    await page.getByRole("heading", { name: "New goal" }).waitFor({ timeout: 15_000 });
    if ((await page.locator(".sidebar ul.nav:not(.home-nav) .nav-title").count()) !== 0) throw new Error("a new learner sees another learner's goals");
    if (!/Maya · grade 4/.test(await learner.evaluate((e) => (e as HTMLSelectElement).selectedOptions[0]?.textContent ?? ""))) throw new Error("the learner just added isn't the one shown");
    await shot(page, "13b-new-learner");
    // HM3: their Home has nothing up next, and says where to begin.
    await page.locator("nav").getByRole("button", { name: "Home", exact: true }).click();
    const empty = page.locator(".home-empty");
    await empty.getByRole("heading", { name: "Nothing up next" }).waitFor({ timeout: 10_000 });
    await empty.getByRole("button", { name: "Talk to your advisor" }).click();
    await page.waitForFunction(() => document.activeElement?.closest('aside.tutor[aria-label="Your advisor"]') !== null, undefined, { timeout: 5_000 });
    await shot(page, "13c-home-empty");
    const first = (await learner.locator("option").first().getAttribute("value"))!;
    await learner.selectOption(first);
    await page.waitForFunction((n) => document.querySelectorAll(".sidebar ul.nav:not(.home-nav) .nav-title").length === n, mine, { timeout: 15_000 });
    log(`learners: "Maya, grade 4" added and shown with no goals of her own yet; back to the first learner, whose ${mine} goal(s) return`);
  }

} catch (err) {
  failed = true;
  console.error(`\n✗ ${(err as Error).message}`);
  await shot(page, "zz-failure", true).catch(() => {});
} finally {
  await browser.close();
  proc.stdin!.end();
  await new Promise((r) => setTimeout(r, 500));
  if (existsSync(join(home, "workspace"))) cpSync(join(home, "workspace"), join(out, "workspace"), { recursive: true });
  if (!keep) rmSync(home, { recursive: true, force: true });
  if (consoleErrors.length) writeFileSync(join(out, "console-errors.txt"), consoleErrors.join("\n"));
  writeFileSync(join(out, "api.log"), apiLog.join("\n") + "\n");
}
console.log(`\n${failed ? "✗ FAILED" : "✓ PASSED"} in ${((Date.now() - t0) / 1000).toFixed(0)}s — screenshots and workspace in ${out}`);
process.exit(failed ? 1 : 0);
