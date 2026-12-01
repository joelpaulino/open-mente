# OpenMente

A self-hosted, bring-your-own-model personal tutor for long-form learning.
See [`docs/DESIGN.md`](docs/DESIGN.md) for the design and decisions log, and [`PLAN.md`](PLAN.md) for the roadmap and status.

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
