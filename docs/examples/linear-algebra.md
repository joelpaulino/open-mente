# Example goal: competent at linear algebra (bounded subject)

> Reference fixture for planner evals (DESIGN §8.5).

## Intake

| Field | Value |
|---|---|
| Kind | competence |
| Learner | College sophomore; finished Calc II; no proofs experience |
| Goal | "Become competent at linear algebra" |
| Why | Prep for ML coursework next term |
| Deadline | Start of next term (~10 weeks) |
| Hours/week | 6 |
| Target | Can compute fluently **and** explain geometrically: solve systems, reason about rank/null space, eigen-decomposition, SVD; read ML papers' linear algebra without stalling |
| Mode | strict |

## Expected roadmap shape (properties the planner must satisfy)

- **Scope anchor:** tutor-proposed, close to a standard first course (e.g. MIT 18.06 order). The learner sees and approves it.
- **Concept graph** (abridged): vectors → linear combinations/span → matrices as maps → systems & elimination →
  inverses → vector spaces & subspaces → independence/basis/dimension → rank–nullity → orthogonality → projections &
  least squares → determinants → eigenvalues/eigenvectors → diagonalization → symmetric matrices → SVD → PCA (application).
- **Time fit:** ~60 hours available. Planner must flag that a full course is ~100+ hours and propose a triage
  (e.g. drop determinant proofs to recognition level and prioritize SVD/PCA, since the "why" is ML).
- **Packs:** math only. ≥ 80% of items are deterministically checkable (numeric/symbolic/code).
- **Assessment mix:** computation drills, "explain geometrically" teach-backs, short Pyodide/NumPy exercises.
- **Checkpoints:** after elimination/inverses, after spaces/rank, after orthogonality, final (eigen + SVD).
