# Example goal: competent quantitative analyst (open-ended competence)

> Reference fixture for planner evals (see DESIGN §8.5). Hand-written to show the expected *shape* of planner output; the real roadmap is generated after the diagnostic.

## Intake

| Field | Value |
|---|---|
| Goal | Become a competent quantitative analyst |
| Why | _(to fill)_ career switch? side research? |
| Current level (self) | Software engineer; college calculus, rusty; strong programming |
| Target mastery | Can pass junior quant interviews (probability, stats, brainteasers, coding) **and** has a portfolio of 2–3 rigorous projects |
| Track | _(to choose at Phase 5)_ A: quant research / systematic trading · B: derivatives pricing · C: risk |
| Mode | Strict for Phases 0–4 (foundations compound); relaxed later |
| Budget assumed | 10 h/week (see timeline table for 15 h/week) |

**Honest framing:** many quant roles hire MS/PhDs. This plan aims at a credible career-switcher level:
interview-ready fundamentals plus evidence of work. Software skill is a real advantage — most of the
practice is done in Python, so coding the math is part of learning it.

## Weekly rhythm (10 h)

- 3 × 2 h study sessions (warm-up reviews → new material → problems → teach-back)
- 4 × 15 min review sprints (FSRS cards, on phone/web)
- 1 × 3 h weekend block: problem set or project work

## Roadmap

| Phase | Weeks @10h | Content | Checkpoint (gate) | Core resources |
|---|---|---|---|---|
| 0. Diagnostic + refresh | 4 | Algebra, functions, exp/log, limits, single-variable derivatives & integrals, series | Diagnostic retake ≥ 80% | Paul's Online Math Notes; Pyodide notebooks |
| 1. Multivariable calc + linear algebra | 10 | Partials, gradients, chain rule, Taylor, multiple integrals, Lagrange multipliers; vectors, matrices, eigen, SVD, least squares, PCA | Exam + implement PCA & least squares from scratch | MIT 18.02, 18.06 / Strang; 3Blue1Brown |
| 2. Probability | 10 | Counting, conditional probability, Bayes, random variables, key distributions, expectation, variance, conditional expectation, MGFs, LLN/CLT | Exam + 30 interview-style probability puzzles | Blitzstein & Hwang, *Introduction to Probability* (Stat 110) |
| 3. Statistics + regression | 8 | Estimation, MLE, confidence intervals, hypothesis testing, multiple testing, OLS & its assumptions, regularization, bootstrap | Exam + regression project on real data | Wasserman, *All of Statistics* |
| 4. Time series, optimization, numerics | 8 | Stationarity, ARMA, GARCH, cointegration; convex optimization basics; Monte Carlo, variance reduction, finite differences | Exam + Monte Carlo/GARCH notebook | Tsay, *Analysis of Financial Time Series* |
| 5. Markets + portfolio theory | 6 | Instruments, returns, Markowitz, CAPM, factor models, risk measures (VaR/ES) | Exam + mean-variance & factor model on real data → **choose track** | Hull (selected chapters) |
| 6. Stochastic calculus + derivatives | 12 | Binomial model, risk-neutral pricing, Brownian motion, Itô, Black–Scholes derivation, Greeks | Exam + BS + Monte Carlo pricer with Greeks | Shreve I, selected Shreve II; Joshi |
| 7. Track specialization + capstone | 14 | A: alpha research, backtesting, leakage-aware CV, costs · B: vol surfaces, PDE/MC pricing · C: VaR/stress, credit basics | Capstone graded on rubric (rigor, out-of-sample honesty, writeup) | A: López de Prado; B: Hull/Gatheral; C: Hull risk |
| 8. Interview readiness | 6 (+ ongoing from Phase 2) | Brainteasers, probability, stats, coding, explaining projects | Two mock interviews ≥ "hire" on rubric | Zhou, *A Practical Guide to Quant Finance Interviews*; Crack, *Heard on the Street* |

**Total ≈ 78 weeks ≈ 800 hours.**

| Hours/week | Calendar time |
|---|---|
| 10 | ~18–20 months |
| 15 | ~12–14 months |
| 6 | ~2.5 years (risk: decay between sessions outpaces progress) |

Interview practice starts in Phase 2 as one weekly puzzle and grows from there. Python (NumPy, pandas, SciPy) is
learned inside the exercises, not as a separate phase.

## How the JIT scheduler would run Week 1

- **Sun (onboarding):** a 45-min adaptive diagnostic is generated now (algebra → calculus). The roadmap is drafted from the result. Session 1's blueprint is created immediately.
- **Mon 07:00 (T-12h):** Session 1 assets are generated and verified (e.g. lesson on limits, 12 problems checked by SymPy, 8 cards). Session 2 gets only a blueprint.
- **Mon 19:00 Session 1:** you miss 3 of 4 chain-rule problems → new Evidence plus a Misconception ("treats d/dx f(g(x)) as f'(g'(x))"). Session 2's blueprint hash changes, so its assets are thrown away and rebuilt with a chain-rule remediation block.
- **Tue–Wed:** review sprints use FSRS-due cards. No generation needed.
- **Strict mode:** Phase 1 stays locked until the Phase 0 checkpoint is passed.
