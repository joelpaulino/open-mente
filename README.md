# OpenMente

**Your personal university.**

OpenMente is built around you: part university, part research library, part extension of your own mind.

**Courses.** Name a subject, or hand it a textbook. It builds the full course around you, at any level from kindergarten to graduate study: a syllabus in the right order, a lesson for every step, problem sets, exams, and a tutor whose office hours never close.

**Research.** Open a paper, an article or a document and read it with a tutor that answers from the text and quotes what it relies on. Your highlights and notes collect in notebooks.

**An extension of your mind.** It knows what you've mastered and what's slipping, across everything you study, and keeps a record of what you actually know.

Any subject. Any age. Your computer, with the AI you choose.

## What it does

**Plans the whole path**
- You state a goal, how much time you have, and the level you want to reach. It builds a roadmap: concepts in the order they depend on each other, grouped into milestones with checkpoints, checked against your hours and deadline.
- A short, optional starting-point check places you past what you already know.
- Start from a course syllabus, an exam outline, your notes or a document, and the roadmap is built around it.
- Start a goal from a PDF to learn from, such as a textbook or course notes, and it is kept whole (up to 800 pages and 30 MB; a scanned PDF with no text can't be read), with its figures cut out as images: the roadmap is planned from the whole document (for a long one, from the start of every page), and lessons teach from the pages about each concept and can show its figures above the text that explains them. (A course syllabus or exam outline stays text.)
- Big topics get their own roadmap. A concept two goals share is studied once, and a goal you already have can stand in for a topic of another.

**Teaches, then makes you do the work**
- Each lesson is an explanation written for you, then check questions (problems to work out, questions to answer in your own words, or multiple choice) and practice, with a short warm-up first when reviews are due.
- Math answers are computed independently before you see them. Art lessons show the works they discuss when a public-domain picture can be found.
- Answer by typing, in a math editor, or by photographing handwritten work with your phone (on the same network, with a model that reads images).
- A tutor sits beside every lesson: select any passage and ask about it, and keep its replies as notes.
- Worksheets are sets of checked problems to answer on screen or print as a PDF with an answer key. In teach-back you explain a concept to a simulated student, and the explanation is graded. A model's grade can be graded again for a second opinion, by a different model when you have one connected.

**Knows what you actually know**
- Mastery is a score per concept, computed by code from your graded answers and weighted toward what you did most recently. Answers are checked by code where the question allows (such as multiple choice, putting things in order, naming an artwork, or code that is run) and by a model against a rubric elsewhere; a math problem you work out is graded by a model on your steps, and held to the computed answer when there is one. A model grades an answer; it never sets your mastery score.
- Mix-ups are recorded and addressed in the next lesson on that concept. Flashcards are scheduled with spaced repetition, earlier concepts come back in later practice, and a level you reached shows as rusty on the Standing page when it goes too long without review.
- A Standing page shows where you are across every subject, with exams you can take to back it up.

**Adapts when you ask**
- Ask the tutor on a goal's page why the plan is ordered as it is, or to change it: add a concept, drop one you haven't started, reorder, mark what you already know, or link a concept to another goal that already teaches it. It proposes; nothing changes until you approve.
- Raise or lower the target, change your hours, or start a roadmap over at any time (starting over deletes your progress on it).

**Teaches everyone in the house**
- Add a learner for each person, of any age: you, and the students you add. Each has their own goals, level, standing, reviews and notebooks; you switch between them in the sidebar. Models, keys and the budget are shared, and there is no sign-in.
- Give a learner a grade (K–12) and lessons, problems, the tutor and feedback are written for that age, and up to grade 8 the lesson page is laid out to match. From kindergarten to grade 2, a lesson's check questions are written to ask for a number, a word or a pick, not an explanation.

**Reads with you**
- A research space takes a paper, an article or a document and opens it beside a tutor that answers from the text: what it says the document says carries a quote, checked by code, and its own explanations are marked as its own. It also proposes goals for understanding the material.
- Highlight and take notes in lessons and in what you read; notebooks collect them per goal.

**Is upfront about cost, and keeps your data with you**
- Works with the AI you choose: Claude, OpenAI, Gemini or OpenRouter, or local models through Ollama, LM Studio or oMLX.
- Buttons that call a model show an estimate of what the click will cost (tokens, for local models), all but the test message sent when you connect a model. A Usage page shows what each goal has cost.
- Your study data lives on your machine, in a SQLite database with readable Markdown files beside it (your goals, plans, progress and a daily journal). There is no account, no telemetry and no update check.
- What goes out: your prompts (and a photo of handwritten work, if you use that), with your API key, to the model provider you picked, which is also asked for its list of models; the names of artworks a lesson, a practice question or the tutor shows, looked up at Wikipedia, Wikimedia Commons, the Art Institute of Chicago and the Met, where their pictures are downloaded; the pages you ask it to save from a link, with their images; and, if you use OpenRouter or OpenAI, a download of OpenRouter's public model list (prices, and which models read images). When every model you use runs on this computer, no prompt leaves it.

**Where it stands:** a working desktop app in active development. Claude is the provider it is tested against end to end; the others are supported but less exercised, and local models plan noticeably worse. Problem sets and exams exist for math, science, programming (Python), history, writing and art, and rubric-graded tasks and exams for practical skills; other subjects get lessons and check questions for now. Builds are unsigned.

See [`docs/DESIGN.md`](docs/DESIGN.md) for the design and the log of every decision behind it, and [`PLAN.md`](PLAN.md) for the roadmap, status and known gaps.

## Architecture

OpenMente is a learning harness: the plan, the schedule and your record of what you know live in the app, around whichever model you choose, so you can swap the model and keep your progress.

Everything runs on one computer. The gateway is the only part that holds your data or talks to the outside; the
window, the phone page and the desktop shell are clients of it.

```mermaid
flowchart TB
  subgraph computer["Your computer"]
    shell["Desktop shell (Tauri)<br/>tray, launch at login,<br/>starts and stops the gateway"]
    web["Web UI (React)<br/>goals, lessons, practice, reading,<br/>worksheets, notebooks, standing, usage"]
    phone["Phone page (optional)<br/>answer or photograph work;<br/>a second screen, keeps none of your work"]

    subgraph gateway["Gateway (TypeScript: Node in dev, one Bun binary when shipped)"]
      api["HTTP API on 127.0.0.1<br/>also serves the web UI"]
      phonelink["Phone listener<br/>on the local network,<br/>only while a link is open"]
      planner["Planner<br/>roadmaps,<br/>changes you approve"]
      exams["Checks and exams<br/>starting-point checks, checkpoints,<br/>standing exams"]
      session["Sessions<br/>lesson writer, tutor,<br/>grading, scheduler"]
      packs["Subject packs<br/>math, science, programming,<br/>writing, history, art, skill:<br/>write problems, grade answers"]
      library["Library and research spaces<br/>sources, saved pages, papers,<br/>notebooks"]
      sheets["Worksheets and drawings<br/>PDF typeset with Typst,<br/>formulas drawn by MathJax"]
      models["Model layer<br/>providers, roles, fallbacks,<br/>every call priced"]
      verifier["Checker (Pyodide)<br/>Python and SymPy in a sandbox:<br/>proves answers, runs code"]
      state["State<br/>learners, goals, mastery,<br/>evidence, reviews"]
    end

    db[("SQLite database<br/>~/.openmente/state")]
    files[("Readable Markdown and PDFs<br/>~/.openmente/workspace")]
  end

  cloud["Model provider you chose<br/>Claude, OpenAI, Gemini, OpenRouter"]
  local["Local models<br/>Ollama, LM Studio, oMLX"]
  lookups["Public lookups<br/>museum and Wikipedia pictures,<br/>pages you save to read"]

  shell -->|starts as a sidecar| api
  web <-->|HTTP on this computer| api
  phone <-->|a link for one page| phonelink
  phonelink --> api
  api --> planner
  api --> session
  api --> packs
  api --> exams
  api --> sheets
  api --> library
  planner --> models
  session --> models
  packs --> models
  exams --> models
  library --> models
  session --> verifier
  packs --> verifier
  exams --> packs
  sheets --> packs
  planner --> state
  session --> state
  packs --> state
  sheets --> state
  exams --> state
  library --> state
  state --> db
  state --> files
  models -->|your prompts| cloud
  models --> local
  packs -->|names of artworks| lookups
  api -->|names of artworks| lookups
  library -->|pages you save| lookups
```

- **One gateway, several clients.** The desktop shell starts and stops the gateway, shows its web UI and passes on its reminders as notifications. The phone page is served by a
  second, small listener that exists only while a link is open, and passes answers on to the gateway.
- **Models write, code checks.** What a model writes (a roadmap, a lesson, a problem) is checked by code before you see it where
  the subject allows: math answers are recomputed with SymPy and programs are run, in a sandbox. Mastery is computed by code from
  graded answers, never by a model.
- **Your data stays here.** The database and the readable files are on your disk. What goes out: your prompts, to the model
  provider you chose (none when every model is local); the artwork lookups and the pages you save from a link; and, if you use
  OpenRouter or OpenAI, a request for OpenRouter's public model list.

## Layout

| Path | What |
|---|---|
| `packages/gateway` | The long-lived gateway (TypeScript). Runs on Node in dev; compiled to a single Bun binary for the desktop app. |
| `apps/web` | Web UI (React + Vite), served by the gateway. |
| `apps/desktop` | Tauri v2 shell: starts the gateway as a sidecar, tray icon, launch at login. |
| `e2e/` | The end-to-end run and the script that attaches its screenshots to a PR. |
| `docs/` | Design doc, positioning and example goals. |
| `marketing-assets/` | Pictures of the app for marketing. |

## Develop

Requires Node 24.11+, pnpm, and a current Rust toolchain for the desktop app and its tests (which `pnpm test` runs).

```sh
pnpm install
pnpm dev            # gateway on :18790 + web UI on http://localhost:5173
pnpm test
pnpm typecheck
pnpm desktop:dev    # run the desktop app
pnpm dist           # build OpenMente.app + .dmg (unsigned)

# Seed a demo goal (concepts, evidence, review cards) into a scratch home and render its files
OPENMENTE_HOME=/tmp/om-demo pnpm --filter @openmente/gateway seed:demo
```

Learner state lives in `~/.openmente/state/openmente.sqlite`; readable files are rendered to
`~/.openmente/workspace/goals/<slug>/` (`GOAL.md`, `PLAN.md`, `LEARNER.md`, `journal/` and more, such as worksheet PDFs).
Run from source, the math checker downloads SymPy once, on first use; the desktop app ships it.

The gateway can run on Node (dev) and Bun (shipped), so avoid native Node addons in it. The one
exception is the Typst compiler that typesets worksheet PDFs, which is loaded only when a PDF is made.

### Your API key for development (`.env.local`)

Copy `.env.local.example` to `.env.local` (git-ignored) and set `ANTHROPIC_API_KEY`. `pnpm dev` and
`pnpm e2e` read it, so development and end-to-end runs use Claude instead of slow local models.

### End-to-end runs and PR screenshots

```sh
pnpm e2e                                        # real app in headless Chrome, real Claude models (default Haiku 5.5: a few cents)
pnpm e2e --planner anthropic/claude-opus-5-5    # strong planner, cheap everything else
pnpm e2e --science                              # a science goal (also --programming, --history, --writing, --art, --skill)
pnpm e2e --assess                               # extra steps: --assess, --standing-exam, --connections
pnpm pr:screenshots --pr <n>                    # attach the latest run's screenshots to a PR
pnpm pr:screenshots --pr <n> --only 03b,08a     # only the shots whose names contain these
```

`pnpm e2e` needs Google Chrome (or `E2E_CHROME` set to a Chromium). It uses a throwaway OpenMente home (your real goals are never touched) and walks
profile → goal → roadmap (build, approve) → study session (lesson, check, practice, wrap-up).
Screenshots, `api.log`, `gateway.log` and the generated workspace land in `e2e/results/<run>/`.
`pnpm pr:screenshots` commits the PNGs to the `pr-assets` branch (images only, never merged) and
adds a Screenshots section to the PR description. UI pull requests should include one.

### Gateway ↔ desktop contract

The desktop app starts the gateway with `OPENMENTE_PORT=0`, `OPENMENTE_WEB_DIR=<bundled web UI>`,
`OPENMENTE_EXIT_ON_STDIN_CLOSE=1`, and `OPENMENTE_PYODIDE_DIR` and `OPENMENTE_PYODIDE_CACHE` (the bundled Python).
The gateway prints `OPENMENTE_READY {"port":N,"version":"…"}` on stdout once, when it is listening, and the
shell then loads `http://127.0.0.1:N`. Later it prints an `OPENMENTE_NOTIFY {"title":"…","body":"…"}` line for
each reminder, which the shell shows as a notification.

### Unsigned builds on macOS

`pnpm dist` builds are not code-signed yet. The first time you open one, right-click the app → **Open**.
