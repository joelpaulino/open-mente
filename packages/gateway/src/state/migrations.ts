/**
 * Forward-only schema migrations. Never edit a shipped migration; append a new one.
 * Times are ISO-8601 UTC strings. IDs are UUIDs except log-style tables (integer rowids).
 */
export const MIGRATIONS: readonly string[] = [
  // 1 — learner model (DESIGN §7)
  `
  CREATE TABLE profile (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    name        TEXT,
    language    TEXT NOT NULL,
    timezone    TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );

  -- Weekly availability. weekday: 0 = Sunday … 6 = Saturday (JS getDay). start: "HH:MM" local time.
  CREATE TABLE slots (
    id       INTEGER PRIMARY KEY,
    weekday  INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
    start    TEXT NOT NULL CHECK (start GLOB '[0-2][0-9]:[0-5][0-9]'),
    minutes  INTEGER NOT NULL CHECK (minutes BETWEEN 5 AND 720)
  );

  CREATE TABLE goals (
    id                  TEXT PRIMARY KEY,
    slug                TEXT NOT NULL UNIQUE,
    kind                TEXT NOT NULL CHECK (kind IN ('competence','course','exam','skill','maintenance')),
    statement           TEXT NOT NULL,
    why                 TEXT,
    deadline            TEXT,
    weekly_hours        REAL NOT NULL CHECK (weekly_hours > 0),
    self_estimate       TEXT CHECK (self_estimate IN ('new','some','rusty','comfortable')),
    self_estimate_note  TEXT,
    target_level        TEXT NOT NULL CHECK (target_level IN ('familiar','working','proficient','expert')),
    target_note         TEXT,
    mode                TEXT NOT NULL CHECK (mode IN ('relaxed','strict')),
    integrity           TEXT NOT NULL DEFAULT 'feedback' CHECK (integrity IN ('feedback','no_outside_help')),
    language            TEXT NOT NULL,
    status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','done','maintenance')),
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL
  );

  CREATE TABLE concepts (
    id                TEXT PRIMARY KEY,
    goal_id           TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    title             TEXT NOT NULL,
    kind              TEXT NOT NULL DEFAULT 'knowledge' CHECK (kind IN ('knowledge','skill')),
    pack              TEXT NOT NULL,
    mastery_criteria  TEXT NOT NULL,
    est_hours         REAL,
    position          INTEGER NOT NULL DEFAULT 0,
    UNIQUE (goal_id, title)
  );

  -- from_concept is a prerequisite of to_concept. Acyclicity is enforced in code.
  CREATE TABLE prereqs (
    from_concept  TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    to_concept    TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    PRIMARY KEY (from_concept, to_concept),
    CHECK (from_concept <> to_concept)
  );

  CREATE TABLE evidence (
    id            INTEGER PRIMARY KEY,
    concept_id    TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL,
    score         REAL NOT NULL CHECK (score BETWEEN 0 AND 1),
    grader        TEXT NOT NULL CHECK (grader IN ('deterministic','llm','self')),
    note          TEXT,
    artifact_ref  TEXT,
    ts            TEXT NOT NULL
  );
  CREATE INDEX evidence_by_concept ON evidence (concept_id, ts);

  -- Derived from evidence by code (state/mastery.ts); never written by a model.
  CREATE TABLE mastery (
    concept_id      TEXT PRIMARY KEY REFERENCES concepts(id) ON DELETE CASCADE,
    estimate        REAL,
    confidence      REAL NOT NULL,
    evidence_count  INTEGER NOT NULL,
    updated_at      TEXT NOT NULL
  );

  CREATE TABLE misconceptions (
    id           INTEGER PRIMARY KEY,
    concept_id   TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    description  TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
    created_at   TEXT NOT NULL,
    resolved_at  TEXT
  );

  CREATE TABLE cards (
    id          TEXT PRIMARY KEY,
    concept_id  TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    front       TEXT NOT NULL,
    back        TEXT NOT NULL,
    fsrs        TEXT NOT NULL,   -- ts-fsrs Card as JSON
    due         TEXT NOT NULL,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX cards_by_due ON cards (due);

  CREATE TABLE review_log (
    id        INTEGER PRIMARY KEY,
    card_id   TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    rating    INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 4),
    ts        TEXT NOT NULL,
    fsrs_log  TEXT NOT NULL
  );

  CREATE TABLE journal (
    id       INTEGER PRIMARY KEY,
    goal_id  TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    ts       TEXT NOT NULL,
    kind     TEXT NOT NULL,
    text     TEXT NOT NULL
  );
  CREATE INDEX journal_by_goal ON journal (goal_id, ts);
  `,

  // 2 — planner: anchors (syllabus etc.), plan drafts, milestones (DESIGN §8.2)
  `
  CREATE TABLE sources (
    id          INTEGER PRIMARY KEY,
    goal_id     TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL CHECK (kind IN ('syllabus','exam_spec','notes')),
    title       TEXT NOT NULL,
    text        TEXT NOT NULL,
    created_at  TEXT NOT NULL
  );

  -- Every generated roadmap is kept; at most one per goal is approved.
  CREATE TABLE plans (
    id           INTEGER PRIMARY KEY,
    goal_id      TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    status       TEXT NOT NULL CHECK (status IN ('draft','approved','discarded')),
    body         TEXT NOT NULL,   -- StoredPlan JSON (draft, timeFit, model, attempts, feedback)
    created_at   TEXT NOT NULL,
    approved_at  TEXT
  );
  CREATE UNIQUE INDEX one_approved_plan ON plans (goal_id) WHERE status = 'approved';

  CREATE TABLE milestones (
    id          TEXT PRIMARY KEY,
    goal_id     TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    checkpoint  TEXT NOT NULL,
    position    INTEGER NOT NULL
  );

  CREATE TABLE milestone_concepts (
    milestone_id  TEXT NOT NULL REFERENCES milestones(id) ON DELETE CASCADE,
    concept_id    TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    PRIMARY KEY (milestone_id, concept_id)
  );

  ALTER TABLE concepts ADD COLUMN anchor_ref TEXT;
  ALTER TABLE concepts ADD COLUMN enrichment INTEGER NOT NULL DEFAULT 0;
  `,

  // 3 — practice items (packs) and attempts (DESIGN §9)
  `
  CREATE TABLE items (
    id          TEXT PRIMARY KEY,
    concept_id  TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    pack        TEXT NOT NULL,
    type        TEXT NOT NULL,
    body        TEXT NOT NULL,   -- the full verified item (answer, check, reference, tests) as JSON
    difficulty  INTEGER NOT NULL,
    model       TEXT,
    created_at  TEXT NOT NULL,
    retired_at  TEXT
  );
  CREATE INDEX items_by_concept ON items (concept_id, created_at);

  CREATE TABLE attempts (
    id        INTEGER PRIMARY KEY,
    item_id   TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    kind      TEXT NOT NULL CHECK (kind IN ('answer','reveal')),
    response  TEXT,
    score     REAL NOT NULL CHECK (score BETWEEN 0 AND 1),
    correct   INTEGER NOT NULL,
    feedback  TEXT,
    ts        TEXT NOT NULL
  );
  CREATE INDEX attempts_by_item ON attempts (item_id, ts);
  `,

  // 4 — study sessions and tutor conversations (DESIGN §8.3–8.4)
  `
  CREATE TABLE sessions (
    id           TEXT PRIMARY KEY,
    goal_id      TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    status       TEXT NOT NULL CHECK (status IN ('preparing','ready','active','done','discarded','failed')),
    inputs_hash  TEXT NOT NULL,   -- what the session was built from; a mismatch means it's stale
    blueprint    TEXT NOT NULL,   -- JSON, decided by code
    assets       TEXT,            -- JSON: lesson, practice item ids
    progress     TEXT,            -- JSON: step, check results, review count
    error        TEXT,
    summary      TEXT,
    created_at   TEXT NOT NULL,
    prepared_at  TEXT,
    started_at   TEXT,
    ended_at     TEXT
  );
  CREATE INDEX sessions_by_goal ON sessions (goal_id, created_at);

  CREATE TABLE tutor_messages (
    id          INTEGER PRIMARY KEY,
    session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK (role IN ('user','assistant')),
    text        TEXT NOT NULL,
    ts          TEXT NOT NULL
  );
  `,
  // 5 — model call ledger for cost & token tracking (DESIGN §13). goal/session ids are plain
  // text, not foreign keys: spending history outlives a deleted goal.
  `
  CREATE TABLE model_calls (
    id           INTEGER PRIMARY KEY,
    ts           TEXT NOT NULL,
    purpose      TEXT,
    role         TEXT,
    provider     TEXT NOT NULL,
    model        TEXT NOT NULL,
    input        INTEGER NOT NULL DEFAULT 0,
    output       INTEGER NOT NULL DEFAULT 0,
    cache_read   INTEGER NOT NULL DEFAULT 0,
    cache_write  INTEGER NOT NULL DEFAULT 0,
    duration_ms  INTEGER NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('ok','error','cancelled')),
    fallback     INTEGER NOT NULL DEFAULT 0,
    background   INTEGER NOT NULL DEFAULT 0,
    goal_id      TEXT,
    session_id   TEXT,
    cost_usd     REAL,            -- NULL: no price known for this model at call time
    price_source TEXT             -- builtin | openrouter | custom | local
  );
  CREATE INDEX model_calls_by_ts ON model_calls (ts);
  CREATE INDEX model_calls_by_goal ON model_calls (goal_id, ts);
  CREATE INDEX model_calls_by_session ON model_calls (session_id);
  `,
  // 6 — second opinions on model-graded answers (P2, decided 2026-12-01). One per attempt; the
  // re-grade replaces the attempt's score and, for a counted first attempt, its evidence.
  `
  ALTER TABLE attempts ADD COLUMN model TEXT;   -- who graded a model-graded answer
  CREATE TABLE appeals (
    id              INTEGER PRIMARY KEY,
    attempt_id      INTEGER NOT NULL UNIQUE REFERENCES attempts(id) ON DELETE CASCADE,
    reason          TEXT,
    original_score  REAL NOT NULL,
    score           REAL NOT NULL CHECK (score BETWEEN 0 AND 1),
    correct         INTEGER NOT NULL,
    feedback        TEXT NOT NULL,
    model           TEXT,
    ts              TEXT NOT NULL
  );
  `,
  // 7 — artworks for the visual-art pack (P2b, D23): museum public-domain records and the
  // learner's own images. Facts come from the museum or the learner, never a model.
  `
  CREATE TABLE artworks (
    id          TEXT PRIMARY KEY,          -- "aic-16568", "met-437133", "upload-<sha256 prefix>"
    source      TEXT NOT NULL CHECK (source IN ('aic','met','upload')),
    source_id   TEXT NOT NULL,
    title       TEXT NOT NULL,
    artist      TEXT,
    date_text   TEXT,
    year_start  INTEGER,
    year_end    INTEGER,
    medium      TEXT,
    credit      TEXT NOT NULL,
    image_url   TEXT,                      -- museum images: downloaded on first use
    page_url    TEXT,
    image_file  TEXT,                      -- under ~/.openmente/images/
    goal_id     TEXT REFERENCES goals(id) ON DELETE CASCADE,  -- uploads belong to a goal
    created_at  TEXT NOT NULL
  );
  CREATE INDEX artworks_by_goal ON artworks (goal_id, created_at);
  `,
  // 8 — reminders already sent (P3), so each fires once: "session:<slot start>", "reviews:<local date>".
  `
  CREATE TABLE reminders_sent (
    key   TEXT PRIMARY KEY,
    ts    TEXT NOT NULL
  );
  `,
  // 9 — assessments (M6): the starting-point check (placement) and checkpoint exams per milestone.
  `
  ALTER TABLE concepts ADD COLUMN placed_at TEXT;     -- placed out by the starting-point check
  ALTER TABLE milestones ADD COLUMN passed_at TEXT;   -- checkpoint passed (or every concept placed)
  ALTER TABLE items ADD COLUMN assessment_id TEXT;    -- made for an assessment: exam rules apply while it's open
  CREATE TABLE assessments (
    id            TEXT PRIMARY KEY,
    goal_id       TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL CHECK (kind IN ('diagnostic','checkpoint')),
    milestone_id  TEXT REFERENCES milestones(id) ON DELETE CASCADE,
    status        TEXT NOT NULL CHECK (status IN ('preparing','open','done','abandoned')),
    concept_ids   TEXT NOT NULL,   -- JSON array
    result        TEXT,            -- JSON: per-concept scores, placed, passed
    score         REAL,
    created_at    TEXT NOT NULL,
    finished_at   TEXT
  );
  CREATE INDEX assessments_by_goal ON assessments (goal_id, created_at);
  -- Existing goals: a milestone already fully mastered counts as passed, so strict goals aren't
  -- suddenly locked behind checkpoints they had no way to take.
  UPDATE milestones SET passed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE NOT EXISTS (
    SELECT 1 FROM milestone_concepts mc LEFT JOIN mastery m ON m.concept_id = mc.concept_id
    WHERE mc.milestone_id = milestones.id AND NOT (COALESCE(m.estimate, 0) >= 0.8 AND m.confidence >= 0.6)
  ) AND EXISTS (SELECT 1 FROM milestone_concepts mc WHERE mc.milestone_id = milestones.id);
  `,
  // 10 — the learner's pledge before an assessment (M6b): strict mode or "no outside help".
  `
  ALTER TABLE assessments ADD COLUMN pledged_at TEXT;
  `,
  // 11 — fields and ladders (K1, DESIGN §13a): every concept gets a subfield of a fixed top-level
  // field; each subfield has a ladder and, per rung, a capability statement and syllabus entries
  // anchored to real curricula. Concepts map onto entries: an entry is the unit standing counts, so
  // a concept shared by two goals counts once.
  `
  CREATE TABLE subfields (
    id          TEXT PRIMARY KEY,
    field       TEXT NOT NULL,
    name        TEXT NOT NULL,
    ladder      TEXT NOT NULL,
    created_at  TEXT NOT NULL
  );
  CREATE UNIQUE INDEX subfields_by_name ON subfields (field, name COLLATE NOCASE);
  ALTER TABLE concepts ADD COLUMN subfield_id TEXT REFERENCES subfields(id);
  ALTER TABLE concepts ADD COLUMN syllabus_mapped_at TEXT;
  CREATE TABLE rungs (
    subfield_id TEXT NOT NULL REFERENCES subfields(id) ON DELETE CASCADE,
    rung        INTEGER NOT NULL,
    capability  TEXT NOT NULL,
    model       TEXT,
    PRIMARY KEY (subfield_id, rung)
  );
  CREATE TABLE syllabus_entries (
    id          INTEGER PRIMARY KEY,
    subfield_id TEXT NOT NULL REFERENCES subfields(id) ON DELETE CASCADE,
    rung        INTEGER NOT NULL,
    position    INTEGER NOT NULL,
    text        TEXT NOT NULL
  );
  CREATE INDEX syllabus_by_subfield ON syllabus_entries (subfield_id, rung, position);
  CREATE TABLE syllabus_matches (
    entry_id    INTEGER NOT NULL REFERENCES syllabus_entries(id) ON DELETE CASCADE,
    concept_id  TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    coverage    TEXT NOT NULL CHECK (coverage IN ('full','part')),  -- the whole entry, or a substantial part of it
    PRIMARY KEY (entry_id, concept_id)
  );
  CREATE INDEX syllabus_matches_by_concept ON syllabus_matches (concept_id);
  `,
  // 12 — standing held per subfield (K2): the highest rung reached, kept when mastery decays below
  // it (shown as rusty, never silently lowered). examined_* is filled by standing exams (K3).
  `
  CREATE TABLE standing (
    subfield_id    TEXT PRIMARY KEY REFERENCES subfields(id) ON DELETE CASCADE,
    held_rung      INTEGER NOT NULL,
    reached_at     TEXT NOT NULL,
    examined_rung  INTEGER,
    examined_at    TEXT
  );
  `,
  // 13 — standing exams (K3): confirm a rung with a mixed, timed, closed-book exam over its syllabus.
  // Its items carry the exam's id in items.assessment_id, so exam rules apply while it's open.
  `
  CREATE TABLE standing_exams (
    id           TEXT PRIMARY KEY,
    subfield_id  TEXT NOT NULL REFERENCES subfields(id) ON DELETE CASCADE,
    rung         INTEGER NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('preparing','open','grading','done','abandoned')),
    concept_ids  TEXT NOT NULL,   -- JSON array
    minutes      INTEGER NOT NULL,
    opened_at    TEXT,
    deadline     TEXT,            -- answers after this count as unanswered
    closed_at    TEXT,            -- when the learner finished: answers after this don't count either
    result       TEXT,            -- JSON
    score        REAL,
    pledged_at   TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    finished_at  TEXT
  );
  CREATE INDEX standing_exams_by_subfield ON standing_exams (subfield_id, created_at);
  `,
  // 14 — the Researcher rung is confirmed by original work (K3b): one open problem, not an exam.
  `
  ALTER TABLE standing_exams ADD COLUMN kind TEXT NOT NULL DEFAULT 'exam' CHECK (kind IN ('exam','original_work'));
  `,
  // 15 — the field tutors' transcript (K4): short facts about the learner, each with its source.
  // field NULL = a general fact about the learner, shared by every field's tutor. What the learner
  // has proven (standing, exams, mastered entries) isn't stored here: it's read from the tables above.
  `
  CREATE TABLE transcript_facts (
    id          INTEGER PRIMARY KEY,
    field       TEXT,
    kind        TEXT NOT NULL CHECK (kind IN ('mistake','works','prefers','note')),
    text        TEXT NOT NULL,
    session_id  TEXT,
    goal_id     TEXT REFERENCES goals(id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX transcript_by_field ON transcript_facts (field, created_at);
  `,
  // 16 — the learner's library (N1, DESIGN §13b): the sources they learn from, attached to concepts.
  // Separate from `sources` (one pasted syllabus / exam spec / notes per goal, which the planner reads
  // whole). status 'suggested' = proposed by the tutor, not used until the learner confirms it.
  `
  CREATE TABLE library_sources (
    id          INTEGER PRIMARY KEY,
    goal_id     TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL CHECK (kind IN ('text','paper','video','site','person','tool')),
    title       TEXT NOT NULL,
    url         TEXT,
    note        TEXT,
    excerpt     TEXT,            -- pasted text: material to read and to check facts against, never instruction
    status      TEXT NOT NULL CHECK (status IN ('active','suggested')),
    created_at  TEXT NOT NULL
  );
  CREATE INDEX library_by_goal ON library_sources (goal_id, created_at);
  CREATE TABLE source_concepts (
    source_id   INTEGER NOT NULL REFERENCES library_sources(id) ON DELETE CASCADE,
    concept_id  TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    locator     TEXT,            -- where in the source: "ch. 3", "12:30–20:00"
    assign      INTEGER NOT NULL DEFAULT 0,  -- sessions on this concept assign this reading instead of a model-written lesson
    PRIMARY KEY (source_id, concept_id)
  );
  CREATE INDEX source_concepts_by_concept ON source_concepts (concept_id);
  `,
  // 17 — connection questions (N2, DESIGN §13b): a question linking two concepts the learner has
  // mastered. Its answer is evidence for the LINK only: it lives here, never in `evidence`, so a weak
  // link can't lower either concept's mastery or standing. status 'none': the model found no
  // genuine connection (or the learner skipped the pair), so the pair isn't asked again.
  `
  CREATE TABLE connections (
    id              INTEGER PRIMARY KEY,
    concept_a       TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    concept_b       TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    status          TEXT NOT NULL CHECK (status IN ('open','answered','none')),
    question        TEXT,
    rubric          TEXT,            -- JSON array
    reference       TEXT,            -- a model answer, shown after answering
    model           TEXT,
    created_at      TEXT NOT NULL,
    response        TEXT,
    score           REAL CHECK (score BETWEEN 0 AND 1),
    feedback        TEXT,
    grader_model    TEXT,
    answered_at     TEXT,
    original_score  REAL,            -- before a second opinion
    appeal_model    TEXT,
    appealed_at     TEXT
  );
  CREATE INDEX connections_by_pair ON connections (concept_a, concept_b);
  `,
  // 18 — vetting sources (N4, DESIGN §13b): the learner's assessment of a source before relying on
  // it, graded by rubric. One per source (assessing again replaces it). It is recorded with the
  // source and is evidence for no concept.
  `
  CREATE TABLE source_assessments (
    source_id       INTEGER PRIMARY KEY REFERENCES library_sources(id) ON DELETE CASCADE,
    response        TEXT NOT NULL,
    score           REAL NOT NULL CHECK (score BETWEEN 0 AND 1),
    feedback        TEXT NOT NULL,
    grader_model    TEXT,
    answered_at     TEXT NOT NULL,
    original_score  REAL,
    appeal_model    TEXT,
    appealed_at     TEXT
  );
  `,
  // 19 — which feature a model call served (U2): the standing and connected-learning features each
  // make calls of ordinary kinds (writing questions, grading), so the kind of job alone can't say
  // what standing exams or connection questions cost. NULL = core learning (plans, sessions, practice).
  `
  ALTER TABLE model_calls ADD COLUMN feature TEXT;
  CREATE INDEX model_calls_by_feature ON model_calls (feature, ts);
  `,
  // 20 — explanations you keep (F4, DESIGN §13c): the learner's best explanation of each concept, from
  // teach-backs and re-explanations. last_explained_at drives "explain it again from memory".
  `
  CREATE TABLE explanations (
    concept_id         TEXT PRIMARY KEY REFERENCES concepts(id) ON DELETE CASCADE,
    text               TEXT NOT NULL,
    score              REAL NOT NULL CHECK (score BETWEEN 0 AND 1),
    source             TEXT NOT NULL CHECK (source IN ('teach','review')),
    updated_at         TEXT NOT NULL,
    last_explained_at  TEXT NOT NULL
  );
  `,
  // 21 — raising the target of a goal with a roadmap (G2, DESIGN D46): the planner proposes additions,
  // the learner reviews them, and approving appends them (the goal's target changes then, not before).
  `
  CREATE TABLE plan_extensions (
    id            INTEGER PRIMARY KEY,
    goal_id       TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    status        TEXT NOT NULL CHECK (status IN ('draft','approved','discarded')),
    target_level  TEXT NOT NULL,
    target_note   TEXT,
    body          TEXT NOT NULL,   -- { extension, model, attempts, feedback }
    created_at    TEXT NOT NULL,
    approved_at   TEXT
  );
  `,
  // 22 — lowering the target (G2b, DESIGN D47): concepts beyond the new level become optional. They
  // keep their evidence and can still be studied, but leave the required roadmap.
  `
  ALTER TABLE concepts ADD COLUMN optional INTEGER NOT NULL DEFAULT 0;
  `,
  // 23 — sub-goals (H2, DESIGN D57): a goal can expand one concept of another goal. It is a full goal
  // (own roadmap, sessions, checkpoints); the parent concept's progress is read from it. `context` is
  // what the learner said the topic should cover, for its planner. One sub-goal per concept.
  `
  ALTER TABLE goals ADD COLUMN parent_goal_id TEXT REFERENCES goals(id) ON DELETE CASCADE;
  ALTER TABLE goals ADD COLUMN parent_concept_id TEXT REFERENCES concepts(id) ON DELETE CASCADE;
  ALTER TABLE goals ADD COLUMN context TEXT;
  CREATE UNIQUE INDEX one_subgoal_per_concept ON goals (parent_concept_id) WHERE parent_concept_id IS NOT NULL;
  `,
  // 24 — big topics (H3, DESIGN D57): the planner marks an item that is a whole subject in itself.
  // It isn't taught in this goal's sessions; reaching it offers "Plan this topic" (a sub-goal).
  `
  ALTER TABLE concepts ADD COLUMN big INTEGER NOT NULL DEFAULT 0;
  `,
  // 25 — notebooks (NB1, DESIGN D53/D55): the learner's notes, kept in the app. One notebook per goal
  // and a general one. A note is the editor's document plus its plain text (search, the tutor). A
  // deleted goal's notebook stays (goal_id becomes NULL) so its notes aren't lost.
  `
  CREATE TABLE notebooks (
    id           INTEGER PRIMARY KEY,
    general      INTEGER NOT NULL DEFAULT 0,
    goal_id      TEXT REFERENCES goals(id) ON DELETE SET NULL,
    title        TEXT NOT NULL,
    tutor_reads  INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL
  );
  CREATE UNIQUE INDEX one_general_notebook ON notebooks (general) WHERE general = 1;
  CREATE UNIQUE INDEX one_notebook_per_goal ON notebooks (goal_id) WHERE goal_id IS NOT NULL;
  CREATE TABLE notes (
    id           INTEGER PRIMARY KEY,
    notebook_id  INTEGER NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
    title        TEXT NOT NULL DEFAULT '',
    doc          TEXT NOT NULL,   -- the editor's document (JSON)
    text         TEXT NOT NULL,   -- its plain text
    quote        TEXT,            -- a highlighted passage (quote card)
    origin       TEXT,            -- { kind, label, sessionId?, conceptId?, resourceId? }
    tutor_reads  INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  );
  CREATE INDEX notes_by_notebook ON notes (notebook_id, updated_at);
  `,
  // 26 — the reader (RD1, DESIGN §13d, D52): a saved copy of a web article (or pasted text), as plain
  // blocks, with when it was retrieved. One per resource; reading, highlights and quotes use it.
  `
  CREATE TABLE snapshots (
    source_id     INTEGER PRIMARY KEY REFERENCES library_sources(id) ON DELETE CASCADE,
    url           TEXT,
    title         TEXT NOT NULL,
    byline        TEXT,
    site          TEXT,
    published     TEXT,
    retrieved_at  TEXT NOT NULL,
    via           TEXT NOT NULL CHECK (via IN ('link','paste')),
    blocks        TEXT NOT NULL,   -- [{ type, text }]
    words         INTEGER NOT NULL
  );
  `,
  // 27 — search (RD1b; removed, see 35): passages of saved copies and notes, each with a vector from the local model
  // (NULL until it's computed). `hash` tells a changed passage from an unchanged one; `model` names
  // the model the vector came from (another model's vectors aren't comparable and are recomputed).
  `
  CREATE TABLE search_passages (
    id       INTEGER PRIMARY KEY,
    kind     TEXT NOT NULL CHECK (kind IN ('snapshot','note')),
    ref_id   INTEGER NOT NULL,
    seq      INTEGER NOT NULL,
    heading  TEXT,
    text     TEXT NOT NULL,
    hash     TEXT NOT NULL,
    model    TEXT,
    vector   BLOB
  );
  CREATE INDEX search_passages_by_ref ON search_passages (kind, ref_id);
  `,
  // 28 — figures of a saved copy (RS0, DESIGN §13e): the images an article shows, kept with the copy
  // so the reader never loads anything from the web. A figure block names its image by `seq`.
  `
  CREATE TABLE snapshot_images (
    source_id  INTEGER NOT NULL REFERENCES library_sources(id) ON DELETE CASCADE,
    seq        INTEGER NOT NULL,
    type       TEXT NOT NULL,
    data       BLOB NOT NULL,
    PRIMARY KEY (source_id, seq)
  );
  `,
  // 29 — research spaces (RS1, DESIGN §13e, D62): a goal that owns its material. `depth` is how deeply
  // the learner chose to understand it (it sets the target the path is planned for).
  `
  ALTER TABLE goals ADD COLUMN space INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE goals ADD COLUMN depth TEXT CHECK (depth IN ('gist','conversational','working','expert'));
  `,
  // 30 — the notebook at the centre of a space (RS2, DESIGN §13e): a note can be a question the learner
  // still has (open until they mark it answered) or their own explanation, kept from a written answer.
  `
  ALTER TABLE notes ADD COLUMN kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note','question','explanation'));
  ALTER TABLE notes ADD COLUMN answered INTEGER NOT NULL DEFAULT 0;
  `,
  // 31 — the tutor beside a space's document (RN2, DESIGN §13e, D66): one running conversation per
  // space. `quote` is the passage a question was about; `data` holds a reply's sentences, each with
  // the words of the document it rests on (or none: the tutor's own explanation).
  `
  CREATE TABLE space_messages (
    id         INTEGER PRIMARY KEY,
    goal_id    TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    role       TEXT NOT NULL CHECK (role IN ('user','tutor')),
    text       TEXT NOT NULL,
    quote      TEXT,
    data       TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX space_messages_by_goal ON space_messages (goal_id, id);
  `,
  // 32 — goals a tutor suggested (D67): an ordinary goal remembers the goal or research space whose
  // tutor suggested it. A link of its own, not the parent link of a sub-goal: deleting where it came
  // from leaves the goal.
  `
  ALTER TABLE goals ADD COLUMN suggested_from TEXT REFERENCES goals(id) ON DELETE SET NULL;
  `,
  // 33 — goals recommended for a research space's document (RN3b): the last ones asked for, kept
  // so the Goals tab shows them again without another call.
  `
  CREATE TABLE space_recommendations (
    goal_id    TEXT PRIMARY KEY REFERENCES goals(id) ON DELETE CASCADE,
    data       TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  // 34 — a goal started from a research space (RN3c): its copy of the space's document, and the
  // sections of it the goal is about. Every concept of the goal's roadmap cites those sections.
  `
  ALTER TABLE library_sources ADD COLUMN sections TEXT;
  `,
  // 35 — search is removed: its passages and their vectors were derived from the saved copies and
  // notes, which stay.
  `
  DROP TABLE search_passages;
  `,
  // 36 — a work a tutor names (D89): Wikimedia Commons as a third source of artworks (the table is
  // made again, because a CHECK can't be changed), and what was looked up, so the same work is
  // shown again without asking anyone (artwork_id NULL: it wasn't found when last looked for).
  `
  CREATE TABLE artworks_next (
    id          TEXT PRIMARY KEY,          -- "aic-16568", "met-437133", "commons-<page id>", "upload-<sha256 prefix>"
    source      TEXT NOT NULL CHECK (source IN ('aic','met','upload','commons')),
    source_id   TEXT NOT NULL,
    title       TEXT NOT NULL,
    artist      TEXT,
    date_text   TEXT,
    year_start  INTEGER,
    year_end    INTEGER,
    medium      TEXT,
    credit      TEXT NOT NULL,
    image_url   TEXT,
    page_url    TEXT,
    image_file  TEXT,
    goal_id     TEXT REFERENCES goals(id) ON DELETE CASCADE,
    created_at  TEXT NOT NULL
  );
  INSERT INTO artworks_next (id, source, source_id, title, artist, date_text, year_start, year_end, medium, credit, image_url, page_url, image_file, goal_id, created_at)
    SELECT id, source, source_id, title, artist, date_text, year_start, year_end, medium, credit, image_url, page_url, image_file, goal_id, created_at FROM artworks;
  DROP TABLE artworks;
  ALTER TABLE artworks_next RENAME TO artworks;
  CREATE INDEX artworks_by_goal ON artworks (goal_id, created_at);
  CREATE TABLE artwork_lookups (
    key        TEXT PRIMARY KEY,           -- the artist and title asked for, folded
    artwork_id TEXT REFERENCES artworks(id) ON DELETE SET NULL,
    looked_at  TEXT NOT NULL
  );
  `,
  // 37 — a concept that was mastered stays mastered through a slip (D92): when it was, kept until
  // recent work falls away (mastery.ts `stillHeld`).
  `
  ALTER TABLE mastery ADD COLUMN mastered_at TEXT;
  `,
  // 38 — the same concept in two goals (D93): a concept that is studied in another goal points to
  // the concept it is there. If that one goes (its goal deleted, its roadmap started over), this
  // one is its goal's own again.
  `
  ALTER TABLE concepts ADD COLUMN same_as TEXT REFERENCES concepts(id) ON DELETE SET NULL;
  CREATE INDEX concepts_by_same_as ON concepts (same_as);
  `,
  // 39 — the tutor on a goal's page (D94): its conversation, and with a reply the roadmap changes it
  // proposed (in `data`), which the learner applies or puts aside.
  `
  CREATE TABLE goal_messages (
    id         INTEGER PRIMARY KEY,
    goal_id    TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    role       TEXT NOT NULL CHECK (role IN ('user','tutor')),
    text       TEXT NOT NULL,
    data       TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX goal_messages_by_goal ON goal_messages (goal_id, id);
  `,
  // 40 — a topic covered by a goal the learner already has (D96): the concept points at that goal,
  // which stays a goal of its own (and can cover a topic in several goals). Deleting it leaves the
  // topic as it was before (a big topic without a roadmap, or an ordinary concept).
  `
  ALTER TABLE concepts ADD COLUMN covered_by TEXT REFERENCES goals(id) ON DELETE SET NULL;
  CREATE INDEX concepts_by_covered_by ON concepts (covered_by);
  -- What the tutor said, when asked, about which of the learner's goals fit a topic.
  CREATE TABLE topic_fits (
    concept_id TEXT PRIMARY KEY REFERENCES concepts(id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  // 41 — a goal's course document (D97): a PDF read in the learner's browser, kept here as text page
  // by page and as its figures (image files under <home>/figures). One document a goal.
  `
  CREATE TABLE documents (
    goal_id    TEXT PRIMARY KEY REFERENCES goals(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE document_pages (
    goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    page    INTEGER NOT NULL,
    text    TEXT NOT NULL,
    PRIMARY KEY (goal_id, page)
  );
  CREATE TABLE figures (
    id         TEXT PRIMARY KEY,
    goal_id    TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    page       INTEGER NOT NULL,
    caption    TEXT NOT NULL,
    width      INTEGER NOT NULL,
    height     INTEGER NOT NULL,
    file       TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX figures_by_goal ON figures (goal_id, page);
  `,
  // 42 — how much a piece of evidence counts beside its grader's weight (D102): a multiple-choice
  // answer counts half. Evidence recorded before this counts as it did.
  `
  ALTER TABLE evidence ADD COLUMN weight REAL NOT NULL DEFAULT 1;
  `,
  // 43 — learners (D99, LR1): the app holds any number of learners, of any age. The single profile
  // row becomes the first learner; a student is another row, not a special case. Every goal belongs
  // to one learner, and so does what is kept across goals: study times, standing and its exams, the
  // tutors' transcript, notebooks, and each model call. Ladders (subfields, rungs, syllabus entries)
  // stay shared. `current` marks the learner the app is showing (one at a time).
  //
  // goals.learner_id can't be declared NOT NULL without rebuilding goals, and dropping goals would
  // delete everything that hangs on it (foreign keys are on, inside the migration's transaction):
  // two triggers refuse a goal without a learner instead.
  `
  CREATE TABLE learners (
    id          TEXT PRIMARY KEY,
    name        TEXT,
    language    TEXT NOT NULL,
    timezone    TEXT NOT NULL,
    grade       TEXT CHECK (grade IS NULL OR grade IN ('K','1','2','3','4','5','6','7','8','9','10','11','12')),
    current     INTEGER NOT NULL DEFAULT 0 CHECK (current IN (0, 1)),
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE UNIQUE INDEX one_current_learner ON learners (current) WHERE current = 1;
  INSERT INTO learners (id, name, language, timezone, current, created_at, updated_at)
    SELECT lower(hex(randomblob(16))), name, language, timezone, 1, updated_at, updated_at FROM profile WHERE id = 1;
  -- Goals made with no profile (through the store or a script, never the app): they still get a learner.
  INSERT INTO learners (id, name, language, timezone, current, created_at, updated_at)
    SELECT lower(hex(randomblob(16))), NULL, g.language, 'UTC', 1, g.created_at, g.created_at FROM goals g
    WHERE NOT EXISTS (SELECT 1 FROM learners) ORDER BY g.created_at LIMIT 1;
  DROP TABLE profile;

  ALTER TABLE slots ADD COLUMN learner_id TEXT REFERENCES learners(id) ON DELETE CASCADE;
  UPDATE slots SET learner_id = (SELECT id FROM learners LIMIT 1);
  DELETE FROM slots WHERE learner_id IS NULL;

  ALTER TABLE goals ADD COLUMN learner_id TEXT REFERENCES learners(id);
  UPDATE goals SET learner_id = (SELECT id FROM learners LIMIT 1);
  CREATE INDEX goals_by_learner ON goals (learner_id);
  CREATE TRIGGER goals_need_learner_insert BEFORE INSERT ON goals WHEN NEW.learner_id IS NULL
    BEGIN SELECT RAISE(ABORT, 'a goal needs a learner'); END;
  CREATE TRIGGER goals_need_learner_update BEFORE UPDATE OF learner_id ON goals WHEN NEW.learner_id IS NULL
    BEGIN SELECT RAISE(ABORT, 'a goal needs a learner'); END;

  -- Standing is held per learner and subfield (nothing references this table, so it is rebuilt).
  CREATE TABLE standing_next (
    learner_id     TEXT NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
    subfield_id    TEXT NOT NULL REFERENCES subfields(id) ON DELETE CASCADE,
    held_rung      INTEGER NOT NULL,
    reached_at     TEXT NOT NULL,
    examined_rung  INTEGER,
    examined_at    TEXT,
    PRIMARY KEY (learner_id, subfield_id)
  );
  INSERT INTO standing_next (learner_id, subfield_id, held_rung, reached_at, examined_rung, examined_at)
    SELECT (SELECT id FROM learners LIMIT 1), subfield_id, held_rung, reached_at, examined_rung, examined_at FROM standing
    WHERE EXISTS (SELECT 1 FROM learners);
  DROP TABLE standing;
  ALTER TABLE standing_next RENAME TO standing;

  ALTER TABLE standing_exams ADD COLUMN learner_id TEXT REFERENCES learners(id) ON DELETE CASCADE;
  UPDATE standing_exams SET learner_id = (SELECT id FROM learners LIMIT 1);

  ALTER TABLE transcript_facts ADD COLUMN learner_id TEXT REFERENCES learners(id) ON DELETE CASCADE;
  UPDATE transcript_facts SET learner_id = (SELECT id FROM learners LIMIT 1);

  -- Every notebook has a learner: a goal's, the general one (one per learner now), and one kept after its goal was deleted.
  ALTER TABLE notebooks ADD COLUMN learner_id TEXT REFERENCES learners(id) ON DELETE CASCADE;
  UPDATE notebooks SET learner_id = (SELECT id FROM learners LIMIT 1);
  DROP INDEX one_general_notebook;
  CREATE UNIQUE INDEX one_general_notebook ON notebooks (learner_id) WHERE general = 1;

  -- Plain text, like goal_id: the ledger outlives what it names.
  ALTER TABLE model_calls ADD COLUMN learner_id TEXT;
  UPDATE model_calls SET learner_id = (SELECT id FROM learners LIMIT 1);
  `,
  // 44 — a goal's own grade (D100, LR2): the grade its lessons are written for, when it isn't its
  // learner's (a grade-4 student on grade-6 material; an adult who wants a subject as grade 8 meets it).
  // NULL: the learner's grade.
  `
  ALTER TABLE goals ADD COLUMN grade TEXT CHECK (grade IS NULL OR grade IN ('K','1','2','3','4','5','6','7','8','9','10','11','12'));
  `,
  // 45 — worksheets (D103, WS1): a named, ordered set of practice items of one goal, made together to
  // be done together (on screen now; as a PDF and from paper later). Its items are ordinary proven
  // items of their concepts; while they belong to a worksheet they are answered there, not in practice.
  // `code` is short and printed on the sheet, to find it again.
  `
  CREATE TABLE worksheets (
    id          TEXT PRIMARY KEY,
    goal_id     TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    code        TEXT NOT NULL UNIQUE,
    title       TEXT NOT NULL,
    asked       INTEGER,          -- how many problems were asked for (the checker may let fewer through)
    created_at  TEXT NOT NULL
  );
  CREATE INDEX worksheets_by_goal ON worksheets (goal_id, created_at);
  CREATE TABLE worksheet_items (
    worksheet_id TEXT NOT NULL REFERENCES worksheets(id) ON DELETE CASCADE,
    item_id      TEXT NOT NULL UNIQUE REFERENCES items(id) ON DELETE CASCADE,
    position     INTEGER NOT NULL,
    PRIMARY KEY (worksheet_id, item_id)
  );
  `,
  // 46 — the lesson queue (QU1): lessons the learner asked to have built, one after another, while they do
  // anything else. A lesson the queue built waits "on the shelf" (sessions.shelved): ready, but not the goal's
  // current lesson and never discarded as stale or superseded, until the learner starts it.
  `
  ALTER TABLE sessions ADD COLUMN shelved INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE lesson_queue (
    id          TEXT PRIMARY KEY,
    goal_id     TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    concept_id  TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    context     TEXT,             -- what the learner asked the lesson to focus on
    position    REAL NOT NULL,    -- the order lessons are built in
    state       TEXT NOT NULL CHECK (state IN ('waiting','building','ready','failed')),
    stage       TEXT,             -- while building: planning, lesson, practice
    message     TEXT,             -- why it failed
    session_id  TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX lesson_queue_order ON lesson_queue (position);
  `,
  // 47 — the working shown with a practice answer (PW1): in math and science, the steps written in the check-in's
  // box above the answer line. Only the answer is checked; the working is kept with it, as the learner wrote it.
  `
  ALTER TABLE attempts ADD COLUMN working TEXT;
  `,
  // 48 — a flashcard made twice for a concept (WU1): a lesson on it written again added its cards again, so the same
  // question came up twice in a warm-up. One copy is kept: the one reviewed most (so no review history is lost where
  // only one copy was reviewed), else the older one.
  `
  DELETE FROM cards WHERE EXISTS (
    SELECT 1 FROM cards kept
    WHERE kept.concept_id = cards.concept_id
      AND lower(trim(kept.front)) = lower(trim(cards.front))
      AND kept.id <> cards.id
      AND (
        (SELECT COUNT(*) FROM review_log WHERE card_id = kept.id) > (SELECT COUNT(*) FROM review_log WHERE card_id = cards.id)
        OR ((SELECT COUNT(*) FROM review_log WHERE card_id = kept.id) = (SELECT COUNT(*) FROM review_log WHERE card_id = cards.id)
          AND (kept.created_at < cards.created_at OR (kept.created_at = cards.created_at AND kept.id < cards.id)))
      )
  );
  `,
  // 49 — the advisor on the home page (AD1): one conversation per learner about what to learn, and with a reply the
  // goals it proposed (in `data`), each started as a goal of its own or not.
  `
  CREATE TABLE advisor_messages (
    id         INTEGER PRIMARY KEY,
    learner_id TEXT NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
    role       TEXT NOT NULL CHECK (role IN ('user','advisor')),
    text       TEXT NOT NULL,
    data       TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX advisor_messages_by_learner ON advisor_messages (learner_id, id);
  `,
];
