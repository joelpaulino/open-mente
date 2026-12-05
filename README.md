# OpenMente

**A personal tutor that takes you from "I want to learn this" to provably knowing it, over weeks or months.**
It runs on your own computer, with the AI models you choose (Claude, OpenAI, OpenRouter, or local models through Ollama), and keeps everything it knows about you in plain files you can read.

A chatbot answers questions. OpenMente does what a good human tutor does: it finds out where you are, plans the whole path, teaches each step, tests you, remembers what you got wrong, and brings it back until it sticks.

## What it does

**Plans the whole path**
- You state a goal, how much time you have, and the level you want to reach. It builds a roadmap: concepts in the order they depend on each other, grouped into milestones with checkpoints, checked against your hours and deadline.
- A short starting-point check places you past what you already know.
- Start from a course syllabus, an exam outline, your notes, or a document, and the roadmap is built around it.
- Big topics get their own roadmap. A concept two goals share is studied once, and a goal you already have can stand in for a topic of another.

**Teaches, then makes you do the work**
- Each lesson is a short warm-up on what is due for review, an explanation written for you, questions you answer in your own words, and practice.
- Math answers are computed independently before you see them, and code examples are run. Art lessons show the works they discuss.
- Answer by typing, in a math editor, or by photographing handwritten work from your phone.
- A tutor sits beside every lesson: select any passage and ask about it, keep its replies as notes, or have it re-explain.

**Knows what you actually know**
- Mastery is a score per concept, built from graded work, weighted toward what you did most recently, and computed by code, not by the model's opinion.
- Mix-ups are recorded and re-taught. Flashcards are scheduled with spaced repetition. Mastered concepts come back for review before they fade.
- A Standing page shows where you are across every subject, with exams you can take to prove it.

**Adapts when you ask**
- Ask the tutor on a goal's page why the plan is ordered as it is, or to change it: add or drop a concept, reorder, mark what you already know, consolidate with another goal. It proposes; nothing changes until you approve.
- Raise or lower the target, change your hours, or start a roadmap over at any time.

**Reads with you**
- A research space takes a paper, an article or a document and opens it beside a tutor that answers from the text, quoting where each claim comes from, and proposes goals for understanding it.
- Highlight and take notes anywhere; notebooks collect them per goal.

**Is honest about cost and private by design**
- Every action that calls a model shows what it will cost before you click, and a Usage page shows what each goal has cost.
- Everything lives on your machine: a SQLite database and readable Markdown files (your goals, plans, progress and a daily journal). Nothing is sent anywhere except the prompts to the model provider you picked; with local models, nothing leaves at all.

See [`docs/DESIGN.md`](docs/DESIGN.md) for the design and the log of every decision behind it, and [`PLAN.md`](PLAN.md) for the roadmap and status.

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

The gateway can run on Node (dev) and Bun (shipped), so avoid native Node addons in it.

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
