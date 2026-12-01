# Example goal: pass a college art history course (course goal)

> Reference fixture for planner evals (DESIGN §8.5).

## Intake

| Field | Value |
|---|---|
| Kind | course |
| Learner | Non-major taking "Survey of Western Art: Renaissance to Modern" to meet a general-education requirement |
| Goal | "Take and pass this course, ideally with a B or better" |
| Scope anchor | **Uploaded syllabus** (authoritative) + list of required images + assigned textbook chapters |
| External events | Midterm (week 7): slide IDs + compare/contrast essay. Paper (week 11): formal analysis of a museum work. Final (week 15): cumulative slide IDs + essay |
| Hours/week | 4 outside class |
| Mode | relaxed, except strict in the 2 weeks before each exam |

## Expected roadmap shape (properties the planner must satisfy)

- **Every syllabus unit maps to concepts.** Nothing is invented beyond the syllabus without being marked "enrichment".
- **Backward-planned** from the three external events; the feasibility check runs against the 4 h/week.
- **Packs:** visual-art (slide IDs, formal analysis, compare & contrast), history (period context), writing (exam essays, the paper).
- **Slide-ID practice** uses the course's own image list as FSRS cards (image → artist, title, date, period, medium),
  graded deterministically against metadata.
- **Mock exams** in the real format in the final sessions before the midterm and final.
- **Paper support teaches; it doesn't write.** Outline feedback, rubric-based draft feedback, revision diffs.
  The tutor declines to produce graded text (academic-integrity policy, DESIGN §11).
- **Materials order:** the course's readings and slides first, external sources second.
