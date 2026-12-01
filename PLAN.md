# OpenMente — Plan & status

Roadmap and status of in-flight work. **Update this file in the same PR as the work it describes.**
Design and rationale live in [`docs/DESIGN.md`](docs/DESIGN.md); this file only tracks *what* and *where it stands*.

> Not to be confused with a learner's `PLAN.md` (their study roadmap), which OpenMente generates
> under `~/.openmente/workspace/goals/<slug>/`.

**Status key:** ✅ merged · 🔍 in review (open PR) · 🚧 in progress · ⏭️ next · 📋 planned

## Open PRs

One PR per step, opened against `main`; reviewed by a separate agent, then merged once CI passes.

| PR | Branch | What | Status |
|---|---|---|---|
| [#33](https://github.com/joelpaulino/open-mente/pull/33) | `feat/k3-standing-exams` | K3: standing exams (timed, closed-book, automatic second opinions) and calibration | 🔍 |

## MVP roadmap

| # | Milestone | Demo | Status | PR |
|---|---|---|---|---|
| M0 | pnpm TypeScript monorepo, Vitest, CI | `pnpm dev` serves the web UI from the gateway | ✅ | [#1](https://github.com/joelpaulino/open-mente/pull/1) |
| M0.5 | **Desktop v0:** Tauri shell, Bun-compiled gateway sidecar, tray, launch at login, single instance, unsigned `.dmg` | Double-click the app → onboarding served by the bundled gateway | ✅ | [#1](https://github.com/joelpaulino/open-mente/pull/1) |
| M1 | Model connection: `@openclaw/ai` adapters, JSON5 config, credential store, failover, onboarding wizard (detect → connect → verify → save) | Connect Ollama or an API key; a test reply streams back | ✅ | [#1](https://github.com/joelpaulino/open-mente/pull/1) |
| M1.1 | **Anthropic landed:** SDK model listing, Opus 5.5 recommended, thinking-aware test, plain-language errors, subscription tokens rejected | Live Claude Opus 5.5 reply in onboarding (verified 2026-11-30) | ✅ | #3 |
| M2 | State: SQLite + migrations, evidence → mastery, FSRS reviews, workspace markdown; learner profile + goal intake screens | Onboard in the app → `GOAL.md` / `PLAN.md` / `LEARNER.md` / journal render; `pnpm seed:demo` shows mastery + reviews | ✅ | #4 |
| M3 | Planner: intake → anchor → concept graph → time fit + feasibility; eval harness on reference goals | Build my roadmap → review → approve; `pnpm eval:planner` scores roadmaps for linear algebra, quant, art history | ✅ | [#6](https://github.com/joelpaulino/open-mente/pull/6) |
| M3.1 | Goal edit/delete; one-click fixes on the fit banner; model roles (planner/tutor/grader/drill) in settings | "Use 11 h/week" / "Move deadline" / "Narrow the plan" / "Edit study times"; Edit goal; Settings → Models | ✅ | [#7](https://github.com/joelpaulino/open-mente/pull/7) |
| M4 | Math pack: numeric/symbolic/code items, Pyodide + SymPy verifier, grading; Practice view | Problems that fail verification never reach the learner (`pnpm eval:math`) | ✅ | [#8](https://github.com/joelpaulino/open-mente/pull/8) |
| M5 | Study sessions: warm-up reviews → lesson → check understanding → practice → wrap-up; ask the tutor; JIT preparation + invalidation | A full session; failing a problem rebuilds the next one | ✅ | [#9](https://github.com/joelpaulino/open-mente/pull/9) |
| P1 | **Science pack** (product track): quantities with units, balancing equations, molar mass, multiple choice (independently cross-checked), short answers | Science goals get verified practice | ✅ | [#10](https://github.com/joelpaulino/open-mente/pull/10) |
| C1a | **Cost & token tracking: ledger + Usage page.** Every model call recorded (job, role, model, tokens incl. cache and local, duration, ok/failed/cancelled, fallback, prepared-ahead, goal/session) and priced at call time; price table (built-in Anthropic, dated 2026-11-03; OpenRouter live; editable per model; local $0); Settings → Usage (week/month/30 days/all; by goal, job, model, role, day; recent calls; prices); cost on the session summary and goal page. USD only. Design: DESIGN §13, D21 | After a study session: "Model use for this session: 11k tokens · $0.004"; Settings → Usage by goal, job, model, role | ✅ | [#14](https://github.com/joelpaulino/open-mente/pull/14) |
| C1b | **Cost estimates + budget.** Estimates next to *Build my roadmap*, on the draft ("Completing this plan"), on the goal page (per session, rest of the plan) and in Settings → Models as you change models; low–high ranges by role, from measured defaults, calibrated from the ledger after 3 calls per job / 2 finished sessions. Monthly budget (Settings → Usage) with a banner at 80% / 100%; at the limit background preparation stops, learner actions keep working. *Prepare sessions ahead* setting | "Completing this plan: ~677k–2.8M tokens over about 45–63 sessions, ≈ $0.24–1.03 with your models" (Haiku) | ✅ | [#14](https://github.com/joelpaulino/open-mente/pull/14) |
| R1 | Roadmap fixes from testing: planner plans conservatively when the starting point is unknown (short review concepts first; no promises of a diagnostic that doesn't exist); **Rebuild roadmap** while a goal has no progress (back to the draft review); labels **Ready** / **Up next** (one) / **After: X** ("Not yet" in relaxed mode); **programming pack**: Python exercises proven by running a reference solution against tests; model JSON with code inside is read reliably | A Python goal with no starting point opens with "Refresh the basics"; rebuild → re-approve; code practice graded by tests | ✅ | [#16](https://github.com/joelpaulino/open-mente/pull/16) |
| P2 | **History and writing packs; second opinions.** History: multiple choice (answer key independently checked), **chronology** (graded by code from the years; a second model must order the events the same way, else the item is dropped), short answers. Writing: briefs with a word range (length counted by code) and passage revisions, rubric-graded; sessions hold 1–3 pieces. **"This grade looks wrong"** on any model-graded answer: a different model re-grades it from scratch and its grade replaces the first (evidence too). Shared multiple-choice module | A history session with verified questions; a writing brief graded, then re-graded on request | ✅ | [#17](https://github.com/joelpaulino/open-mente/pull/17) |
| P2b | **Visual-art pack.** Public-domain works from the Art Institute of Chicago and the Met open-access APIs (the model suggests search terms; only works the museums return can be used) plus your own images (Practice → *Your own images*), D23. **Identify**: name the artist and year, graded by code against the museum record (surname; year within ±50/25/10 by difficulty, half credit within twice that). **Formal analysis**: rubric-graded, appealable. Images are downloaded once and served by the gateway | Practice on a Monet with its museum credit; slide ID graded from the record | ✅ | [#18](https://github.com/joelpaulino/open-mente/pull/18) |
| P3 | **Skill and maintenance flows; desktop reminders.** Sub-skills without a subject pack get **practice tasks** (do it, then paste the work or report how it went), graded against a performance rubric, with the recent scores shown as a trend. **Maintenance** goals (and any goal once everything is mastered) get **refresher** sessions on the concept practiced longest ago. **Reminders** (D24): "Study session at 7:00 PM — Up next: …" 15 minutes before each study time and "5 flashcards due" once a day (9:00–21:00), as native notifications from the desktop app; switches under Study times | A skill goal's practice task graded from the learner's report; a reminder before a study time | ✅ | [#19](https://github.com/joelpaulino/open-mente/pull/19) |
| M6a | **Assessments.** **Starting-point check**: questions on up to 6 untested concepts spread over the roadmap (from their own packs, proven first); every concept answered in full at ≥ 80% is **placed out**, with its prerequisites; placed concepts count as mastered until confident evidence says otherwise. **Checkpoint exams** per milestone: pass at 80%; advisory in relaxed mode; in **strict mode** a milestone's concepts stay locked ("After checkpoint: X") until the previous checkpoint is passed, and the checkpoint opens once its concepts are mastered (placing out of a whole milestone passes it). Exam rules while open: one answer each, no hints, solutions or grades until finished. Also fixes a race where joining a background preparation could return an already-stale session | Find your starting point → placed out of 3 concepts; take a checkpoint | ✅ | [#20](https://github.com/joelpaulino/open-mente/pull/20) |
| M6b | **Integrity and strict-mode habits.** *This is for graded work* on tutor questions: in a "no outside help" course the tutor declines without calling a model; otherwise the reply follows the graded-work rules, a second model checks it for ghost-writing (rewritten once, else a safe reply) before it's shown, and the help is journaled. Assessments in strict goals or "no outside help" courses start with a pledge. Strict goals get a nudge after 2+ missed study times in two weeks (change study times / hours) | A graded question answered only after its integrity check; the journal notes it | ✅ | [#21](https://github.com/joelpaulino/open-mente/pull/21) |
| M7 | Dogfood linear algebra for 2+ weeks: setup and a daily notes template in [`docs/dogfood/`](docs/dogfood/README.md). **Needs Joel** — it can only be done by using the app | Usage notes in `docs/dogfood/`; a summary with the next PLAN items | ⏭️ (ready to start) | |
| S1 | **Sessions, from the known gaps.** **Interleaving**: sessions with practice add 2 problems on the earlier concept practiced longest ago ("From earlier: X"). **Misconceptions** resolve by code once the concept's last 3 graded results since they were noted are all ≥ 80% (journaled). **Second opinions** on the session's "explain in your own words" checks (replaces the score and the counted evidence) | "From earlier: Derivative basics"; "No longer an issue: …" in the journal | ✅ | [#23](https://github.com/joelpaulino/open-mente/pull/23) |
| S2 | **Run lesson code.** Programming lessons' worked examples carry their code and 2–4 assert tests; each runs in the bundled Python checker before the lesson is shown (failing examples are dropped, passing ones marked "✓ Code ran"), as math examples are checked with SymPy | A Python lesson's examples marked "✓ Code ran" | ✅ | [#24](https://github.com/joelpaulino/open-mente/pull/24) |
| S3 | **OpenAI and Google prices.** Built-in list prices for current OpenAI (GPT-6.x/5.x/4.x, o3) and Gemini (4, 3.x) text models, read from the providers' pricing pages on 2026-12-01, each provider with its own check date; OpenAI dated snapshot ids match their base model | Usage and estimates show costs for OpenAI and Gemini models instead of "no price yet" | ✅ | [#25](https://github.com/joelpaulino/open-mente/pull/25) |
| S4 | **Science: temperatures and significant figures.** "25 °C", "77 °F" (or degC / celsius) are read as temperatures — a bare "C" stays coulombs — and compared in degrees, so 298.15 K also counts; checks can use celsius() / fahrenheit(). Problems can set `sigFigs`: the right value with the wrong number of significant figures scores 75% with a note | "Right value, but give it to 3 significant figures" | ✅ | [#28](https://github.com/joelpaulino/open-mente/pull/28) |
| K1 | **Fields and ladders** (DESIGN §13a, D29): after a roadmap is approved, its concepts are sorted into field → subfield (existing subfields reused); each new subfield gets a rung syllabus per ladder rung (high school → researcher; CEFR; graded exams; learner → senior engineer; beginner → master), anchored to real curricula and written once; concepts are matched to syllabus entries. Standing page shows each rung's capability, entries, and which your goals cover or you've mastered; goals approved earlier are sorted from there | Topology's rungs on the Standing page, with your concepts on the entries they cover | ✅ | [#31](https://github.com/joelpaulino/open-mente/pull/31) |
| K2 | **Standing**: provisional rung computed by code (every rung up to it ≥ 80% of its syllabus mastered, from mastery recomputed as of now); the highest rung reached is held and shown rusty when mastery decays below it; templated text, no model (field headline: highest rung held in ≥ 2 subfields of the main ladder); Standing page summary and per-subfield badge; `workspace/STANDING.md` rewritten with every workspace update | "Mathematician — undergraduate level (Linear algebra, Calculus)." | ✅ | [#32](https://github.com/joelpaulino/open-mente/pull/32) |
| K3 | **Standing exams**: confirm the rung you hold (not rusty, not yet examined) with a timed, closed-book exam (pledge always); one challenging question per concept, 6 covering the rung's entries and 2 from below, mixed across goals; exam rules while open; answers after the deadline count as unanswered; on finishing, every model-graded answer gets an automatic second opinion, then code scores it (pass 80%) and marks the rung examined; calibration (exams passed of examined) on the Standing page | "Passed with 90%: Practitioner in Public speaking is examined." | 🔍 | [#33](https://github.com/joelpaulino/open-mente/pull/33) |
| K3b | **Researcher rung by original work**: holding the academic ladder's top rung offers one open problem written for the subfield from what you've mastered (not a textbook exercise or a famous open problem), a week to hand it in, a pledge that it's your own work; two graders read it and the lower grade stands (pass 80%); never scored on one grader's word — a failed second opinion leaves it open | "Original work: Researcher in Topology" → examined | 🔍 | [#34](https://github.com/joelpaulino/open-mente/pull/34) |
| K4 | **Field tutor with a transcript**: one expert per field, no personality settings. Its brief — your standing in the subfield, "speak at this rung, teach one up", your stronger subfields to bridge from, the syllabus entries you've proven (don't re-teach), and notes from past sessions — goes into lessons, tutor replies and the wording of feedback (never the score). After each session one small grader-model call may note up to 3 facts (recurring mistake / what works / prefers / note), per field or general, capped at 40 per field and 20 general; every note shows its source on the Standing page and can be deleted. Usage job "Tutor's transcript". Also: skill-tagged concepts in an academic field keep the academic ladder | "What your Mathematics tutor has noted about you: Confuses a limit with the derivative function…" | 🔍 | [#35](https://github.com/joelpaulino/open-mente/pull/35) |
| K5 | **Next rung**: gap list to the next rung becomes a goal in one click; planner and starting-point check skip proven material and name overlaps | A second math goal starts past what you already know | 📋 (after M7 recommended) | |

## Done in landed/open work (highlights)

| Area | What | Where |
|---|---|---|
| Design | Goal-agnostic design, decisions D1–D26, reference goals | `docs/DESIGN.md`, `docs/examples/` |
| Desktop | Sidecar handshake (`OPENMENTE_READY`), exits with parent, tray, launch at login | `apps/desktop` |
| Models | Provider catalog, live model listing, failover, setup API (SSE test), loopback-only guard | `packages/gateway/src/models`, `src/api` |
| Brand | Amber brain + neural constellation logo | `apps/desktop/icon-source.svg` |
| Testing | `pnpm e2e` (real Claude models, headless Chrome) + `pnpm pr:screenshots`; `.env.local` for keys | `e2e/` |
| Math | Pyodide + SymPy verifier (offline), verified practice items, deterministic grading | `packages/gateway/src/verify`, `src/packs/math` |
| State | SQLite learner model, mastery from evidence, FSRS reviews, readable workspace files | `packages/gateway/src/state`, `src/workspace` |
| Usage & cost | Model call ledger (every call, priced at call time), price table, estimates calibrated from history, monthly budget gating background preparation, Settings → Usage | `packages/gateway/src/usage`, `apps/web/src/Usage.tsx` |

## Known gaps (carry forward)

| Gap | Why it matters | Target |
|---|---|---|
| OpenAI, Google, OpenRouter only tested with mocks (Anthropic verified live) | Real APIs may differ from fixtures | When keys are available |
| E2E runs in headless Chrome (Chromium); the app's macOS webview is WebKit, Windows WebView2 | Rendering can differ | Before Windows/Linux builds |
| Syllabus is pasted text only (no PDF/photo upload) | Non-developers often have the syllabus as a PDF | Post-M3 |
| Programming practice runs Python only (the bundled checker); concepts for other languages get lessons and checks but no exercises | JavaScript, Rust, … learners get no code practice | A sandboxed runner per language, later |
| Practice exists for every pack except "general"; answers are typed as text (no MathLive editor yet) | Nicer math input | MathLive later |
| New visual-art practice needs internet (museum APIs); images already downloaded work offline. Museum search quality varies by concept | No new art practice offline; occasional thin results | Learner uploads fill gaps |
| No background spot-checks of model grades (appeals cover practice answers and session checks) | A wrong grade nobody questions stays | After M7 |
| History facts in model-written questions are cross-checked by a second model, not against sources | Two models can share a mistake | Source-backed checks with a source library (DESIGN §9) |
| Science: no diagrams or graphs in practice | Lab-style plots and diagram questions | Later science pack work |
| Cost estimates start from defaults measured with Claude Haiku; models that think longer (Opus) cost more per call until 3 calls per job calibrate them | First estimates for strong models run low | Re-measure defaults in an Opus e2e run |
| Re-planning a goal that already has an approved roadmap | Plans must change as evidence arrives without losing history | No-progress rebuild done (R1); history-preserving re-planning after M7 |
| Planner assumed a background when the starting point was empty (quant goal: "undergraduate engineering math") | Roadmap starts too far ahead | Prompt fixed in R1 and the starting-point check shipped in M6a; still to verify on the quant goal with a strong planner |
| Local models plan noticeably worse (eval: qwen3-vl:30b skipped subspaces/rank for "proficient" linear algebra) | BYO-model quality varies | Settings → Models now lets a strong model plan; onboarding doesn't suggest it yet |
| Changing a goal's kind, or replacing the syllabus after creation | Rare; needs re-planning | With history-preserving re-planning (after M7) |
| Unsigned builds; macOS only | Gatekeeper warning; no Windows/Linux | Post-MVP desktop track |
| API keys in a 0600 file, not the OS keychain | Weaker at-rest protection | Post-MVP desktop track |
| Subscription sign-in (Claude/Codex/Copilot); Claude subscription tokens are currently rejected | Needs per-provider terms review | Unscheduled |
| Refusal handling / server-side fallbacks for Claude 5.x models | A safety decline should route to a fallback model, not just error | Unscheduled (not done in M5) |

## After the MVP

**Desktop track:** code signing + notarization · auto-update · Windows/Linux builds in CI · background gateway service (launchd/systemd) · OS keychain.

**Product track:** in progress as P1–P3 above. Later: chat-app channels (Telegram first, OpenClaw-style pairing) · email · syllabus import (PDF/photo).

## PR workflow

1. Branch from `main` for each step; open the PR against `main` with this file updated.
2. A separate agent reviews the diff; fix what it confirms.
3. Merge (merge commit) once CI (`js`, `desktop`) passes, then start the next step from `main`.
4. Commits pushed after a PR merges aren't in it: open a new PR for them.
