# Working on OpenMente (for agents)

The design and decisions are in [`docs/DESIGN.md`](docs/DESIGN.md); the roadmap and status are in [`PLAN.md`](PLAN.md).

## Pull requests

- One PR per step, branched from `main` and opened against `main`. Update `PLAN.md` in the same PR.
- A separate agent reviews the diff; fix what it confirms before merging.
- **Code PRs:** merge (merge commit) once CI (`js`, `desktop`) passes.
- **Docs-only PRs** (only `PLAN.md`, `docs/` or other Markdown files): **don't wait for CI**. Merge
  after the review: `gh pr merge <n> --merge --admin`.
- Commits pushed after a PR merges aren't in it: open a new PR for them.
- Several sessions may work in this repo at once. If the main checkout is on someone else's
  branch or has their uncommitted changes, work in your own `git worktree` from `origin/main`
  instead of switching branches under them.
