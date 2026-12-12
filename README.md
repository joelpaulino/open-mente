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
- A short starting-point check places you past what you already know.
- Start from a course syllabus, an exam outline, your notes or a document, and the roadmap is built around it.
- Start a goal from a PDF to learn from, such as a textbook or course notes, and it is kept whole (up to 800 pages), with its figures cut out as images: the roadmap is planned from the whole document, and lessons teach from the pages about each concept and can show its figures above the text that explains them. (A course syllabus or exam outline stays text.)
- Big topics get their own roadmap. A concept two goals share is studied once, and a goal you already have can stand in for a topic of another.

**Teaches, then makes you do the work**
- Each lesson is a short warm-up on what is due for review, an explanation written for you, questions you answer in your own words, and practice.
- Math answers are computed independently before you see them. Art lessons show the works they discuss when a public-domain picture can be found.
- Answer by typing, in a math editor, or by photographing handwritten work with your phone (on the same network, with a model that reads images).
- A tutor sits beside every lesson: select any passage and ask about it, and keep its replies as notes.

**Knows what you actually know**
- Mastery is a score per concept, computed by code from your graded answers and weighted toward what you did most recently. Answers are checked by code where the subject allows and by a model against a rubric elsewhere; a math problem you work out is graded by a model on your steps, and held to the computed answer when there is one. A model grades an answer; it never sets your mastery score.
- Mix-ups are recorded and addressed in the next lesson. Flashcards are scheduled with spaced repetition, earlier concepts come back in later practice, and a score fades without review.
- A Standing page shows where you are across every subject, with exams you can take to back it up.

**Adapts when you ask**
- Ask the tutor on a goal's page why the plan is ordered as it is, or to change it: add or drop a concept, reorder, mark what you already know, consolidate with another goal. It proposes; nothing changes until you approve.
- Raise or lower the target, change your hours, or start a roadmap over at any time.

**Teaches everyone in the house**
- Add a learner for each person, of any age: you, and the students you add. Each has their own goals, level, standing, reviews and notebooks; you switch between them in the sidebar. Models, keys and the budget are shared, and there is no sign-in.
- Give a learner a grade (K–12) and lessons, problems, the tutor and feedback are written for that age, and up to grade 8 the lesson page is laid out to match. From kindergarten to grade 2, a lesson's check questions ask for a number, a word or a pick, never an explanation.

**Reads with you**
- A research space takes a paper, an article or a document and opens it beside a tutor that answers from the text: what it says the document says carries a quote, checked by code, and its own explanations are marked as its own. It also proposes goals for understanding the material.
- Highlight and take notes in lessons and in what you read; notebooks collect them per goal.

**Is upfront about cost, and keeps your data with you**
- Works with the AI you choose: Claude, OpenAI, Gemini or OpenRouter, or local models through Ollama, LM Studio or oMLX.
- Every button that calls a model shows an estimate of what it will cost before you click (tokens, for local models), and a Usage page shows what each goal has cost.
- Your study data lives on your machine, in a SQLite database with readable Markdown files beside it (your goals, plans, progress and a daily journal). There is no account, no telemetry and no update check.
- What goes out: your prompts (and a photo of handwritten work, if you use that) to the model provider you picked; the names of artworks a lesson shows, looked up at Wikipedia, Wikimedia Commons, the Art Institute of Chicago and the Met; the pages you ask it to save from a link; and, if you use OpenRouter, a download of its price list. With local models, no prompt leaves your computer.

**Where it stands:** a working desktop app in active development. Claude is the provider it is tested against end to end; the others are supported but less exercised, and local models plan noticeably worse. Problem sets and exams exist for math, science, programming (Python), history, writing and art; other subjects get lessons and check questions for now, plus rubric-graded practice tasks for skills. Builds are unsigned.

See [`docs/DESIGN.md`](docs/DESIGN.md) for the design and the log of every decision behind it, and [`PLAN.md`](PLAN.md) for the roadmap, status and known gaps.

## Architecture

OpenMente is a learning harness: the plan, the schedule and your record of what you know live in the app, around whichever model you choose, so you can swap the model and keep your progress.

Everything runs on one computer. The gateway is the only part that holds state or talks to the outside; the
window, the phone page and the desktop shell are clients of it.

```mermaid
flowchart TB
  subgraph computer["Your computer"]
    shell["Desktop shell (Tauri)<br/>tray, launch at login,<br/>starts and stops the gateway"]
    web["Web UI (React)<br/>goals, lessons, practice,<br/>worksheets, notebooks, usage"]
    phone["Phone page (optional)<br/>answer or photograph work;<br/>a second screen, holds no data"]

    subgraph gateway["Gateway (TypeScript: Node in dev, one Bun binary when shipped)"]
      api["HTTP API on 127.0.0.1<br/>also serves the web UI"]
      phonelink["Phone listener<br/>on the local network,<br/>only while a link is open"]
      planner["Planner<br/>roadmaps, starting-point checks,<br/>changes you approve"]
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
  phone <-->|one-time link| phonelink
  phonelink --> api
  api --> planner
  api --> session
  api --> packs
  api --> sheets
  api --> library
  planner --> models
  session --> models
  packs --> models
  library --> models
  session --> verifier
  packs --> verifier
  planner --> state
  session --> state
  packs --> state
  sheets --> state
  library --> state
  state --> db
  state --> files
  models -->|your prompts| cloud
  models --> local
  packs -->|names of artworks| lookups
  library -->|pages you save| lookups
```

- **One gateway, several clients.** The desktop shell only starts the gateway and shows its web UI. The phone page is served by a
  second, small listener that exists only while a link is open, and passes answers on to the gateway.
- **Models write, code checks.** What a model writes (a roadmap, a lesson, a problem) is checked by code before you see it where
  the subject allows: math answers are recomputed with SymPy and programs are run, in a sandbox. Mastery is computed by code from
  graded answers, never by a model.
- **Your data stays here.** The database and the readable files are on your disk. What goes out: your prompts, to the model
  provider you chose (none with a local model); the lookups above; and, if you use OpenRouter, a request for its public price list.

## Layout

| Path | What |
|---|---|
| `packages/gateway` | The long-lived gateway (TypeScript). Runs on Node in dev; compiled to a single Bun binary for the desktop app. |
| `apps/web` | Web UI (React + Vite), served by the gateway. |
| `apps/desktop` | Tauri v2 shell: starts the gateway as a sidecar, tray icon, launch at login. |
| `docs/` | Design doc and reference goals. |

## Develop

Requires Node 24+, pnpm, and (for the desktop app) a current Rust toolchain.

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
`~/.openmente/workspace/goals/<slug>/` (`GOAL.md`, `PLAN.md`, `LEARNER.md`, `journal/`).

The gateway can run on Node (dev) and Bun (shipped), so avoid native Node addons in it. The one
exception is the Typst compiler that typesets worksheet PDFs, which is loaded only when a PDF is made.

### Your API key for development (`.env.local`)

Copy `.env.local.example` to `.env.local` (git-ignored) and set `ANTHROPIC_API_KEY`. `pnpm dev` and
`pnpm e2e` read it, so development and end-to-end runs use Claude instead of slow local models.

### End-to-end runs and PR screenshots

```sh
pnpm e2e                                        # real app in headless Chrome, real Claude models (default Haiku 5.5: a few cents)
pnpm e2e --planner anthropic/claude-opus-5-5    # strong planner, cheap everything else
pnpm e2e --science                              # a science goal
pnpm pr:screenshots --pr <n>                    # attach the latest run's screenshots to a PR
```

`pnpm e2e` uses a throwaway OpenMente home (your real goals are never touched) and walks
profile → goal → roadmap (build, approve) → study session (lesson, check, practice, wrap-up).
Screenshots, `api.log`, `gateway.log` and the generated workspace land in `e2e/results/<run>/`.
`pnpm pr:screenshots` commits the PNGs to the `pr-assets` branch (images only, never merged) and
adds a Screenshots section to the PR description. UI pull requests should include one.

### Gateway ↔ desktop contract

The desktop app starts the gateway with `OPENMENTE_PORT=0`, `OPENMENTE_WEB_DIR=<bundled web UI>` and
`OPENMENTE_EXIT_ON_STDIN_CLOSE=1`. The gateway prints one line,
`OPENMENTE_READY {"port":N,"version":"…"}`, on stdout when it is listening. The shell then loads
`http://127.0.0.1:N`.

### Unsigned builds on macOS

`pnpm dist` builds are not code-signed yet. The first time you open one, right-click the app → **Open**.
